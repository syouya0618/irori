-- #279 forward compatibility, step 1: the production shape before `supabase db push`.
-- Runs on the job's disposable local DB at the #278 schema (the #279 migrations are
-- held back). Synthetic rows only: example.test users, made-up calendar IDs.
\set ON_ERROR_STOP on

CREATE SCHEMA compat_279;
CREATE FUNCTION compat_279.expect(passed boolean, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF passed IS NOT TRUE THEN RAISE EXCEPTION 'compat FAILED: %', label; END IF;
  RAISE NOTICE 'compat ok: %', label;
END $$;
-- The statement runs under the caller's role, in a subtransaction that is rolled back.
CREATE FUNCTION compat_279.expect_error(statement text, code text, label text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN
    EXECUTE statement;
  EXCEPTION WHEN OTHERS THEN
    IF SQLSTATE = code THEN RAISE NOTICE 'compat ok: % (SQLSTATE %)', label, SQLSTATE; RETURN; END IF;
    RAISE EXCEPTION 'compat FAILED: % (SQLSTATE % %)', label, SQLSTATE, SQLERRM;
  END;
  RAISE EXCEPTION 'compat FAILED: % (no error)', label;
END $$;
GRANT USAGE ON SCHEMA compat_279 TO authenticated, service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA compat_279 TO authenticated, service_role;

SELECT compat_279.expect(to_regclass('public.google_calendar_exports') IS NOT NULL AND to_regclass('public.google_managed_events') IS NULL
  AND to_regprocedure('public.google_sharing_schema_ready()') IS NOT NULL,
  '#278 schema: its export table exists and no #279 object does');

-- H1 shares through #278; H2 never connected Google.
INSERT INTO households(id,name) VALUES
 ('13000000-0000-4000-8000-000000000001','compat sharing household'),
 ('13000000-0000-4000-8000-000000000002','compat other household');
INSERT INTO auth.users(id,email) VALUES
 ('23000000-0000-4000-8000-000000000001','compat-a@example.test'),
 ('23000000-0000-4000-8000-000000000002','compat-b@example.test'),
 ('23000000-0000-4000-8000-000000000003','compat-c@example.test');
UPDATE profiles SET household_id='13000000-0000-4000-8000-000000000001',is_approved=true,role='owner' WHERE id='23000000-0000-4000-8000-000000000001';
UPDATE profiles SET household_id='13000000-0000-4000-8000-000000000001',is_approved=true,role='member' WHERE id='23000000-0000-4000-8000-000000000002';
UPDATE profiles SET household_id='13000000-0000-4000-8000-000000000002',is_approved=true,role='owner' WHERE id='23000000-0000-4000-8000-000000000003';
INSERT INTO google_connections(id,user_id,household_id,google_account_id,google_email) VALUES
 ('33000000-0000-4000-8000-000000000001','23000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000001','compat-a-subject','compat-a@example.test'),
 ('33000000-0000-4000-8000-000000000002','23000000-0000-4000-8000-000000000002','13000000-0000-4000-8000-000000000001','compat-b-subject','compat-b@example.test');
-- A exports one way to the calendar #278 created; B's calendar creation is in flight at the migration.
INSERT INTO google_calendar_exports(connection_id,household_id,enabled,calendar_id,provisioning,last_synced_at) VALUES
 ('33000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000001',true,'compat-a-278-calendar',false,now()),
 ('33000000-0000-4000-8000-000000000002','13000000-0000-4000-8000-000000000001',false,NULL,true,NULL);
-- A imports one personal calendar (#278 import, read only).
INSERT INTO google_calendar_subscriptions(id,connection_id,household_id,google_calendar_id,summary,is_selected) VALUES
 ('33000000-0000-4000-8000-000000000010','33000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000001','compat-a-personal','個人',true);

INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,series_id,child_id,created_by) VALUES
 ('43000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000001','単発の予定',true,current_date+2,current_date+2,'native',NULL,NULL,'23000000-0000-4000-8000-000000000001'),
 -- A series the way #278 materializes it: series_id is the first row's id. One date is past the 365-day window.
 ('43000000-0000-4000-8000-000000000011','13000000-0000-4000-8000-000000000001','習い事',true,current_date+7,current_date+7,'native','43000000-0000-4000-8000-000000000011',NULL,'23000000-0000-4000-8000-000000000001'),
 ('43000000-0000-4000-8000-000000000012','13000000-0000-4000-8000-000000000001','習い事',true,current_date+14,current_date+14,'native','43000000-0000-4000-8000-000000000011',NULL,'23000000-0000-4000-8000-000000000001'),
 ('43000000-0000-4000-8000-000000000013','13000000-0000-4000-8000-000000000001','習い事',true,current_date+400,current_date+400,'native','43000000-0000-4000-8000-000000000011',NULL,'23000000-0000-4000-8000-000000000001'),
 ('43000000-0000-4000-8000-000000000002','13000000-0000-4000-8000-000000000001','過去の予定',true,current_date-120,current_date-120,'native',NULL,NULL,'23000000-0000-4000-8000-000000000001'),
 ('43000000-0000-4000-8000-000000000003','13000000-0000-4000-8000-000000000001','子の健診',true,current_date+3,current_date+3,'native',NULL,
   (SELECT id FROM children WHERE household_id='13000000-0000-4000-8000-000000000001' AND is_legacy),'23000000-0000-4000-8000-000000000001'),
 ('43000000-0000-4000-8000-000000000004','13000000-0000-4000-8000-000000000002','他の世帯の予定',true,current_date+2,current_date+2,'native',NULL,NULL,'23000000-0000-4000-8000-000000000003');
INSERT INTO calendar_events(household_id,title,is_all_day,start_date,end_date,source,google_event_id,google_calendar_id,subscription_id) VALUES
 ('13000000-0000-4000-8000-000000000001','個人の予定',true,current_date+2,current_date+2,'google','compat-personal-1','compat-a-personal','33000000-0000-4000-8000-000000000010');

SELECT compat_279.expect((SELECT count(*) FROM calendar_events WHERE household_id IN ('13000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000002'))=8,
  '#278 state: 8 synthetic events (single, 3-date series, past, child, other household, imported)');
