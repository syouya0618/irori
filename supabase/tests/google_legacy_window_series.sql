-- #278 code keeps running against the #279 schema between `supabase db push` and
-- the merge, and after a code rollback. Its one-way export writes every
-- occurrence of a series as a single copy ('irori' + event id). On a calendar
-- still in that mode (a legacy binding whose export is not bidirectional) a
-- series that code creates must stay legacy, so that turning on two-way sharing
-- later reconciles those copies by ID instead of queueing a master that would
-- generate the same occurrences again (20261205100001). A calendar irori created,
-- and a legacy one after its owner turned on two-way sharing, get masters as before.
-- Run: supabase test db supabase/tests/google_legacy_window_series.sql
BEGIN;
SELECT plan(9);
INSERT INTO households(id,name) VALUES('12000000-0000-4000-8000-000000000001','legacy window fixture');
INSERT INTO auth.users(id,email) VALUES('22000000-0000-4000-8000-000000000001','window-one@example.test'),('22000000-0000-4000-8000-000000000002','window-two@example.test');
UPDATE profiles SET household_id='12000000-0000-4000-8000-000000000001',is_approved=true,role='member'
 WHERE id IN ('22000000-0000-4000-8000-000000000001','22000000-0000-4000-8000-000000000002');
INSERT INTO google_connections(id,user_id,household_id,google_account_id,google_email)
 SELECT id,id,household_id,id::text,'window@example.test' FROM profiles WHERE household_id='12000000-0000-4000-8000-000000000001';
-- A: a #278 one-way export. B: two-way sharing on a calendar irori created.
INSERT INTO google_calendar_exports(connection_id,household_id,calendar_id,enabled,bidirectional)
 SELECT id,household_id,google_account_id,true,id='22000000-0000-4000-8000-000000000002' FROM google_connections
 WHERE household_id='12000000-0000-4000-8000-000000000001';
-- A single event and a series that exist before A's calendar is bound.
INSERT INTO calendar_events(id,household_id,series_id,title,is_all_day,start_date,end_date,source) VALUES
 ('42000000-0000-4000-8000-000000000001','12000000-0000-4000-8000-000000000001',NULL,'既存の単発',true,current_date+3,current_date+3,'native'),
 ('42000000-0000-4000-8000-000000000002','12000000-0000-4000-8000-000000000001','42000000-0000-4000-8000-000000000002','既存の繰り返し',true,current_date+4,current_date+4,'native'),
 ('42000000-0000-4000-8000-000000000003','12000000-0000-4000-8000-000000000001','42000000-0000-4000-8000-000000000002','既存の繰り返し',true,current_date+11,current_date+11,'native');
-- A is bound legacy (as 20261126110001 does for a #278 export, and bindTarget for a calendar #278 set up later); B fresh.
INSERT INTO google_managed_calendars(calendar_id,household_id,user_id,google_account_id,marker,legacy)
 SELECT google_account_id,household_id,user_id,google_account_id,id,id='22000000-0000-4000-8000-000000000001' FROM google_connections
 WHERE household_id='12000000-0000-4000-8000-000000000001';
CREATE FUNCTION pg_temp.masters(series uuid) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_array(
  (SELECT count(*) FROM google_managed_events m JOIN google_family_series s ON s.root_id=m.event_id
    WHERE s.series_id=series AND m.is_master AND m.calendar_id='22000000-0000-4000-8000-000000000001'),
  (SELECT count(*) FROM google_managed_events m JOIN google_family_series s ON s.root_id=m.event_id
    WHERE s.series_id=series AND m.is_master AND m.calendar_id='22000000-0000-4000-8000-000000000002'),
  EXISTS(SELECT 1 FROM google_legacy_series WHERE calendar_id='22000000-0000-4000-8000-000000000001' AND series_id=series))
$$;

SELECT is(pg_temp.masters('42000000-0000-4000-8000-000000000002'),'[0,1,true]'::jsonb,
 'binding: a series that existed is legacy on A (no master) and has a master on B');
SELECT is((SELECT count(*) FROM google_managed_events WHERE calendar_id='22000000-0000-4000-8000-000000000001' AND legacy_unverified
 AND remote_id='irori'||replace(event_id::text,'-','') AND event_id IN ('42000000-0000-4000-8000-000000000001','42000000-0000-4000-8000-000000000002','42000000-0000-4000-8000-000000000003')),
 3::bigint,'binding: A''s existing events are unverified single copies under their #278 IDs');

-- The #278 app creates a series while A's calendar is still exported one way.
GRANT SELECT, INSERT, UPDATE, DELETE ON calendar_events TO authenticated;
SET LOCAL role authenticated;
SELECT set_config('request.jwt.claims',json_build_object('sub','22000000-0000-4000-8000-000000000001','role','authenticated')::text,true);
SELECT lives_ok($$
 INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,series_id,created_by) VALUES
  ('42000000-0000-4000-8000-000000000010','12000000-0000-4000-8000-000000000001','窓の間の繰り返し',true,current_date+5,current_date+5,'native','42000000-0000-4000-8000-000000000010','22000000-0000-4000-8000-000000000001'),
  ('42000000-0000-4000-8000-000000000011','12000000-0000-4000-8000-000000000001','窓の間の繰り返し',true,current_date+12,current_date+12,'native','42000000-0000-4000-8000-000000000010','22000000-0000-4000-8000-000000000001')
$$,'window: the #278 app still creates a series');
RESET role;
SELECT is(pg_temp.masters('42000000-0000-4000-8000-000000000010'),'[0,1,true]'::jsonb,
 'window: that series is legacy on A, which #278 fills with single copies, and has a master on B');
SELECT is((SELECT count(*) FROM google_managed_events WHERE calendar_id='22000000-0000-4000-8000-000000000001' AND NOT is_master
 AND remote_id='irori'||replace(event_id::text,'-','') AND event_id IN ('42000000-0000-4000-8000-000000000010','42000000-0000-4000-8000-000000000011')),
 2::bigint,'window: on A its occurrences are reconciled under the IDs of the #278 copies');
SELECT ok(NOT EXISTS(SELECT 1 FROM google_managed_events m JOIN google_series_occurrences o ON o.event_id=m.event_id
 JOIN google_family_series s USING(household_id,series_id) JOIN google_managed_events root ON root.calendar_id=m.calendar_id AND root.event_id=s.root_id
 WHERE m.calendar_id='22000000-0000-4000-8000-000000000001' AND o.series_id='42000000-0000-4000-8000-000000000010'),
 'window: no occurrence on A is tied to a master, so none is rebound to a generated instance');

-- A turns on two-way sharing: from now on irori writes A's calendar itself.
UPDATE google_calendar_exports SET bidirectional=true WHERE connection_id='22000000-0000-4000-8000-000000000001';
SET LOCAL role authenticated;
SELECT lives_ok($$
 INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,series_id,created_by) VALUES
  ('42000000-0000-4000-8000-000000000020','12000000-0000-4000-8000-000000000001','共有の後の繰り返し',true,current_date+6,current_date+6,'native','42000000-0000-4000-8000-000000000020','22000000-0000-4000-8000-000000000001'),
  ('42000000-0000-4000-8000-000000000021','12000000-0000-4000-8000-000000000001','共有の後の繰り返し',true,current_date+13,current_date+13,'native','42000000-0000-4000-8000-000000000020','22000000-0000-4000-8000-000000000001')
$$,'after the opt-in: a new series');
RESET role;
SELECT is(pg_temp.masters('42000000-0000-4000-8000-000000000020'),'[1,1,false]'::jsonb,
 'after the opt-in: a new series gets a master on both calendars (control)');
SELECT is(pg_temp.masters('42000000-0000-4000-8000-000000000010'),'[0,1,true]'::jsonb,
 'after the opt-in: the series created during the window stays legacy on A');
SELECT * FROM finish();
ROLLBACK;
