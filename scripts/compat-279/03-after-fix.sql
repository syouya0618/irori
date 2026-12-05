-- #279 forward compatibility, step 3: every #279 migration applied. The #278 app,
-- its one-way export and its import keep running on this schema until the merge,
-- and again after a code rollback (the database is never rolled back). Each write
-- below is the one the #278 code issues (git show 6fbfaca3: src/app/(main)/calendar/actions.ts,
-- src/lib/google/export-sync.ts, src/lib/google/sync.ts), under the role it uses.
\set ON_ERROR_STOP on

-- 20261205100001 repaired the control of step 2: never sent, so nothing reached Google.
SELECT compat_279.expect(EXISTS(SELECT 1 FROM google_legacy_series WHERE calendar_id='compat-a-278-calendar' AND series_id='43000000-0000-4000-8000-000000000021')
  AND NOT EXISTS(SELECT 1 FROM google_managed_events m JOIN google_family_series s ON s.root_id=m.event_id
   WHERE s.series_id='43000000-0000-4000-8000-000000000021' AND m.is_master),
  'fix: the series created before 20261205100001 is legacy on A''s calendar and its unsent master is gone');

-- ── The #278 app (authenticated A) ─────────────────────────────────────────
SET ROLE authenticated;
SELECT set_config('request.jwt.claims','{"sub":"23000000-0000-4000-8000-000000000001","role":"authenticated"}',false);
-- createCalendarEvent, single: the client's idempotency id is the primary key.
INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,created_by) VALUES
 ('43000000-0000-4000-8000-000000000031','13000000-0000-4000-8000-000000000001','窓の間の単発',true,current_date+4,current_date+4,'native','23000000-0000-4000-8000-000000000001');
SELECT compat_279.expect_error($$INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,created_by) VALUES
 ('43000000-0000-4000-8000-000000000031','13000000-0000-4000-8000-000000000001','窓の間の単発',true,current_date+4,current_date+4,'native','23000000-0000-4000-8000-000000000001')$$,
 '23505','app: a resent create still answers 23505, which #278 reads as an idempotent replay');
-- createCalendarEvent, series.
INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,series_id,created_by) VALUES
 ('43000000-0000-4000-8000-000000000041','13000000-0000-4000-8000-000000000001','窓の間の習い事',true,current_date+6,current_date+6,'native','43000000-0000-4000-8000-000000000041','23000000-0000-4000-8000-000000000001'),
 ('43000000-0000-4000-8000-000000000042','13000000-0000-4000-8000-000000000001','窓の間の習い事',true,current_date+13,current_date+13,'native','43000000-0000-4000-8000-000000000041','23000000-0000-4000-8000-000000000001');
-- updateCalendarEvent: conditional on the version the screen read.
WITH saved AS (
 UPDATE calendar_events SET title='単発の予定（変更）',memo='メモ' WHERE id='43000000-0000-4000-8000-000000000001'
  AND household_id='13000000-0000-4000-8000-000000000001' AND source='native'
  AND updated_at=(SELECT updated_at FROM calendar_events WHERE id='43000000-0000-4000-8000-000000000001') RETURNING id)
SELECT compat_279.expect((SELECT count(*) FROM saved)=1, 'app: an edit of a shared event saves');
-- updateCalendarEvent of one occurrence (series_id is never written).
WITH saved AS (
 UPDATE calendar_events SET start_date=current_date+15,end_date=current_date+15 WHERE id='43000000-0000-4000-8000-000000000012'
  AND household_id='13000000-0000-4000-8000-000000000001' AND source='native' RETURNING id)
SELECT compat_279.expect((SELECT count(*) FROM saved)=1, 'app: moving one occurrence of an existing series saves');
-- deleteCalendarEvent (one event) and deleteCalendarEventSeries (#278: a plain DELETE by series_id).
WITH gone AS (DELETE FROM calendar_events WHERE id='43000000-0000-4000-8000-000000000031' AND household_id='13000000-0000-4000-8000-000000000001' AND source='native' RETURNING id)
SELECT compat_279.expect((SELECT count(*) FROM gone)=1, 'app: deleting one event works');
WITH gone AS (DELETE FROM calendar_events WHERE household_id='13000000-0000-4000-8000-000000000001' AND series_id='43000000-0000-4000-8000-000000000011' AND source='native' RETURNING id)
SELECT compat_279.expect((SELECT count(*) FROM gone)=3, 'app: deleting a whole series the #278 way removes all three dates');
-- A late resend of a create whose event was deleted meanwhile is refused instead of reviving it.
SELECT compat_279.expect_error($$INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,created_by) VALUES
 ('43000000-0000-4000-8000-000000000031','13000000-0000-4000-8000-000000000001','窓の間の単発',true,current_date+4,current_date+4,'native','23000000-0000-4000-8000-000000000001')$$,
 '23514','app: a late resend of a shared event deleted meanwhile is refused, not revived (#278 shows its save error)');
RESET ROLE;
SELECT compat_279.expect(EXISTS(SELECT 1 FROM google_legacy_series WHERE calendar_id='compat-a-278-calendar' AND series_id='43000000-0000-4000-8000-000000000041')
  AND NOT EXISTS(SELECT 1 FROM google_managed_events m JOIN google_family_series s ON s.root_id=m.event_id WHERE s.series_id='43000000-0000-4000-8000-000000000041' AND m.is_master),
  'app: a series created in the window stays #278 single copies on A''s calendar (no master)');
SELECT compat_279.expect((SELECT jsonb_agg(event_id ORDER BY event_id) FROM google_event_deletions WHERE household_id='13000000-0000-4000-8000-000000000001')
  = '["43000000-0000-4000-8000-000000000011","43000000-0000-4000-8000-000000000012","43000000-0000-4000-8000-000000000031"]'::jsonb,
  'app: deletions of shared events are remembered (the far date was never shared)');
SELECT compat_279.expect(NOT EXISTS(SELECT 1 FROM google_managed_events m JOIN calendar_events e ON e.id=m.event_id
   WHERE e.source='google' OR e.child_id IS NOT NULL OR e.household_id<>'13000000-0000-4000-8000-000000000001'),
  'app: nothing imported, child-scoped or from another household is queued for sharing');

-- ── The #278 one-way export (service role) ────────────────────────────────
SET ROLE service_role;
WITH leased AS (
 UPDATE google_calendar_exports SET lease_until=now()+interval '2 minutes'
  WHERE connection_id='33000000-0000-4000-8000-000000000001' AND household_id='13000000-0000-4000-8000-000000000001'
  AND (lease_until IS NULL OR lease_until<now())
 RETURNING connection_id,household_id,enabled,calendar_id,provisioning,lease_until,last_synced_at,last_error)
SELECT compat_279.expect((SELECT count(*) FROM leased)=1, 'export: #278 takes its lease on a one-way export');
WITH done AS (
 UPDATE google_calendar_exports SET last_synced_at=now(),last_error=NULL,lease_until=NULL
  WHERE connection_id='33000000-0000-4000-8000-000000000001' AND household_id='13000000-0000-4000-8000-000000000001' AND lease_until IS NOT NULL
 RETURNING connection_id)
SELECT compat_279.expect((SELECT count(*) FROM done)=1, 'export: #278 records its pass and releases the lease');
-- ── The #278 import (service role): upsert and delete of imported rows ─────
INSERT INTO calendar_events(household_id,title,is_all_day,start_date,end_date,source,google_event_id,google_calendar_id,subscription_id,synced_at) VALUES
 ('13000000-0000-4000-8000-000000000001','個人の予定（変更）',true,current_date+2,current_date+2,'google','compat-personal-1','compat-a-personal','33000000-0000-4000-8000-000000000010',now()),
 ('13000000-0000-4000-8000-000000000001','個人の別の予定',true,current_date+8,current_date+8,'google','compat-personal-2','compat-a-personal','33000000-0000-4000-8000-000000000010',now())
 ON CONFLICT (household_id,google_calendar_id,google_event_id) DO UPDATE SET title=excluded.title,synced_at=excluded.synced_at;
WITH gone AS (DELETE FROM calendar_events WHERE household_id='13000000-0000-4000-8000-000000000001' AND google_calendar_id='compat-a-personal'
  AND google_event_id IN ('compat-personal-2') RETURNING id)
SELECT compat_279.expect((SELECT count(*) FROM gone)=1, 'import: #278 upserts and deletes imported rows');
RESET ROLE;
SELECT compat_279.expect(NOT EXISTS(SELECT 1 FROM google_managed_events m JOIN calendar_events e ON e.id=m.event_id WHERE e.source='google'),
  'import: imported rows are never queued for sharing');

-- ── After a code rollback: B had turned on two-way sharing under #279 ──────
UPDATE google_calendar_exports SET calendar_id='compat-b-279-calendar',provisioning=false,enabled=true,bidirectional=true,worker_nonce=gen_random_uuid()
 WHERE connection_id='33000000-0000-4000-8000-000000000002';
INSERT INTO google_managed_calendars(calendar_id,household_id,user_id,google_account_id,marker) VALUES
 ('compat-b-279-calendar','13000000-0000-4000-8000-000000000001','23000000-0000-4000-8000-000000000002','compat-b-subject','33000000-0000-4000-8000-000000000002');
SET ROLE service_role;
SELECT compat_279.expect_error($$UPDATE google_calendar_exports SET lease_until=now()+interval '2 minutes'
  WHERE connection_id='33000000-0000-4000-8000-000000000002' AND household_id='13000000-0000-4000-8000-000000000001' AND (lease_until IS NULL OR lease_until<now())$$,
 '55P03','rollback: #278''s export cannot take the lease of a two-way calendar, so it never writes there (and cannot stop it either)');
RESET ROLE;
SET ROLE authenticated;
INSERT INTO calendar_events(id,household_id,title,is_all_day,start_date,end_date,source,created_by) VALUES
 ('43000000-0000-4000-8000-000000000051','13000000-0000-4000-8000-000000000001','戻した後の予定',true,current_date+9,current_date+9,'native','23000000-0000-4000-8000-000000000001');
RESET ROLE;
SELECT compat_279.expect((SELECT count(*) FROM google_managed_events WHERE event_id='43000000-0000-4000-8000-000000000051' AND pending)=2,
  'rollback: the #278 app still saves events, and they wait for both calendars');

-- ── When sharing resumes under #279 ────────────────────────────────────────
UPDATE google_calendar_exports SET lease_until=now()+interval '10 minutes',worker_nonce=gen_random_uuid() WHERE connection_id='33000000-0000-4000-8000-000000000002';
UPDATE google_calendar_exports SET bidirectional=true WHERE connection_id='33000000-0000-4000-8000-000000000001';
UPDATE google_calendar_exports SET lease_until=now()+interval '10 minutes',worker_nonce=gen_random_uuid() WHERE connection_id='33000000-0000-4000-8000-000000000001';
-- B (a calendar irori created): the series #278 deleted with a plain DELETE is not recreated.
SELECT compat_279.expect(google_managed_exchange('compat-b-279-calendar',(SELECT lease_until FROM google_calendar_exports WHERE connection_id='33000000-0000-4000-8000-000000000002'),
  (SELECT 's'||replace(root_id::text,'-','') FROM google_family_series WHERE series_id='43000000-0000-4000-8000-000000000011'),'missing',NULL,NULL,NULL,
  '43000000-0000-4000-8000-000000000011',true)->>'action'='none',
  'resume: a series #278 deleted is not recreated on a calendar that starts sharing later');
SELECT compat_279.expect(google_managed_exchange('compat-b-279-calendar',(SELECT lease_until FROM google_calendar_exports WHERE connection_id='33000000-0000-4000-8000-000000000002'),
  (SELECT 's'||replace(root_id::text,'-','') FROM google_family_series WHERE series_id='43000000-0000-4000-8000-000000000041'),'missing',NULL,NULL,NULL,
  '43000000-0000-4000-8000-000000000041',true)->>'action'='insert',
  'resume: a live series is created as one master on a calendar #278 never filled (control)');
-- A (the #278 calendar): an occurrence of the window series is a single event matched to its #278 copy.
SELECT compat_279.expect(google_managed_series_context('compat-a-278-calendar',(SELECT lease_until FROM google_calendar_exports WHERE connection_id='33000000-0000-4000-8000-000000000001'),
  'irori43000000000040008000000000000041')='{}'::jsonb,
  'resume: on A an occurrence of the window series is a single event, not an instance of a master');
SELECT compat_279.expect(google_managed_exchange('compat-a-278-calendar',(SELECT lease_until FROM google_calendar_exports WHERE connection_id='33000000-0000-4000-8000-000000000001'),
  'irori43000000000040008000000000000041','present',(SELECT irori_private.google_event_doc(e) FROM calendar_events e WHERE id='43000000-0000-4000-8000-000000000041'),
  'etag-of-the-278-copy','43000000-0000-4000-8000-000000000041')->>'action'='none',
  'resume: its #278 copy is adopted under the same ID, nothing is written and nothing is duplicated');
-- A's single event shared before the migration: its #278 copy (kept current by the one-way export) is adopted as is.
SELECT compat_279.expect(google_managed_exchange('compat-a-278-calendar',(SELECT lease_until FROM google_calendar_exports WHERE connection_id='33000000-0000-4000-8000-000000000001'),
  'irori43000000000040008000000000000001','present',(SELECT irori_private.google_event_doc(e) FROM calendar_events e WHERE id='43000000-0000-4000-8000-000000000001'),
  'etag-of-the-278-copy-1','43000000-0000-4000-8000-000000000001')->>'action'='none',
  'resume: a copy #278 shared before the migration is adopted under the same ID, nothing is written');
SELECT compat_279.expect((SELECT NOT legacy_unverified AND common IS NOT NULL AND NOT pending FROM google_managed_events
   WHERE calendar_id='compat-a-278-calendar' AND remote_id='irori43000000000040008000000000000001'),
  'resume: that copy is now verified with a common version, so later edits merge three ways');
SELECT compat_279.expect(NOT EXISTS(SELECT 1 FROM google_managed_events WHERE calendar_id='compat-a-278-calendar' AND is_master),
  'resume: A''s #278 calendar still has no series master');
