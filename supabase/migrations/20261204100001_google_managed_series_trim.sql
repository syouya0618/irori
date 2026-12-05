-- Recording a trim of a retired series' master, for the path behind the
-- worker's gate (src/lib/google/series-stop.ts MASTER_TRIM_VERIFIED, closed).
--
-- 20261202100001 refuses any plan that would rewrite the master and any stop at
-- a master version other than the one retirement recorded. With the gate open
-- the worker ends a still-generating series with one PATCH of the master's
-- recurrence, conditional on the master's ETag, so:
--   * a plan may carry `lines` (the exact recurrence it will send) only with
--     `masterEtag`, the version that PATCH is conditional on; the retirement
--     version (`etag`) must still match as before;
--   * a stop may record a new master version only when a trim was planned and
--     the master now carries exactly the planned lines with its title and time
--     unchanged. Anything else stays refused.
-- `trim_unprotected` joins the reasons: Google did not give the master a new
-- version for irori's own occurrence cancellations, so the master's If-Match
-- would not protect a spouse's edit and the worker does not write it.
-- While the gate is closed the worker sends neither, and behaviour is unchanged.
CREATE OR REPLACE FUNCTION public.google_managed_stop_record(p_calendar text,p_lease timestamptz,p_remote text,p_step text,p_payload jsonb)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE c public.google_managed_calendars; m public.google_managed_events; note jsonb;
BEGIN
 c:=irori_private.require_google_lease(p_calendar,p_lease);
 IF p_step IS NULL OR p_step NOT IN ('plan','withhold','stopped') OR jsonb_typeof(p_payload) IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION 'invalid stop record';
 END IF;
 IF p_payload ? 'reason' AND coalesce(p_payload->>'reason','') NOT IN ('unconfirmed_exception','unsettled_occurrence','listing_incomplete',
   'listing_unverified','master_changed','changed_during_check','unsupported_rule','rolling','trim_unprotected') THEN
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
      OR coalesce(jsonb_typeof(p_payload->'lines'),'missing') NOT IN ('null','array') THEN
     RETURN false;
   END IF;
   -- A plan that rewrites the master's recurrence names the version it writes
   -- against and carries recurrence lines only (as googleEventObservation accepts them).
   IF jsonb_typeof(p_payload->'lines')='array' AND (jsonb_array_length(p_payload->'lines') NOT BETWEEN 1 AND 10
      OR jsonb_typeof(p_payload->'masterEtag') IS DISTINCT FROM 'string' OR nullif(p_payload->>'masterEtag','') IS NULL
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_payload->'lines') l
        WHERE jsonb_typeof(l)<>'string' OR (l#>>'{}') !~ '^(RRULE|EXDATE|RDATE)[:;]' OR (l#>>'{}') ~ '[\r\n]' OR length(l#>>'{}')>1000)) THEN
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
   IF jsonb_typeof(m.stop_plan->'lines')='array' THEN
     -- irori trimmed the master: its new version is taken only for exactly the
     -- planned recurrence, with the title and time the series was retired with.
     IF jsonb_typeof(p_payload->'doc'->'rule'->'lines') IS DISTINCT FROM 'array'
        OR (SELECT jsonb_agg(x ORDER BY x) FROM jsonb_array_elements_text(p_payload->'doc'->'rule'->'lines') x)
           IS DISTINCT FROM (SELECT jsonb_agg(x ORDER BY x) FROM jsonb_array_elements_text(m.stop_plan->'lines') x)
        OR p_payload->'doc'->'title' IS DISTINCT FROM m.common->'title'
        OR p_payload->'doc'->'timing' IS DISTINCT FROM m.common->'timing' THEN
       RETURN false;
     END IF;
   ELSIF p_payload->>'etag' IS DISTINCT FROM m.etag THEN
     -- Without a trim the master is never written, so it must still be the version retirement recorded.
     RETURN false;
   END IF;
   UPDATE public.google_managed_events SET retired_master=false,common=p_payload->'doc',etag=p_payload->>'etag',
     stopped_etag=p_payload->>'etag',stop_plan=NULL,stop_note=note,pending=false,intent=NULL,observed=NULL,conflict_id=NULL,choice=NULL
    WHERE calendar_id=p_calendar AND event_id=m.event_id;
 END IF;
 RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.google_managed_stop_record(text,timestamptz,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.google_managed_stop_record(text,timestamptz,text,text,jsonb) TO service_role;
