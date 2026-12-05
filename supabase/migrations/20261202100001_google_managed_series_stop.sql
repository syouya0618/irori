-- Stopping a retired recurring series on each dedicated Google calendar.
--
-- 20261126110001 retires a deleted series by cancelling every materialized
-- occurrence through its own ETag and keeping the master, because a physical
-- master DELETE would discard exceptions a spouse edited in Google. A master
-- without an end therefore kept generating occurrences past the sync window and
-- the deletion never completed. The worker still never writes the master: no
-- write to it can be conditional on its exceptions (docs/runbooks/google-series-stop.md).
-- After a complete enumeration (src/lib/google/series-stop.ts) it either finishes
-- with per-occurrence ETag cancellations, or records why the series stays
-- unresolved. A series that keeps generating is `rolling`: each pass cancels its
-- plain occurrences a few weeks past the window through their own ETags, and the
-- owner may end it in Google. These columns and RPCs make that state durable and visible.
ALTER TABLE public.google_managed_events
  -- Intent written before any Google write: {etag, lines, cut, allDay, knownCancelled}.
  -- etag is the master version recorded at retirement. lines is always NULL:
  -- the master is never written, so the version must be unchanged at the stop.
  ADD COLUMN stop_plan jsonb,
  -- Master version after a verified stop. The same version is never re-retired.
  ADD COLUMN stopped_etag text,
  -- Why the stop is withheld, or a warning that outlives the stop: {reason, count, at}.
  ADD COLUMN stop_note jsonb,
  -- Last time the worker looked at this retiring master; it visits the least
  -- recent first, so every retiring series gets its turn.
  ADD COLUMN stop_visited_at timestamptz;

CREATE FUNCTION public.google_managed_stop_plan(p_calendar text,p_lease timestamptz,p_remote text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.google_managed_calendars; m public.google_managed_events; s public.google_family_series; kids jsonb;
BEGIN
 c:=irori_private.require_google_lease(p_calendar,p_lease);
 SELECT * INTO m FROM public.google_managed_events WHERE calendar_id=p_calendar AND remote_id=p_remote AND is_master FOR UPDATE;
 IF NOT FOUND OR NOT m.retired_master THEN RETURN jsonb_build_object('ready',false,'reason','not_retiring'); END IF;
 UPDATE public.google_managed_events SET stop_visited_at=clock_timestamp() WHERE calendar_id=p_calendar AND event_id=m.event_id;
 SELECT * INTO s FROM public.google_family_series WHERE root_id=m.event_id AND household_id=c.household_id;
 IF NOT FOUND OR s.doc<>'null' THEN RETURN jsonb_build_object('ready',false,'reason','not_retiring'); END IF;
 -- #278 copies of a series are single events; they have no master to trim.
 IF EXISTS(SELECT 1 FROM public.google_legacy_series l WHERE l.calendar_id=p_calendar AND l.series_id=s.series_id) THEN
   RETURN jsonb_build_object('ready',false,'reason','legacy');
 END IF;
 IF m.conflict_id IS NOT NULL OR m.protected OR m.pending OR nullif(m.etag,'') IS NULL
    OR jsonb_typeof(m.common) IS DISTINCT FROM 'object' OR NOT (m.common ? 'rule') THEN
   RETURN jsonb_build_object('ready',false,'reason','master_unresolved');
 END IF;
 IF c.window_start IS NULL OR c.window_end IS NULL THEN RETURN jsonb_build_object('ready',false,'reason','window_unknown'); END IF;
 -- Every occurrence this calendar knows must have settled: cancelled through its
 -- own ETag, or kept by an explicit owner decision. Conflicts wait for the owner.
 IF EXISTS(SELECT 1 FROM public.google_managed_events k JOIN public.google_series_occurrences o ON o.event_id=k.event_id
    WHERE k.calendar_id=p_calendar AND o.household_id=c.household_id AND o.series_id=s.series_id
    AND (k.pending OR k.conflict_id IS NOT NULL)) THEN
   RETURN jsonb_build_object('ready',false,'reason','children_unsettled');
 END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object('remote',k.remote_id,'bound',k.remote_bound,'anchor',o.anchor,
   'cancelled',k.common='null','kept',k.common IS NOT NULL AND k.common<>'null','etag',k.etag) ORDER BY o.anchor,k.remote_id),'[]'::jsonb)
  INTO kids FROM public.google_managed_events k JOIN public.google_series_occurrences o ON o.event_id=k.event_id
  WHERE k.calendar_id=p_calendar AND o.household_id=c.household_id AND o.series_id=s.series_id;
 RETURN jsonb_build_object('ready',true,'etag',m.etag,'plan',m.stop_plan,
   'windowStart',c.window_start,'windowEnd',c.window_end,'children',kids);
END;
$$;
REVOKE ALL ON FUNCTION public.google_managed_stop_plan(text,timestamptz,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.google_managed_stop_plan(text,timestamptz,text) TO service_role;

CREATE FUNCTION public.google_managed_stop_record(p_calendar text,p_lease timestamptz,p_remote text,p_step text,p_payload jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.google_managed_calendars; m public.google_managed_events; note jsonb;
BEGIN
 c:=irori_private.require_google_lease(p_calendar,p_lease);
 IF p_step IS NULL OR p_step NOT IN ('plan','withhold','stopped') OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION 'invalid stop record';
 END IF;
 IF p_payload ? 'reason' AND coalesce(p_payload->>'reason','') NOT IN ('unconfirmed_exception','unsettled_occurrence','listing_incomplete',
   'listing_unverified','master_changed','changed_during_check','unsupported_rule','rolling') THEN
   RAISE EXCEPTION 'invalid stop reason';
 END IF;
 IF p_payload ? 'enqueue' AND (jsonb_typeof(p_payload->'enqueue') IS DISTINCT FROM 'array' OR jsonb_array_length(p_payload->'enqueue')>250) THEN
   RAISE EXCEPTION 'invalid stop enqueue';
 END IF;
 SELECT * INTO m FROM public.google_managed_events WHERE calendar_id=p_calendar AND remote_id=p_remote AND is_master FOR UPDATE;
 IF NOT FOUND OR NOT m.retired_master THEN RETURN false; END IF;
 note:=CASE WHEN p_payload ? 'reason' THEN jsonb_build_object('reason',p_payload->>'reason',
   'count',greatest(0,least(coalesce((p_payload->>'count')::integer,0),100000)),'at',clock_timestamp()) END;
 -- Identities the stop could not settle go back to the ordinary queue, where a
 -- never-confirmed occurrence of a retired series becomes an owner decision.
 INSERT INTO public.google_managed_inbox(calendar_id,remote_id,cancelled)
  SELECT DISTINCT p_calendar,x,false FROM jsonb_array_elements_text(coalesce(p_payload->'enqueue','[]'::jsonb)) x WHERE nullif(x,'') IS NOT NULL
  ON CONFLICT(calendar_id,remote_id) DO UPDATE SET queued_at=clock_timestamp();
 IF p_step='plan' THEN
   IF p_payload->>'etag' IS DISTINCT FROM m.etag OR jsonb_typeof(p_payload->'knownCancelled') IS DISTINCT FROM 'array'
      OR jsonb_typeof(p_payload->'allDay') IS DISTINCT FROM 'boolean' OR nullif(p_payload->>'cut','') IS NULL
      OR coalesce(jsonb_typeof(p_payload->'lines'),'missing')<>'null' THEN
     -- A plan that would rewrite the master's recurrence is refused here as well.
     RETURN false;
   END IF;
   UPDATE public.google_managed_events SET stop_plan=p_payload-'enqueue',stop_note=NULL WHERE calendar_id=p_calendar AND event_id=m.event_id;
 ELSIF p_step='withhold' THEN
   UPDATE public.google_managed_events SET stop_note=note,
     stop_plan=CASE WHEN coalesce((p_payload->>'abandon')::boolean,false) THEN NULL ELSE stop_plan END
    WHERE calendar_id=p_calendar AND event_id=m.event_id;
 ELSE
   IF m.stop_plan IS NULL OR nullif(p_payload->>'etag','') IS NULL OR jsonb_typeof(p_payload->'doc') IS DISTINCT FROM 'object'
      OR NOT (p_payload->'doc' ? 'rule') THEN
     RETURN false;
   END IF;
   -- The master is never written, so it must still be the version retirement recorded.
   IF p_payload->>'etag' IS DISTINCT FROM m.etag THEN RETURN false; END IF;
   UPDATE public.google_managed_events SET retired_master=false,common=p_payload->'doc',etag=p_payload->>'etag',
     stopped_etag=p_payload->>'etag',stop_plan=NULL,stop_note=note,pending=false,intent=NULL,observed=NULL,conflict_id=NULL,choice=NULL
    WHERE calendar_id=p_calendar AND event_id=m.event_id;
 END IF;
 RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.google_managed_stop_record(text,timestamptz,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.google_managed_stop_record(text,timestamptz,text,text,jsonb) TO service_role;

-- Same as 20261126110001 plus the stop state of a master, so the worker can
-- leave alone a master it has already stopped at that exact version.
CREATE OR REPLACE FUNCTION public.google_managed_series_context(p_calendar text,p_lease timestamptz,p_remote text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.google_managed_calendars; info jsonb;
BEGIN
 c:=irori_private.require_google_lease(p_calendar,p_lease);
 IF EXISTS(SELECT 1 FROM public.google_retired_event_ids WHERE calendar_id=p_calendar AND remote_id=p_remote) THEN
   RETURN jsonb_build_object('kind','retired');
 END IF;
 SELECT jsonb_build_object('kind','master','series',s.series_id,'retired',s.doc='null' AND m.conflict_id IS NULL,'active',s.doc<>'null' AND NOT m.protected AND m.conflict_id IS NULL,
   'stoppedEtag',m.stopped_etag,'stopPlan',m.stop_plan) INTO info FROM public.google_managed_events m
 JOIN public.google_family_series s ON s.root_id=m.event_id AND s.household_id=c.household_id
 WHERE m.calendar_id=p_calendar AND m.remote_id=p_remote AND m.is_master;
 IF info IS NOT NULL THEN RETURN info; END IF;
 SELECT jsonb_build_object('kind','instance','series',i.series_id,'anchor',i.anchor,'master',root.remote_id,'eventId',i.event_id,
 'bound',m.remote_bound,'parentCancelled',s.doc='null' AND root.common='null' AND root.conflict_id IS NULL,'rootReady',root.common IS NOT NULL AND root.common<>'null' AND root.conflict_id IS NULL) INTO info
 FROM public.google_managed_events m JOIN public.google_series_occurrences i ON i.event_id=m.event_id AND i.household_id=c.household_id
 JOIN public.google_family_series s ON s.series_id=i.series_id AND s.household_id=i.household_id
 JOIN public.google_managed_events root ON root.calendar_id=m.calendar_id AND root.event_id=s.root_id AND root.is_master
 WHERE m.calendar_id=p_calendar AND m.remote_id=p_remote;
 RETURN coalesce(info,'{}'::jsonb);
END;
$$;

-- Same as 20261126110001 plus, per series, why its stop is withheld (or what to
-- check after it), and whether a calendar this member no longer reaches through
-- this connection still has a series that has not stopped.
CREATE OR REPLACE FUNCTION public.google_managed_status(p_connection uuid,p_user uuid,p_household uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 WITH owned AS (
  SELECT x.calendar_id FROM public.google_calendar_exports x JOIN public.google_connections g ON g.id=x.connection_id AND g.household_id=x.household_id
  JOIN public.profiles p ON p.id=g.user_id AND p.household_id=g.household_id AND p.is_approved AND p.role<>'viewer'
  WHERE g.id=p_connection AND g.user_id=p_user AND g.household_id=p_household AND x.bidirectional
 ), conflicts AS (
  SELECT m.conflict_id id,CASE WHEN m.is_master THEN s.doc ELSE irori_private.google_event_doc(e) END AS local,m.observed AS google,m.protected,(m.legacy_unverified AND m.absent_from_scan AND m.common IS NULL AND m.observed='null' AND NOT m.protected) AS legacy_missing
  FROM public.google_managed_events m JOIN owned USING(calendar_id)
  LEFT JOIN public.calendar_events e ON e.id=m.event_id AND e.household_id=p_household
  LEFT JOIN public.google_family_series s ON m.is_master AND s.root_id=m.event_id AND s.household_id=p_household
  WHERE m.conflict_id IS NOT NULL ORDER BY m.queued_at,m.event_id LIMIT 25
 ), stops AS (
  SELECT coalesce(s.retired_doc->>'title',m.common->>'title') AS title,m.retired_master AS retiring,
   m.stop_note->>'reason' AS reason,coalesce((m.stop_note->>'count')::integer,0) AS count
  FROM public.google_managed_events m JOIN owned USING(calendar_id)
  LEFT JOIN public.google_family_series s ON s.root_id=m.event_id AND s.household_id=p_household
  WHERE m.is_master AND (m.retired_master OR m.stop_note IS NOT NULL) ORDER BY m.queued_at,m.event_id LIMIT 25
 )
 SELECT jsonb_build_object('retiring',EXISTS(SELECT 1 FROM public.google_managed_events m JOIN owned USING(calendar_id) WHERE m.retired_master),
 'pending',EXISTS(SELECT 1 FROM public.google_managed_events m JOIN owned USING(calendar_id) WHERE pending) OR EXISTS(SELECT 1 FROM public.google_managed_inbox JOIN owned USING(calendar_id)),
 'conflicts',coalesce((SELECT jsonb_agg(to_jsonb(c)) FROM conflicts c),'[]'::jsonb),
 'stops',coalesce((SELECT jsonb_agg(to_jsonb(t)) FROM stops t),'[]'::jsonb),
 'retiringElsewhere',EXISTS(SELECT 1 FROM public.google_managed_events m JOIN public.google_managed_calendars mc USING(calendar_id)
   WHERE mc.user_id=p_user AND mc.household_id=p_household AND m.retired_master
   AND NOT EXISTS(SELECT 1 FROM owned o WHERE o.calendar_id=m.calendar_id)))
$$;

CREATE OR REPLACE FUNCTION public.google_managed_sync_ready() RETURNS boolean
LANGUAGE sql STABLE SET search_path='' AS $$
 SELECT public.google_sharing_schema_ready() AND to_regclass('public.google_managed_inbox') IS NOT NULL
   AND to_regprocedure('public.google_managed_series_context(text,timestamptz,text)') IS NOT NULL
   AND to_regprocedure('public.google_managed_stop_record(text,timestamptz,text,text,jsonb)') IS NOT NULL
   AND EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgrelid='public.calendar_events'::regclass AND tgname='queue_google_event' AND tgenabled='O')
$$;
