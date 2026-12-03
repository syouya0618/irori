# 操作できるデモの成り立ち（OSS 整備の設計の前置き）

- **基準**：GitHub main `6fbfaca3`。#279（双方向の同期）は未 merge ゆえ、デモには含めぬ。
- **作業の場**：OSS 用の branch `worktree-oss-prep-20261203` の独立した差分じゃ。#279 と速度の作業の差分には触れぬ。

## 求められておること（Orca の依頼 3 通の要約）

- **置き場所**：README の先頭に、操作できるデモを置く。静止画と SVG（外部参照なし・script なし）は、その代替として添える。
- **主役にする流れ**：授乳タイマー、掃除のワンタップ、予定、献立から買い物の連動。どれも本番の main で、今使える流れに限る。
- **データ**：架空のデータだけ。一般の利用者がリセットできること。保存は、ブラウザの中か、完全に隔離した一時の場所。
- **触れぬもの**：認証・OAuth、本番の API と DB、有償の AI、実際の通知、Webhook、実 Google。
- **同時に更新する仕組み**：機能や UI を変える PR は、デモにも同時に反映する（PR テンプレートで必須にする）。CI は、README のリンクと代表の導線を操作し、デモの分岐が壊れたら検知する。

## 今のアプリの形（デモに効くところ）

| 層 | 今の作り | デモで要ること |
|---|---|---|
| 読み（初回） | 各 page.tsx（Server Component）が、server の Supabase client で取得する（`getAuthContext`・`getChildContext` など） | 合成の店から同じ形の props を作る、デモ用の page |
| 読み（その後） | client が browser の Supabase client で、realtime と取り直しを行う。速度の branch で、`browser-client-loader.ts` という一つの継ぎ目に寄せた（#279 とは別の branch） | その継ぎ目を、合成の店を返す偽の client に差し替える |
| 書き | Server Action を component が直接 import する（29 の component が import） | action の module を、合成の店に書く同じ署名の関数へ差し替える |
| 認証と世帯 | proxy（承認のゲート）と layout の `getAuthContext` | デモの route は proxy の外に置き、固定の架空の世帯を使う |
| SW とオフライン | `public/sw.js` が持ち主の印で cache を分ける | デモでは SW を登録せぬ（本物の cache と混ぜぬ） |

## 流れごとの差し替えの表

| 流れ | 主な component | 使う Server Action | 読みの経路 | 再利用できぬ・難しい所 |
|---|---|---|---|---|
| 授乳タイマー | `baby-dashboard`・`baby-quick-actions`・授乳タイマー（#276 で遅延読み込み） | `src/app/(main)/baby/actions.ts`（10 個。`recordFeeding` など） | page.tsx の初回の取得、browser client の resync と realtime | 保存の再送の契約（控え・冪等の id・server の時計の推定 `/api/version`）。デモでは「常に成功」の店に寄せるのが簡単じゃが、結果不明の表示の分岐は見せられぬ |
| 掃除のワンタップ | `chores/cleaning`（タップの記録・掃除の状況） | `chores/cleaning/actions.ts`（2 個。RPC を呼ぶ） | Server Component の取得 | 世帯で同時に完了する時の RPC の競合（`chores_rpc` の並行の試験の対象）は、デモの店では再現せぬ |
| 予定 | `calendar-view`・`use-month-events`・`upcoming-events-card` | `calendar/actions.ts`（7 個） | page.tsx と、browser client の月の取得と realtime | Google の取り込み・共有（#278）はデモの外。予定の作成の控え（`calendar-pending-creates`）は端末の保存を使うゆえ、デモ用の key に分ける |
| 献立から買い物 | `chores/meals`（週の予定・冷蔵庫・メモ・買い物） | `meals/plan/actions.ts`（18 個）・`shopping`（7 個）・`pantry`（4 個） | Server Component の取得 | 任意の AI の提案（`suggestions`）は有償になりうるゆえ、デモでは無効にする。action の数が最も多い |

## 案（比べた上での推奨）

1. **推奨：同じ component を、デモ専用の build で静的に出す。**
   - **作り方**
     - `next.config` の `turbopack.resolveAlias` で、次の 2 つを、デモの build の時だけ差し替える。
       - action の module
       - `@/lib/supabase/client`（`browser-client-loader` の先）
     - 差し替え先は、IndexedDB に保存する合成の店にする。
     - デモの page（`demo/` 配下）は client component にする。合成の店から props を組んで、本物の component を描く。
   - **良い所**
     - 本物の UI と規則を、そのまま再利用できる。
     - 静的な配信で済み、server も DB も要らぬ。
     - 利用者は「リセット」で IndexedDB を消すだけでよい。
   - **悪い所**
     - action が 48 個ある。その偽の実装が要る。
     - Server Component の page の取得は再利用できぬ。デモ用の page を、流れごとに書く。
2. **手元で動くデモ**：`supabase start` の上に合成データを入れ、`next start` で起動する。
   - **良い所**：全てが本物で、すぐ作れる。e2e の fixture を再利用できる。
   - **悪い所**：公開できぬ（DB が要る）。README の先頭の「操作できるデモ」にはならぬ。手元での起動の手順としては、併せて出せる。
3. **採らぬ**：本番に「デモの世帯」を作る案。本番の DB・認証・費用に触れ、依頼の境界を越える。

## CI と PR の仕組み（案 1 の場合）

- **CI**：`e2e-demo/`（Playwright）で、デモの build に対して、4 つの流れの代表の操作を一本ずつ流す。README のリンクも確かめる。
  - 本物の e2e と同じ文言の locator を使う。こうすれば、UI を変えた時に、両方が同時に落ちる。
- **PR テンプレート**：「デモへ反映済み／対象外（理由）」を必須の欄にする。

## 次に決めること（本人）

- 案 1 で進めてよいか。action の偽の実装を作る量が大きい。最初は授乳タイマーと掃除の 2 流れから始め、予定と献立を後に回す順番を推す。
- 公開の場所：GitHub Pages か、Vercel の別 project か。どちらも公開ゆえ、本人の判断が要る。わっちは手元の起動まで行う。
