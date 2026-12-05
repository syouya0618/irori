-- #279 forward compatibility, step 2: right after 20261126110001, 20261202100001 and
-- 20261204100001 were applied the way `supabase db push` applies them, before
-- 20261205100001. First what the migration made of the #278 data, then the control:
-- what the #278 app does to this schema when nothing marks its new series legacy.
\set ON_ERROR_STOP on

-- What the migration made of the #278 state.
SELECT compat_279.expect((SELECT jsonb_build_array(household_id,user_id,google_account_id,marker,legacy) FROM google_managed_calendars WHERE calendar_id='compat-a-278-calendar')
  = '["13000000-0000-4000-8000-000000000001","23000000-0000-4000-8000-000000000001","compat-a-subject","33000000-0000-4000-8000-000000000001",true]'::jsonb,
  'migration: A''s #278 calendar is bound as legacy, marked with the #278 connection');
SELECT compat_279.expect((SELECT count(*) FROM google_managed_calendars)=1, 'migration: no calendar is bound for B, whose calendar did not exist yet');
SELECT compat_279.expect((SELECT jsonb_agg(jsonb_build_array(user_id,marker,attempted) ORDER BY user_id) FROM google_calendar_provisioning)
  = '[["23000000-0000-4000-8000-000000000001","33000000-0000-4000-8000-000000000001",true],["23000000-0000-4000-8000-000000000002","33000000-0000-4000-8000-000000000002",true]]'::jsonb,
  'migration: both #278 exports are recorded as attempted, so neither creates a second calendar');
SELECT compat_279.expect(NOT EXISTS(SELECT 1 FROM google_calendar_exports WHERE bidirectional)
  AND (SELECT jsonb_agg(jsonb_build_array(enabled,calendar_id) ORDER BY connection_id) FROM google_calendar_exports)
   = '[[true,"compat-a-278-calendar"],[false,null]]'::jsonb,
  'migration: no export became two-way, and #278''s own columns are unchanged');
SELECT compat_279.expect(EXISTS(SELECT 1 FROM google_legacy_series WHERE calendar_id='compat-a-278-calendar' AND series_id='43000000-0000-4000-8000-000000000011'),
  'migration: the existing series stays #278 single copies on A''s calendar');
SELECT compat_279.expect((SELECT count(*) FROM google_family_series WHERE household_id='13000000-0000-4000-8000-000000000001')=1
  AND (SELECT count(*) FROM google_series_occurrences WHERE series_id='43000000-0000-4000-8000-000000000011')=3,
  'migration: the existing series is registered with all three dates');
SELECT compat_279.expect(NOT EXISTS(SELECT 1 FROM google_managed_events WHERE is_master), 'migration: no series master is queued anywhere');
SELECT compat_279.expect((SELECT jsonb_agg(event_id ORDER BY event_id) FROM google_managed_events WHERE calendar_id='compat-a-278-calendar'
   AND legacy_unverified AND pending AND remote_id='irori'||replace(event_id::text,'-',''))
  = '["43000000-0000-4000-8000-000000000001","43000000-0000-4000-8000-000000000011","43000000-0000-4000-8000-000000000012"]'::jsonb
  AND (SELECT count(*) FROM google_managed_events)=3,
  'migration: exactly the shareable in-window events become unverified #278 copies (not the past, far, child, imported or other-household ones)');
SELECT compat_279.expect(public.google_managed_sync_ready(), 'migration: the two-way schema reports ready');

-- The #278 app creates a series in the window (createCalendarEvent: one INSERT, series_id = first id).
GRANT SELECT, INSERT, UPDATE, DELETE ON calendar_events TO authenticated, service_role;
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"23000000-0000-4000-8000-000000000001","role":"authenticated"}',false);
INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,series_id,created_by) VALUES
 ('43000000-0000-4000-8000-000000000021','13000000-0000-4000-8000-000000000001','窓の間の繰り返し',true,current_date+5,current_date+5,'native','43000000-0000-4000-8000-000000000021','23000000-0000-4000-8000-000000000001'),
 ('43000000-0000-4000-8000-000000000022','13000000-0000-4000-8000-000000000001','窓の間の繰り返し',true,current_date+12,current_date+12,'native','43000000-0000-4000-8000-000000000021','23000000-0000-4000-8000-000000000001');
RESET ROLE;
-- Control: without 20261205100001 a master is queued on the calendar #278 still fills with
-- single copies of these same dates. Turning on two-way sharing would then show them twice.
SELECT compat_279.expect(EXISTS(SELECT 1 FROM google_managed_events m JOIN google_family_series s ON s.root_id=m.event_id
   WHERE s.series_id='43000000-0000-4000-8000-000000000021' AND m.calendar_id='compat-a-278-calendar' AND m.is_master)
  AND NOT EXISTS(SELECT 1 FROM google_legacy_series WHERE series_id='43000000-0000-4000-8000-000000000021'),
  'control: before 20261205100001 a series the #278 app creates gets a master on A''s #278 calendar (the duplicate hazard reproduces)');
