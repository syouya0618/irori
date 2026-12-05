# #279 の本番受入：最小の手順

Draft #279（Google 専用カレンダーの双方向同期）を本番へ入れる時の、最小の手順と止まる条件。

- **前提**：本番の DB は #278（`6fbfaca3`、2026-11-26 merge）の migration まで。main は `87b470d7`（#280・#281 がデモと README を足した。DB は変えておらぬ）。
- **担う人**：手順はすべて本人が行う。agent は本番の DB・Vercel・Google に書き込まぬ。
- **確かめた範囲**：2026-12-05 時点で確かめたのは、下の「事実」に書いたものだけ。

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
4. **PR の本文**：#279 の本文を、今の内容（`rolling`、NO_GO の理由、この手順）に合わせて本人が直す。agent は `gh pr edit` を許されておらぬ。

## 2. 入れる順番：DB が先、コードが後

- **コードを先に出してはならぬ理由**
  - #279 のコードは `google_calendar_exports.bidirectional` と `worker_nonce` を読む。さらに `google_calendar_provisioning` を使う。
  - DB より先に出ると、設定の Google の欄が error で止まる。
  - 双方向の機能そのものは `google_managed_sync_ready()` で閉じたまま（fail closed）。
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

## 戻し方

- **コード**：merge commit を revert して main へ入れる（本人）。Vercel が前の版を出し直す。
  - DB は戻さぬ。#279 の migration は、表・列・関数・trigger を足すだけじゃ（`20261205100001` は trigger の関数を置き換え、送っておらぬ親予定の行を消すだけ）。
  - #278 のコードと新しい DB の組み合わせは、1-3 の job で再生して確かめる。戻した後に分かっておる振る舞い：
    - 双方向を始めた人の専用カレンダーは、#278 の書き出しが lease を取れず（55P03）、書かれも止められもせぬ（fail closed）。設定の欄では失敗として出る。止めるには #279 を出し直す。
    - #278 で共有しておるだけの人は、従来どおり一方向で書き出される。その間に作った繰り返しは、その人のカレンダーでは単発のまま照合される（`20261205100001`）。
    - #278 のアプリの予定の作成・編集・削除は通る。消した予定を、応答を失った古い作成の再送で作り直すことだけは拒まれ（23514）、#278 の保存の失敗として出る（蘇らせぬため）。
- **Google**：専用カレンダーは消さぬ。家族の編集が残っておるかもしれぬ。共有の解除だけを行い、中身は本人が見て決める。
