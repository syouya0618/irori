# #279 の本番受入：最小の手順

Draft #279（Google 専用カレンダーの双方向同期）を本番へ入れる時の、最小の手順と止まる条件。

- **前提**：本番の DB は #278（`6fbfaca3`、2026-11-26 merge）の migration まで。main は `87b470d7`（#280・#281 がデモと README を足した。DB は変えておらぬ）。
- **担う人**：手順はすべて本人が行う。agent は本番の DB・Vercel・Google に書き込まぬ。
- **確かめた範囲**：2026-12-05 時点で確かめたのは、下の「事実」に書いたものだけ。

## 本人の一回の作業（この順に。どれかが止まれば、その先へ進まぬ）

agent は本番の DB・配備・Google、OAuth の同意、資格情報に触れぬ。下は全て本人が行う。

1. **実 Google の論点 3（試験専用のアカウントだけ。約 10 分）**：下の「論点 3 の手順」。★1 が 412、★2 が 204 でなければ止める。
2. **旧共有の停止と再開（推奨。隔離した手元の環境）**：下の 1-5。行わぬ時は、そのことを記録して進む。DB の側は CI の job、画面の側は単体試験で確かめてある。実際の Google と画面では、まだ確かめておらぬ。
3. **本番を読むだけの確認**：下の 0（0-5 の件数を含む）。
4. **バックアップ**：[運用の手順](../operations.md) §3。
5. **DB**：下の 2 の 1〜2（`--dry-run` で 4 本だけ → `db push` → `google_managed_sync_ready()` が true）。ここで止めても、#278 のコードのまま動く。
6. **merge**：下の 2 の 3〜4。merge の後も、双方向は誰かが「共有を開始」を押すまで Google に書かぬ。
7. **家族の再開**：1 が通った後に、#278 で共有しておった人が「共有を開始」を一回押す（下の「既存の利用者への案内」）。下の 3 の止める条件を見る。

### 論点 3 の手順（試験専用のアカウントだけ）

- 道具：Google OAuth 2.0 Playground（https://developers.google.com/oauthplayground）。試験用アカウントだけにログインした、別の browser profile か private window で開く。同意は、そのアカウントで一回だけ（scope `https://www.googleapis.com/auth/calendar`）。irori のアプリと OAuth client は使わぬ。
- Playground で header を足せぬ時は、Playground の access token を自分の端末の curl に渡して同じ要求を送る（token はどこにも貼らぬ）。
- ETag は、返った値を**二重引用符ごと**そのまま If-Match に貼る。引用符を外すと、条件が効いておるかに関わらず 412 になる。
- 返すのは ★ の status と真偽だけ。ID・ETag・token・画面写真は返さぬ。

1. `POST https://www.googleapis.com/calendar/v3/calendars`、body `{"summary":"[irori検証] 412"}` → `id` を CAL とする。
2. `POST https://www.googleapis.com/calendar/v3/calendars/CAL/events?sendUpdates=none`、body `{"summary":"[irori検証] 週次","start":{"dateTime":"2027-01-04T10:00:00+09:00","timeZone":"Asia/Tokyo"},"end":{"dateTime":"2027-01-04T11:00:00+09:00","timeZone":"Asia/Tokyo"},"recurrence":["RRULE:FREQ=WEEKLY"]}` → `id` を M とする。
3. `GET https://www.googleapis.com/calendar/v3/calendars/CAL/events/M/instances?maxResults=3` → 2 件目の `id` を I・`etag` を E1、3 件目の `id` を J・`etag` を F1 とする。
4. 配偶者の編集の代わり：`PATCH .../calendars/CAL/events/I?sendUpdates=none`、body `{"description":"配偶者の編集"}`（If-Match なし）→ `etag` を E2 とする。
5. ★1：`DELETE .../calendars/CAL/events/I?sendUpdates=none`、header `If-Match: E1` → **412 か**。
6. `GET .../calendars/CAL/events/J` → `etag` を F2 とする。
7. ★2（対照）：`DELETE .../calendars/CAL/events/J?sendUpdates=none`、header `If-Match: F2` → **204 か**。
8. ★3：**E2 は E1 と違ったか**。論点 13：**F2 は F1 と違ったか**。
9. 後片付け：`DELETE https://www.googleapis.com/calendar/v3/calendars/CAL`、Playground の「Revoke token」。

読み方：★1 が 412・★2 が 204 なら論点 3 は成り立つ。★1 が 412 以外なら merge せぬ（`rolling` の取り消しの安全が崩れる）。★2 が 204 でなければ道具か手順の誤りゆえ、結果を使わぬ。論点 13 の結果は `google-series-stop.md` の表に書く。

## 事実と未確認（2026-12-03、12-05 に追記）

| 項目 | 状態 | 根拠 |
|---|---|---|
| #278 の merge | 確認済み：`6fbfaca3`、2026-11-26 12:11 UTC | `gh pr view 278` |
| main の CI（`6fbfaca3`） | 確認済み：ci・CodeQL・E2E は 2026-11-26 に成功 | `gh run list --branch main` |
| main の CI（`87b470d7`、2026-12-05） | 確認済み：CI・CodeQL・E2E が成功。暗号化した再送の段は #280 の fixture で直っておる | runs 47483252160・47483252114・47483252147 |
| 本番の deployment の commit | 未確認 | agent の connector（Vercel・Supabase）は仕事のアカウントに繋がっており、irori の個人 project は見えぬ。`/api/version` はログインが要る |
| 本番 DB の migration の履歴 | 未確認 | 同上 |
| 本番の env の名前 | 未確認 | 同上 |
| 連携の状態（接続数・共有の有無） | 未確認 | 同上。読むとしても件数だけにし、行の中身は出さぬ |
| main との衝突（2026-12-05） | 確認済み：main `87b470d7`（#280・#281）の後、`vercel.json` だけが衝突し、PR の CI が起動せぬ。取り込みは本人の端末で行う（agent の git guard は merge を拒む）。#280・#281 は migration を足しておらぬ | `gh pr view 279`（`mergeable: CONFLICTING`）、`git diff --name-only 6fbfaca3 87b470d7` |
| 旧アプリ＋新 DB（2026-12-05） | job `google-279-forward-compat` を足した。結果は main を取り込んだ後の CI で確かめる | 下の 1-3 |

## 0. 本番の今を読むだけの確認（本人）

値や識別子は貼らず、合否だけを控える。

1. **Vercel の本番 deployment**：Dashboard → irori → Production の deployment の commit が `87b470d`（今の main）であること。
2. **Vercel の env**：Settings → Environment Variables → Production に、次の 3 つの**名前**があること。値は開かぬ。
   - `GOOGLE_CLIENT_ID`
   - `GOOGLE_CLIENT_SECRET`
   - `CRON_SECRET`
3. **Supabase の migration**：Dashboard → Database → Migrations の最新が、次の 2 本であること。
   - `20261126100001_google_calendar_exports`
   - `20261126100002_google_import_sharing`
4. **アプリ**：ログインして、設定の Google の欄が開くこと。押すのは「開く」だけで、共有の開始や同期は押さぬ。
5. **専用カレンダーを作っておる最中の共有が無いこと**：SQL Editor で `select count(*) from google_calendar_exports where provisioning and calendar_id is null;` が 0 であること。件数だけを見る。
   - 0 でなければ、その人に #278 の画面で「専用カレンダーを再確認」を押してもらい、0 になってから進む。
   - 理由：移行の瞬間に作っておる最中の専用カレンダーは、移行で legacy として結ばれぬ。後で #278 が写しを書いた後に双方向を始めると、繰り返しが二重になりうる（`20261205100001` も `provision` の `legacy` も、この形には届かぬ。既知の限界）。

ずれておれば、ここで止める。そこから先は #279 の話ではなく、#278 の不整合じゃ。

## 1. merge の前に揃えるもの

1. **CI**：最新の main を取り込んだ #279 の head で、ci・CodeQL・E2E がすべて成功しておること。E2E には次が含まれる。
   - pgTAP：`google_managed_series_stop.sql`（二つの専用カレンダーの場合を含む）、`google_managed_sync.sql`、`google_legacy_window_series.sql`
   - job `google-279-forward-compat`（旧アプリ＋新 DB、下の 3）
   - Playwright
2. **実際の Google**（`docs/runbooks/google-series-stop.md` の論点）
   - 使うもの：検証専用の Google アカウントと、[irori検証] のカレンダー。招待も通知もせぬ。
   - 使わぬもの：本人や家族の実カレンダー、会社の Google。
   - **最低限、論点 3**（回の ETag の If-Match で 412 が返ること）を確かめる。削除のための書き込みはすべて、この一点に頼っておる。
   - 論点 3 が成り立たねば、merge せぬ。
   - 論点 4・7 も、できれば確かめる。
3. **互換の確認（2026-12-05 に CI の job にした）**
   - 何が起きうるか：下の 2 で DB を先に入れると、#279 のコードが出るまでの間、#278 のコードが新しい trigger の下で動く。コードを戻した後も同じ組み合わせになる（DB は戻さぬ）。
     - `lock_calendar_series`：`calendar_events` の series の id を書き換えると例外になる。#278 のコードは series の id を書かぬ。
     - `queue_google_event`・`native_series_inserted`：`calendar_events` への書き込みで発火する。
     - `google_worker_protocol`：`bidirectional` が true の時だけ効く。
   - 確かめ方：E2E の workflow の job `google-279-forward-compat`（`scripts/test-google-279-forward-compat.sh`）。
     1. 使い捨ての local DB を、#279 の migration 4 本を退けた #278 の schema で起こす。架空の #278 時代の状態を入れる。
     2. migration を `db push` と同じく、1 本ずつ 1 transaction で、版の順に適用する。移行の結果を確かめる。
     3. #278 のアプリ（authenticated）、一方向の書き出し・取り込み（service_role）の DB 操作を、同じロールで再生する。コードを戻した状態と、共有の再開も再生する。
   - 見つけて直したもの（`20261205100001`、`provision` の `legacy`）：
     - その間に #278 のアプリが作った繰り返しに、#278 の専用カレンダーで series の親予定が積まれておった。双方向を始めると、親予定の回と #278 の単発の写しが二重になる。job の対照の段は、直す前の migration でこれを再現する。
     - その間に #278 で共有を始めた人の専用カレンダーは、移行の時に無かったゆえ legacy として結ばれず、同じ二重が起きえた。
     - 残る限界：移行の瞬間に専用カレンダーを作っておる最中だった共有は、作った記録（`attempted`）が移行で立つゆえ legacy として結ばれぬ。0 の 5 で、その件数が 0 であることを先に確かめる。
4. **PR の本文**：#279 の本文を、今の内容（`rolling`、NO_GO の理由、この手順）に合わせて本人が直す。agent は `gh pr edit` を許されておらぬ。
5. **旧共有からの一回の再開（試験用の環境だけ）**：本番の家族の共有設定は変えぬ。本番ではない Supabase と、試験用の Google アカウントで行う。
   - 用意（どれも本番のものを使わぬ）
     - 手元の隔離した DB：README の「手元での最短手順」（`supabase start`、`.env.local`、`pnpm dev` で http://127.0.0.1:3000）。
     - 試験用の OAuth client：試験用の Google Cloud project で作る。状態は「テスト」のままでよい（この確認は 7 日の中で終わる）。試験用アカウントだけをテストユーザーに入れ、redirect の URI は `http://127.0.0.1:3000/api/google/oauth/callback`。その id と secret は手元の `.env.local` にだけ入れる。
     - 手元の DB を本番の写しにせぬ。架空の世帯・架空の予定だけを使う。
   1. main（`87b470d7`）のコードと DB で、試験用アカウントを連携し「共有を開始」を押す（#278 の一方向の共有）。手元の DB は、main を取り出した clone で `supabase start` すると #278 の schema になる。題を「[irori検証]」で始めた単発 1 件と、繰り返し 1 本（2 回以上）を作る。専用カレンダーに単発の写しが出ることと、各写しの予定の URL を控える。
   2. #279 の migration 4 本を入れる：#279 の branch を取り出した別の clone（または worktree）で、手元の DB に `supabase migration up`。同じ project_id ゆえ同じ DB に、版の順に当たる。`db reset` は使わぬ（#278 の時の状態が消える）。アプリは main の clone の `pnpm dev` のまま、[irori検証] の繰り返しをもう 1 本作る（DB を先に入れた間の再現）。
   3. #279 のコードにする（main の clone の `pnpm dev` を止め、#279 の clone で `pnpm dev`。`.env.local` は同じものを使う）。設定の Google の欄が「同期停止中」で、「共有を開始」が出ること。Google の写しが消えておらぬこと。
   4. 「共有を開始」を 1 回だけ押し、同期を待つ。
      - 新しい専用カレンダーが作られぬこと（同じ「irori 家族の予定」のまま）。
      - 控えた写しの URL が変わらぬこと（同じ ID で照合）。
      - 予定が二重にならぬこと（2 で作った繰り返しを含む）。
      - 写しと irori の中身が同じなら、競合が出ぬこと。
   5. 止める条件：二重・URL の変化・新しいカレンダー・写しの消失のどれか。#279 の merge を止め、結果を記録する。
   - 根拠：この流れの DB の側は job `google-279-forward-compat` の resume の段、コードの側は `export-sync-adopt.test.ts` の「resumes a #278 share」で確かめる。実際の Google と画面ではまだ確かめておらぬ。

## 2. 入れる順番：DB が先、コードが後

- **コードを先に出してはならぬ理由**（DB を入れずに「既定 OFF」で先に merge する案も、2026-12-05 にコードで確かめて退けた）
  - 予定の「すべての回を削除」が、全ての利用者で使えなくなる。#279 の画面は `calendar_series_revision` で読んだ版を `delete_managed_calendar_series` に渡す。どちらも #278 の DB に無いゆえ、版が読めず「読み直してください」で止まる（`src/app/(main)/calendar/actions.ts` の `readCalendarSeriesRevision`・`deleteCalendarEventSeries`）。
  - #278 の一方向の共有は更新されなくなる。#279 の書き出しは `bidirectional` と `worker_nonce` の列を読み、無ければ失敗する。取り込みはそれを握って続く（`src/lib/google/sync.ts` の `syncExistingGoogleExport` の catch）。
  - 設定の Google の欄は 503 で閉じる（`google_managed_sync_ready()` が無い。fail closed）。
  - 安全にするには、版の RPC が無い時に #278 の無条件の一括削除へ戻す道が要る。それは家族の編集を守る門の代わりに全削除の道を置くことになり、誤って戻った時に家族の編集を消しうるゆえ、足さぬ。
  - ゆえに段階は「DB だけを先に入れる」で作る。その状態は #278 のコードのまま動くことを、CI の job `google-279-forward-compat` が確かめる（下の 1-3）。merge の後も、双方向は各人が「共有を開始」を押すまで動かぬ。
- **main への merge で本番へ自動で出る**（Vercel の Git 連携）。
  - ゆえに、DB に入れるのは merge の前じゃ。
  - #279 の branch は `vercel.json` で preview も止めてある。

1. **DB へ入れる（本人）**：#279 の branch を取り出した clone で、repository の根から行う。

   ```bash
   supabase migration list --linked   # 本番に無い版が、次の 4 本「だけ」であること
   supabase db push --dry-run         # 流れる版も同じ 4 本「だけ」。seed や roles が混じれば止める
   supabase db push                   # 適用し、履歴も CLI が書く。SQL Editor に貼らぬ
   ```

   - 対象の 4 本（この順に、1 本ずつ 1 transaction で入る）：
     1. `20261126110001_google_managed_event_sync`
     2. `20261202100001_google_managed_series_stop`
     3. `20261204100001_google_managed_series_trim`
     4. `20261205100001_google_legacy_window_series`
   - 4 本は同じ `db push` で入れる。4 本目だけを後に回さぬ（その間に #278 のアプリが作った繰り返しは、4 本目の backfill が直すが、間を作る理由が無い）。
   - error が出たら、送り直さぬ。履歴を見て、どこまで入ったかを確かめる。
2. **DB を読むだけで確かめる**：SQL Editor で `select public.google_managed_sync_ready();` が `true` であること。
3. **merge（本人）**：#279 を Ready にして merge する。Vercel の本番 deploy の完了を待つ。
4. **版を確かめる**：ログインした端末で `/api/version` の `buildId` が、merge commit の短い SHA であること。

## 3. 受け入れの確認（本人）

- **#278 で共有しておった人**：merge の後、設定の欄は「同期停止中」になり、「共有を開始」を押すまで Google の写しは更新されぬ。写しは消えず、押すと同じ ID のまま照合される（#278 の写しが無ければ、その予定は競合として本人の判断になる）。
- **共有を始める**：家族の一人が、設定から双方向の共有を始める。
  - 専用カレンダーは irori が作る。本人の個人の予定とは別のカレンダーじゃ。
  - 最初は試験用の予定だけで行う。題を「[irori検証]」で始め、通知の無い予定にする。
- **確かめること**
  - irori で作った予定が、専用カレンダーに出ること。
  - Google 側で題を変えると、irori に反映されること。
  - 両方で変えると、競合が設定の欄に出ること。
- **繰り返しの削除**：終わりの無い試験用の series を作り、Google 側で 1 回だけ変えてから、irori で series を削除する。
  - 変えた 1 回が残り、競合として出ること。
  - それ以外の約 2 か月先までの回が取り消されること。
  - 設定の欄に「約 2 か月先まで取り消し続けている」という文面が出ること。
- **止める条件**
  - 家族の編集が消えた時。
  - 同じ予定が二重にできた時。
  - 共有していない予定が出た時。

  どれか一つでも起きたら、すぐ共有を止め（設定から解除）、下の戻し方へ進む。

## 既存の利用者への案内（#278 で共有しておった人だけ）

リリースの説明に、該当する人へ向けて次を残す。

> Google カレンダーへの共有が、Google 側での変更も irori に取り込む「双方向」に変わりました。
> これまで共有していた方は、設定の Google の欄が「同期停止中」になっています。「共有を開始」を一度だけ押してください。今の専用カレンダー「irori 家族の予定」のまま、同じ予定として共有が再開します。
> 押すまでは、専用カレンダーの予定は更新されませんが、消えもしません。
> 再開の後は、専用カレンダーで予定を変えると irori の予定も変わります。家族が両方で同じ予定を変えた時は、設定の欄でどちらを残すかを選べます。

## 戻し方

- **コード**：merge commit を revert して main へ入れる（本人）。Vercel が前の版を出し直す。
  - DB は戻さぬ。#279 の migration は、表・列・関数・trigger を足すだけじゃ（`20261205100001` は trigger の関数を置き換え、送っておらぬ親予定の行を消すだけ）。
  - #278 のコードと新しい DB の組み合わせは、1-3 の job で再生して確かめる。戻した後に分かっておる振る舞い：
    - 双方向を始めた人の専用カレンダーは、#278 の書き出しが lease を取れず（55P03）、書かれも止められもせぬ（fail closed）。設定の欄では失敗として出る。止めるには #279 を出し直す。
    - #278 で共有しておるだけの人は、従来どおり一方向で書き出される。その間に作った繰り返しは、その人のカレンダーでは単発のまま照合される（`20261205100001`）。
    - #278 のアプリの予定の作成・編集・削除は通る。消した予定を、応答を失った古い作成の再送で作り直すことだけは拒まれ（23514）、#278 の保存の失敗として出る（蘇らせぬため）。
- **Google**：専用カレンダーは消さぬ。家族の編集が残っておるかもしれぬ。共有の解除だけを行い、中身は本人が見て決める。
