BEGIN;
SELECT plan(72);
INSERT INTO households(id,name) VALUES('11000000-0000-4000-8000-000000000001','stop fixture');
INSERT INTO auth.users(id,email) VALUES('21000000-0000-4000-8000-000000000001','stop-one@example.test'),('21000000-0000-4000-8000-000000000002','stop-two@example.test');
UPDATE profiles SET household_id='11000000-0000-4000-8000-000000000001',is_approved=true,role='member'
 WHERE id IN ('21000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000002');
INSERT INTO google_connections(id,user_id,household_id,google_account_id,google_email)
 SELECT id,id,household_id,id::text,'stop@example.test' FROM profiles WHERE household_id='11000000-0000-4000-8000-000000000001';
INSERT INTO google_calendar_exports(connection_id,household_id,calendar_id,enabled,bidirectional,lease_until)
 SELECT id,household_id,google_account_id,true,true,now()+interval '10 minutes' FROM google_connections WHERE household_id='11000000-0000-4000-8000-000000000001';
INSERT INTO google_managed_calendars(calendar_id,household_id,user_id,google_account_id,marker)
 SELECT google_account_id,household_id,user_id,google_account_id,id FROM google_connections WHERE household_id='11000000-0000-4000-8000-000000000001';
UPDATE google_managed_calendars SET window_start=current_date-90,window_end=current_date+366 WHERE household_id='11000000-0000-4000-8000-000000000001';

CREATE FUNCTION pg_temp.cal() RETURNS text LANGUAGE sql AS $$ SELECT '21000000-0000-4000-8000-000000000001'::text $$;
CREATE FUNCTION pg_temp.lease() RETURNS timestamptz LANGUAGE sql AS $$ SELECT now()+interval '10 minutes' $$;
CREATE FUNCTION pg_temp.day_doc(title text) RETURNS jsonb LANGUAGE sql AS $$
 SELECT jsonb_build_object('title',title,'timing',jsonb_build_object('start',current_date+1,'end',current_date+1))
$$;
CREATE FUNCTION pg_temp.master_doc(lines jsonb) RETURNS jsonb LANGUAGE sql AS $$
 SELECT pg_temp.day_doc('週1の習い事')||jsonb_build_object('rule',jsonb_build_object('lines',lines,'startZone','Asia/Tokyo','endZone','Asia/Tokyo'))
$$;
CREATE FUNCTION pg_temp.record(step text,payload jsonb) RETURNS boolean LANGUAGE sql AS $$
 SELECT google_managed_stop_record(pg_temp.cal(),pg_temp.lease(),'g-stop-master',step,payload)
$$;
CREATE FUNCTION pg_temp.plan() RETURNS jsonb LANGUAGE sql AS $$
 SELECT google_managed_stop_plan(pg_temp.cal(),pg_temp.lease(),'g-stop-master')
$$;

SELECT ok(NOT has_function_privilege('anon','google_managed_stop_plan(text,timestamptz,text)','EXECUTE')
  AND NOT has_function_privilege('authenticated','google_managed_stop_plan(text,timestamptz,text)','EXECUTE'),'stop plan is worker-only');
SELECT ok(NOT has_function_privilege('anon','google_managed_stop_record(text,timestamptz,text,text,jsonb)','EXECUTE')
  AND NOT has_function_privilege('authenticated','google_managed_stop_record(text,timestamptz,text,text,jsonb)','EXECUTE'),'stop record is worker-only');
SELECT ok(has_function_privilege('service_role','google_managed_stop_record(text,timestamptz,text,text,jsonb)','EXECUTE'),'the worker may record a stop');
SELECT ok(public.google_managed_sync_ready(),'readiness requires the stop RPC');

-- A Google-created endless series with one materialized occurrence.
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-stop-master','present',pg_temp.master_doc('["RRULE:FREQ=WEEKLY"]'),'g1',null,
 '41000000-0000-4000-8000-000000000009',true)->>'action','none','Google master creates the family series');
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-stop-1','present',pg_temp.day_doc('週1の習い事'),'i1',null,
 '41000000-0000-4000-8000-000000000009',false,(current_date+1)::text)->>'action','none','its occurrence becomes a native event');
SELECT is((pg_temp.plan())->>'reason','not_retiring','a live series is not stopped');

-- The family deletes the series after reviewing it.
SELECT set_config('request.jwt.claim.sub','21000000-0000-4000-8000-000000000002',true);
SELECT set_config('request.jwt.claims','{"sub":"21000000-0000-4000-8000-000000000002","role":"authenticated"}',true);
CREATE TEMP TABLE reviewed AS SELECT e.id,e.updated_at,e.series_id,public.calendar_series_revision(e.series_id) AS revision
 FROM calendar_events e WHERE e.series_id='41000000-0000-4000-8000-000000000009';
SELECT is((SELECT count(*) FROM delete_managed_calendar_series((SELECT series_id FROM reviewed),(SELECT id FROM reviewed),(SELECT updated_at FROM reviewed),(SELECT revision FROM reviewed))),1::bigint,'reviewed series deletion removes the occurrence');
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-stop-master','present',pg_temp.master_doc('["RRULE:FREQ=WEEKLY"]'),'g1',null,
 '41000000-0000-4000-8000-000000000009',true)->>'action','none','the master is retired, never deleted');
SELECT ok((SELECT retired_master FROM google_managed_events WHERE calendar_id=pg_temp.cal() AND remote_id='g-stop-master'),'master marked retiring');
SELECT is((pg_temp.plan())->>'reason','children_unsettled','the stop waits for the occurrence cancellation');

SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-stop-1','present',pg_temp.day_doc('週1の習い事'),'i1',null,
 '41000000-0000-4000-8000-000000000009',false,(current_date+1)::text)->>'action','delete','the occurrence is cancelled through its own ETag');
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-stop-1','cancelled',NULL,'i2',null,
 '41000000-0000-4000-8000-000000000009',false,(current_date+1)::text)->>'action','none','the cancellation is acknowledged');
SELECT is((pg_temp.plan())->>'ready','true','settled children make the stop ready');
SELECT is((pg_temp.plan())->>'etag','g1','the plan carries the master version recorded at retirement');
SELECT is((pg_temp.plan())->'children',('[{"remote":"g-stop-1","bound":true,"anchor":"'||(current_date+1)||'","cancelled":true,"kept":false,"etag":"i2"}]')::jsonb,'the cancelled occurrence is listed for the positive control');
-- Separate statements: a subquery in the same statement as the RPC reads the
-- snapshot taken before the RPC wrote, so it would never see the new stamp.
CREATE TEMP TABLE visit AS SELECT stop_visited_at AS at FROM google_managed_events WHERE calendar_id=pg_temp.cal() AND remote_id='g-stop-master';
CREATE TEMP TABLE revisit AS SELECT pg_temp.plan() AS p;
SELECT ok((SELECT at FROM visit) IS NOT NULL AND (SELECT p->>'ready' FROM revisit)='true'
  AND (SELECT stop_visited_at FROM google_managed_events WHERE calendar_id=pg_temp.cal() AND remote_id='g-stop-master')>(SELECT at FROM visit),
  'every visit moves the retiring master to the back of the worker''s turn');

INSERT INTO google_legacy_series VALUES(pg_temp.cal(),'41000000-0000-4000-8000-000000000009');
SELECT is((pg_temp.plan())->>'reason','legacy','a #278 single-event copy is never trimmed');
DELETE FROM google_legacy_series WHERE calendar_id=pg_temp.cal();

SELECT ok(NOT pg_temp.record('plan','{"etag":"other","lines":null,"cut":"2099-12-31","allDay":true,"knownCancelled":[]}'),'a plan for another master version is refused');
SELECT ok(NOT pg_temp.record('plan','{"etag":"g1","lines":["RRULE:FREQ=WEEKLY;UNTIL=20991231"],"cut":"2099-12-31","allDay":true,"knownCancelled":[]}'),'a plan that would rewrite the master without naming the version it writes against is refused');
SELECT ok(pg_temp.record('plan','{"etag":"g1","lines":null,"cut":"2099-12-31","allDay":true,"knownCancelled":["g-stop-far-plain"]}'),'the plan is durable before the occurrence cancellations');
SELECT is(google_managed_series_context(pg_temp.cal(),pg_temp.lease(),'g-stop-master')->'stopPlan'->>'etag','g1','the plan is visible to the worker');

SELECT ok(pg_temp.record('withhold','{"reason":"unconfirmed_exception","count":1,"enqueue":["g-stop-far"]}'),'a withheld stop is recorded');
SELECT ok(EXISTS(SELECT 1 FROM google_managed_inbox WHERE calendar_id=pg_temp.cal() AND remote_id='g-stop-far'),'an unconfirmed occurrence goes back to the queue');
SELECT is((SELECT s->>'reason' FROM jsonb_array_elements(google_managed_status('21000000-0000-4000-8000-000000000001','21000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000001')->'stops') s),
 'unconfirmed_exception','the owner sees why the stop is withheld');
CREATE TEMP TABLE rolled AS SELECT pg_temp.record('withhold','{"reason":"rolling"}') AS done;
SELECT ok((SELECT done FROM rolled) AND (SELECT stop_note->>'reason' FROM google_managed_events WHERE calendar_id=pg_temp.cal() AND remote_id='g-stop-master')='rolling',
 'a series cancelled ahead of the window stays retiring as rolling');
SELECT throws_ok($$SELECT pg_temp.record('withhold','{"reason":"anything"}')$$,'P0001','invalid stop reason','reasons are an allowlist');
SELECT throws_ok($$SELECT pg_temp.record('withhold',jsonb_build_object('reason','listing_incomplete','enqueue',(SELECT jsonb_agg(n::text) FROM generate_series(1,251) n)))$$,
 'P0001','invalid stop enqueue','the queue cannot be flooded through a stop record');

SELECT ok(NOT pg_temp.record('stopped','{"etag":"g1","doc":{"title":"x"}}'),'a stop result without a rule is refused');
SELECT ok(NOT pg_temp.record('stopped',jsonb_build_object('etag','g2','doc',pg_temp.master_doc('["RRULE:FREQ=WEEKLY;UNTIL=20991231"]'))),'a stop at a master version irori did not retire is refused');
SELECT ok(pg_temp.record('stopped',jsonb_build_object('etag','g1','doc',pg_temp.master_doc('["RRULE:FREQ=WEEKLY;COUNT=4"]'))),'a series that no longer generates is recorded as stopped');
SELECT is((SELECT jsonb_build_array(retired_master,stopped_etag,etag,stop_plan IS NULL,stop_note IS NULL) FROM google_managed_events WHERE calendar_id=pg_temp.cal() AND remote_id='g-stop-master'),
 '[false,"g1","g1",true,true]'::jsonb,'the series is stopped at the unchanged master version');
SELECT is(google_managed_series_context(pg_temp.cal(),pg_temp.lease(),'g-stop-master')->>'stoppedEtag','g1','the same version is never re-retired');
SELECT ok(NOT pg_temp.record('plan','{"etag":"g1","lines":null,"cut":"2099-12-31","allDay":true,"knownCancelled":[]}'),'a stopped series accepts no new plan');
SELECT throws_ok($$SELECT google_managed_stop_plan(pg_temp.cal(),now()+interval '11 minutes','g-stop-master')$$,'P0002',NULL,'a stale lease cannot read the plan');

-- 20261204100001: recording a trim of the master (the worker's path behind
-- MASTER_TRIM_VERIFIED, closed). A second series, retired the same way.
CREATE FUNCTION pg_temp.trec(step text,payload jsonb) RETURNS boolean LANGUAGE sql AS $$
 SELECT google_managed_stop_record(pg_temp.cal(),pg_temp.lease(),'g-trim-master',step,payload)
$$;
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-trim-master','present',pg_temp.master_doc('["RRULE:FREQ=WEEKLY"]'),'t1',null,
 '41000000-0000-4000-8000-000000000010',true)->>'action','none','a second Google series');
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-trim-1','present',pg_temp.day_doc('週1の習い事'),'ti1',null,
 '41000000-0000-4000-8000-000000000010',false,(current_date+1)::text)->>'action','none','with one occurrence');
CREATE TEMP TABLE reviewed2 AS SELECT e.id,e.updated_at,e.series_id,public.calendar_series_revision(e.series_id) AS revision
 FROM calendar_events e WHERE e.series_id='41000000-0000-4000-8000-000000000010';
SELECT is((SELECT count(*) FROM delete_managed_calendar_series((SELECT series_id FROM reviewed2),(SELECT id FROM reviewed2),(SELECT updated_at FROM reviewed2),(SELECT revision FROM reviewed2))),1::bigint,'the family deletes the second series');
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-trim-master','present',pg_temp.master_doc('["RRULE:FREQ=WEEKLY"]'),'t1',null,
 '41000000-0000-4000-8000-000000000010',true)->>'action','none','its master is retired');
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-trim-1','present',pg_temp.day_doc('週1の習い事'),'ti1',null,
 '41000000-0000-4000-8000-000000000010',false,(current_date+1)::text)->>'action','delete','its occurrence is cancelled through its own ETag');
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-trim-1','cancelled',NULL,'ti2',null,
 '41000000-0000-4000-8000-000000000010',false,(current_date+1)::text)->>'action','none','and the cancellation is acknowledged');

SELECT ok(NOT pg_temp.trec('plan','{"etag":"t1","lines":["RRULE:FREQ=WEEKLY;UNTIL=20991230"],"cut":"2099-12-31","allDay":true,"knownCancelled":[]}'),
 'a trim plan must name the master version it writes against');
SELECT ok(NOT pg_temp.trec('plan','{"etag":"t1","masterEtag":"t5","lines":["X-RULE:FREQ=WEEKLY"],"cut":"2099-12-31","allDay":true,"knownCancelled":[]}'),
 'a trim plan carries recurrence lines only');
SELECT ok(NOT pg_temp.trec('plan',jsonb_build_object('etag','t1','masterEtag','t5','lines',jsonb_build_array(E'RRULE:FREQ=WEEKLY\nX-INJECTED:1'),
 'cut','2099-12-31','allDay',true,'knownCancelled','[]'::jsonb)),'a trim plan line cannot carry a line break');
SELECT ok(NOT pg_temp.trec('plan','{"etag":"other","masterEtag":"t5","lines":["RRULE:FREQ=WEEKLY;UNTIL=20991230"],"cut":"2099-12-31","allDay":true,"knownCancelled":[]}'),
 'a trim plan still needs the version recorded at retirement');
SELECT ok(pg_temp.trec('plan','{"etag":"t1","masterEtag":"t5","lines":["RRULE:FREQ=WEEKLY;UNTIL=20991230"],"before":{"title":"週1の習い事"},"cut":"2099-12-31","allDay":true,"knownCancelled":[]}'),
 'a trim plan naming its version is durable before the write');
SELECT is(google_managed_series_context(pg_temp.cal(),pg_temp.lease(),'g-trim-master')->'stopPlan'->'lines','["RRULE:FREQ=WEEKLY;UNTIL=20991230"]'::jsonb,
 'the planned lines are visible to the worker, which leaves its own trim to the stop');
SELECT ok(pg_temp.trec('withhold','{"reason":"trim_unprotected"}'),'trim_unprotected is an allowed reason');
SELECT ok((SELECT stop_plan->'lines' FROM google_managed_events WHERE calendar_id=pg_temp.cal() AND remote_id='g-trim-master')='["RRULE:FREQ=WEEKLY;UNTIL=20991230"]'::jsonb,
 'withholding without abandoning keeps the planned lines');
SELECT ok(NOT pg_temp.trec('stopped',jsonb_build_object('etag','t6','doc',pg_temp.master_doc('["RRULE:FREQ=WEEKLY;UNTIL=20991231"]'))),
 'a new master version is refused unless its rule is exactly the planned one');
SELECT ok(NOT pg_temp.trec('stopped',jsonb_build_object('etag','t6','doc',pg_temp.master_doc('["RRULE:FREQ=WEEKLY;UNTIL=20991230"]')||jsonb_build_object('title','別の題'))),
 'a new master version is refused when more than the rule changed');
SELECT ok(pg_temp.trec('stopped',jsonb_build_object('etag','t6','doc',pg_temp.master_doc('["RRULE:FREQ=WEEKLY;UNTIL=20991230"]'))),
 'the trimmed master is recorded as stopped at its new version');
SELECT is((SELECT jsonb_build_array(retired_master,stopped_etag,etag,stop_plan IS NULL) FROM google_managed_events WHERE calendar_id=pg_temp.cal() AND remote_id='g-trim-master'),
 '[false,"t6","t6",true]'::jsonb,'the stop keeps the trimmed version, so the worker leaves that master alone');

-- Two dedicated calendars: A (pg_temp.cal) and the spouse B. A series created in
-- A's Google calendar fans out to B. After the family deletes it, B's worker
-- cancels B's occurrence through its own ETag; B edits that occurrence in Google
-- first, so the DELETE fails with 412 and the re-read must become the spouse's
-- decision, never a deletion. Once B keeps it, B's stop plan carries it as kept at
-- exactly that version, so the stop cancels around it.
CREATE FUNCTION pg_temp.bcal() RETURNS text LANGUAGE sql AS $$ SELECT '21000000-0000-4000-8000-000000000002'::text $$;
CREATE FUNCTION pg_temp.bx(remote text,state text,doc jsonb,etag text,master boolean,anchor text DEFAULT NULL) RETURNS text LANGUAGE sql AS $$
 SELECT google_managed_exchange(pg_temp.bcal(),pg_temp.lease(),remote,state,doc,etag,null,'41000000-0000-4000-8000-000000000012',master,anchor)->>'action'
$$;
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-two-master','present',pg_temp.master_doc('["RRULE:FREQ=WEEKLY"]'),'m1',null,
 '41000000-0000-4000-8000-000000000012',true)->>'action','none','two calendars: a series created in A''s Google calendar');
SELECT is(google_managed_exchange(pg_temp.cal(),pg_temp.lease(),'g-two-1','present',pg_temp.day_doc('週1の習い事'),'a1',null,
 '41000000-0000-4000-8000-000000000012',false,(current_date+1)::text)->>'action','none','two calendars: its occurrence becomes a family event');
CREATE TEMP TABLE two AS SELECT 's'||replace(root_id::text,'-','') AS b_master FROM google_family_series WHERE series_id='41000000-0000-4000-8000-000000000012';
SELECT ok(EXISTS(SELECT 1 FROM google_managed_events WHERE calendar_id=pg_temp.bcal() AND remote_id=(SELECT b_master FROM two) AND is_master),
 'two calendars: the series fans out to the spouse''s calendar');
SELECT is(pg_temp.bx((SELECT b_master FROM two),'missing',NULL,NULL,true),'insert','two calendars: B''s worker creates B''s copy of the master');
SELECT is(pg_temp.bx((SELECT b_master FROM two),'present',pg_temp.master_doc('["RRULE:FREQ=WEEKLY"]'),'bm1',true),'none','two calendars: B''s master is acknowledged');
SELECT is(pg_temp.bx('b-two-1','present',pg_temp.day_doc('週1の習い事'),'b1',false,(current_date+1)::text),'none','two calendars: B''s occurrence binds to the same family event');
SELECT is((SELECT event_id FROM google_managed_events WHERE calendar_id=pg_temp.bcal() AND remote_id='b-two-1'),
 (SELECT event_id FROM google_managed_events WHERE calendar_id=pg_temp.cal() AND remote_id='g-two-1'),'two calendars: both Google occurrences point at one family event');
CREATE TEMP TABLE reviewed3 AS SELECT e.id,e.updated_at,e.series_id,public.calendar_series_revision(e.series_id) AS revision
 FROM calendar_events e WHERE e.series_id='41000000-0000-4000-8000-000000000012';
SELECT is((SELECT count(*) FROM delete_managed_calendar_series((SELECT series_id FROM reviewed3),(SELECT id FROM reviewed3),(SELECT updated_at FROM reviewed3),(SELECT revision FROM reviewed3))),
 1::bigint,'two calendars: the family deletes the series after reviewing it');
SELECT is(pg_temp.bx((SELECT b_master FROM two),'present',pg_temp.master_doc('["RRULE:FREQ=WEEKLY"]'),'bm1',true),'none','two calendars: B''s master is retired, never deleted');
SELECT ok((SELECT retired_master FROM google_managed_events WHERE calendar_id=pg_temp.bcal() AND remote_id=(SELECT b_master FROM two)),'two calendars: B''s master is retiring');
SELECT is(pg_temp.bx('b-two-1','present',pg_temp.day_doc('週1の習い事'),'b1',false,(current_date+1)::text),'delete','two calendars: B''s unchanged occurrence is cancelled through its own ETag');
-- The spouse edits it in Google before that DELETE lands: Google answers 412, the worker reads again.
SELECT is(pg_temp.bx('b-two-1','present',pg_temp.day_doc('配偶者が変えた回'),'b2',false,(current_date+1)::text),'conflict',
 'two calendars: after the 412 the spouse''s newer version is a conflict, not a deletion');
SELECT is((SELECT count(*) FROM calendar_events WHERE household_id='11000000-0000-4000-8000-000000000001' AND title='配偶者が変えた回'),0::bigint,
 'two calendars: the conflict changes nothing in irori until the owner decides');
SELECT is((google_managed_stop_plan(pg_temp.bcal(),pg_temp.lease(),(SELECT b_master FROM two)))->>'reason','children_unsettled',
 'two calendars: B''s stop waits while the spouse''s occurrence is undecided');
SELECT ok(google_managed_choose('21000000-0000-4000-8000-000000000002','21000000-0000-4000-8000-000000000002','11000000-0000-4000-8000-000000000001',
 (SELECT conflict_id FROM google_managed_events WHERE calendar_id=pg_temp.bcal() AND remote_id='b-two-1'),'google'),'two calendars: the spouse keeps the edited occurrence');
SELECT is(pg_temp.bx('b-two-1','present',pg_temp.day_doc('配偶者が変えた回'),'b2',false,(current_date+1)::text),'none','two calendars: the kept version is applied');
SELECT is((SELECT jsonb_build_array(e.title,e.series_id IS NULL) FROM calendar_events e JOIN google_managed_events m ON m.event_id=e.id
 WHERE m.calendar_id=pg_temp.bcal() AND m.remote_id='b-two-1'),'["配偶者が変えた回",true]'::jsonb,'two calendars: the kept occurrence is a family event outside the deleted series');
CREATE TEMP TABLE bplan AS SELECT google_managed_stop_plan(pg_temp.bcal(),pg_temp.lease(),(SELECT b_master FROM two)) AS p;
SELECT is((SELECT p->>'ready' FROM bplan),'true','two calendars: B''s stop is ready once the spouse decided');
SELECT is((SELECT p->'children' FROM bplan),('[{"remote":"b-two-1","bound":true,"anchor":"'||(current_date+1)||'","cancelled":false,"kept":true,"etag":"b2"}]')::jsonb,
 'two calendars: B''s plan carries the spouse''s occurrence as kept at exactly the version decided');
SELECT * FROM finish();
ROLLBACK;
