# #279 の本番受入：最小の手順

Draft #279（Google 専用カレンダーの双方向同期）を本番へ入れる時の、最小の手順と止まる条件。

- **前提**：本番は #278（`6fbfaca3`、2026-11-26 merge）じゃ。
- **担う人**：手順はすべて本人が行う。agent は本番の DB・Vercel・Google に書き込まぬ。
- **確かめた範囲**：2026-12-03 時点で確かめたのは、下の「事実」に書いたものだけ。

## 事実と未確認（2026-12-03）

| 項目 | 状態 | 根拠 |
|---|---|---|
| #278 の merge | 確認済み：`6fbfaca3`、2026-11-26 12:11 UTC。今の GitHub main と同じ | `gh pr view 278` |
| main の CI（`6fbfaca3`） | 確認済み：ci・CodeQL・E2E は 2026-11-26 に成功 | `gh run list --branch main` |
| main の E2E を今走らせた時 | 推論：暗号化した再送の段で落ちるはず。#279 の 12-02 の run では、同じ script が消えた commit `83bc2673` を取り出せず落ちた。main では、まだ走らせておらぬ | run 46798894536 |
| 本番の deployment の commit | 未確認 | agent の connector（Vercel・Supabase）は仕事のアカウントに繋がっており、irori の個人 project は見えぬ。`/api/version` はログインが要る |
| 本番 DB の migration の履歴 | 未確認 | 同上 |
| 本番の env の名前 | 未確認 | 同上 |
| 連携の状態（接続数・共有の有無） | 未確認 | 同上。読むとしても件数だけにし、行の中身は出さぬ |

## 0. 本番の今を読むだけの確認（本人）

値や識別子は貼らず、合否だけを控える。

1. **Vercel の本番 deployment**：Dashboard → irori → Production の deployment の commit が `6fbfaca` であること。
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

1. **CI**：#279 の最新の head で、ci・CodeQL・E2E がすべて成功しておること。E2E には pgTAP（`google_managed_series_stop.sql` 35 件・`google_managed_sync.sql`）と Playwright が含まれる。
2. **実際の Google**（`docs/runbooks/google-series-stop.md` の論点）
   - 使うもの：検証専用の Google アカウントと、[irori検証] のカレンダー。招待も通知もせぬ。
   - 使わぬもの：本人や家族の実カレンダー、会社の Google。
   - **最低限、論点 3**（回の ETag の If-Match で 412 が返ること）を確かめる。削除のための書き込みはすべて、この一点に頼っておる。
   - 論点 3 が成り立たねば、merge せぬ。
   - 論点 4・7 も、できれば確かめる。
3. **互換の確認（推奨・未実施）**
   - 何が起きうるか：下の 2 で DB を先に入れると、#279 のコードが出るまでの間、#278 のコードが新しい trigger の下で動く。
     - `lock_calendar_series`：`calendar_events` の series の id を書き換えると例外になる。
     - `queue_google_event`・`native_series_inserted`：`calendar_events` への書き込みで発火する。
     - `google_worker_protocol`：`bidirectional` が true の時だけ効く。
   - 何が未確認か：#279 の CI が試しておるのは、#279 のコードと新しい DB の組み合わせだけじゃ。この「間」の組み合わせは試しておらぬ。
   - 確かめ方：main から branch を切り、#279 の migration 2 本だけを足して CI の E2E を通す。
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
   supabase migration list --linked   # 本番に無い版が、次の 2 本「だけ」であること
   supabase db push --dry-run         # 流れる版も同じ 2 本「だけ」。seed や roles が混じれば止める
   supabase db push                   # 適用し、履歴も CLI が書く。SQL Editor に貼らぬ
   ```

   - 対象の 2 本：`20261126110001_google_managed_event_sync`、`20261202100001_google_managed_series_stop`
   - error が出たら、送り直さぬ。履歴を見て、どこまで入ったかを確かめる。
2. **DB を読むだけで確かめる**：SQL Editor で `select public.google_managed_sync_ready();` が `true` であること。
3. **merge（本人）**：#279 を Ready にして merge する。Vercel の本番 deploy の完了を待つ。
4. **版を確かめる**：ログインした端末で `/api/version` の `buildId` が、merge commit の短い SHA であること。

## 3. 受け入れの確認（本人）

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
  - DB は戻さぬ。#279 の migration は、表・列・関数・trigger を足すだけじゃ。
  - ただし、#278 のコードと新しい DB の組み合わせは未検証じゃ（1-3）。
- **Google**：専用カレンダーは消さぬ。家族の編集が残っておるかもしれぬ。共有の解除だけを行い、中身は本人が見て決める。
