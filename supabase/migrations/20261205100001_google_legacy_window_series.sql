-- A dedicated calendar still exported one way by #278 (a legacy binding whose
-- export is not bidirectional) holds every occurrence of a series as a single
-- copy under the deterministic ID 'irori'||event id. 20261126110001 marks the
-- series that exist at migration time as legacy on such a calendar, but a series
-- inserted afterwards got a master queued there. That happens whenever #278 code
-- runs against this schema: between `supabase db push` and the merge, and after a
-- code rollback (the database is never rolled back). Once the owner turns on
-- two-way sharing, the master's generated occurrences would sit next to the #278
-- single copies (duplicates in Google), and observing such a copy would collide
-- with the occurrence binding (the worker could not finish a pass).
--
-- On such a calendar a new series therefore stays legacy: its occurrences are
-- reconciled as single events by their deterministic IDs, exactly like the
-- series that existed at migration time. A legacy calendar that is already
-- bidirectional, and every calendar irori created itself, are unaffected.
CREATE OR REPLACE FUNCTION irori_private.queue_google_series() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   INSERT INTO public.google_legacy_series(calendar_id,series_id)
   SELECT c.calendar_id,NEW.series_id FROM public.google_managed_calendars c
   WHERE c.household_id=NEW.household_id AND c.legacy AND EXISTS(
    SELECT 1 FROM public.google_calendar_exports x
    WHERE x.calendar_id=c.calendar_id AND x.household_id=c.household_id AND NOT x.bidirectional)
   ON CONFLICT DO NOTHING;
 END IF;
 INSERT INTO public.google_managed_events(calendar_id,event_id,remote_id,is_master)
 SELECT c.calendar_id,NEW.root_id,'s'||replace(NEW.root_id::text,'-',''),true
 FROM public.google_managed_calendars c WHERE c.household_id=NEW.household_id AND NOT EXISTS(
  SELECT 1 FROM public.google_legacy_series l WHERE l.calendar_id=c.calendar_id AND l.series_id=NEW.series_id)
 ON CONFLICT(calendar_id,event_id) DO UPDATE SET pending=true,queued_at=clock_timestamp();
 RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION irori_private.queue_google_series() FROM PUBLIC,anon,authenticated;

-- Masters already queued on such a calendar (only if the earlier migrations were
-- applied before this one and #278 code inserted a series in between). The worker
-- never runs for a calendar that is not bidirectional, so a master there that has
-- no common ancestor, version or intent was never sent: dropping it writes nothing
-- to Google. The series becomes legacy on that calendar like the ones above.
WITH stale AS (
 SELECT m.calendar_id,m.event_id,s.series_id FROM public.google_managed_events m
 JOIN public.google_managed_calendars c ON c.calendar_id=m.calendar_id
 JOIN public.google_family_series s ON s.root_id=m.event_id AND s.household_id=c.household_id
 WHERE m.is_master AND c.legacy AND m.common IS NULL AND m.etag IS NULL AND m.intent IS NULL
   AND m.conflict_id IS NULL AND NOT m.retired_master AND m.stop_plan IS NULL AND m.stopped_etag IS NULL
   AND EXISTS(SELECT 1 FROM public.google_calendar_exports x
    WHERE x.calendar_id=c.calendar_id AND x.household_id=c.household_id AND NOT x.bidirectional)
), marked AS (
 INSERT INTO public.google_legacy_series(calendar_id,series_id) SELECT calendar_id,series_id FROM stale ON CONFLICT DO NOTHING
)
DELETE FROM public.google_managed_events m USING stale WHERE m.calendar_id=stale.calendar_id AND m.event_id=stale.event_id;
