# 操作できるデモの成り立ち

- **基準**：GitHub main `6fbfaca3`。#279（双方向の同期）は未 merge ゆえ、デモには含めぬ。
- **作業の場**：OSS 用の branch の独立した差分じゃ。#279 と速度の作業の差分には触れぬ。
- **状態**：手元で動く。公開先は GitHub Pages の `/irori`（下の「公開」。本人が Pages を有効にした後、main への push で配る）。

## 何ができるか

| 流れ | 頁 | 本物の component | 状態 |
|---|---|---|---|
| 授乳タイマー | `/baby` | `BabyDashboard`（タイマー・クイック記録・タイムライン・予定のカード） | 左右を測って停めると記録に残る（e2e） |
| 掃除のワンタップ | `/chores/cleaning`・`/chores/cleaning/status` | `CleaningView` | 完了と取り消し（e2e）。項目の追加・延期・休止の偽物も持つが、browser では未確認 |
| 予定 | `/calendar` | `CalendarView` | 作成（e2e）。編集の版の照合は単体の試験。繰り返し・削除の偽物も持つが、browser では未確認 |
| 献立から買い物 | — | — | **未着手**。action が 29 個あり、半端な偽物では出さぬ |

デモで扱わぬもの（「デモでは使えません」と返す。書いたとは偽らぬ）: 通知の設定・Google の同期・ごみの日の分類・設定の各項目。家族の別の端末との同時の更新も起きぬ（1 つの browser の中だけ）。

## 作り

- **別の Next の project**：`demo/` に置き、`next build demo` で静的な HTML を `demo/out` へ書き出す（`output: "export"`）。本番の build（`src/`・根の `next.config.ts`）には何も足しておらぬ。
- **本物の画面をそのまま描く**：`demo/app/*/page.tsx` は client component じゃ。店から本物の page と同じ形の props を組み、同じ component を描く。
- **差し替えは 3 種類だけ**：`demo/next.config.ts` の `turbopack.resolveAlias`。
  1. **Server Action の module**：`demo/fakes/*-actions.ts` へ。型は本物の export と同じ（`typeof Real.recordFeeding` 等）。署名が変われば demo の型検査が落ちる。
  2. **browser の Supabase client**：`demo/fakes/supabase-client.ts` へ。店を読むだけで、扱わぬ表・書き込み・RPC は空ではなく error を返す（空で返すと「まだ記録がありません」と偽って描く）。
  3. **購読の異常を server へ送る module**（`realtime-log`）：送る先が無いゆえ console に残すだけ。
- **画面が直に叩く API**：`/api/version`（server の時計）と `/api/baby-logs/lookup`（保存の照合）は、`demo/lib/demo-api.ts` が browser の中で答える。他の `/api/` は 503 と `console.error`。
- **店**：`demo/lib/demo-store.ts`。localStorage の 1 つの key（`irori-demo:v1`）に表ごと持つ。開いた日を「今日」として合成データ（`demo-seed.ts`）を作る。
- **リセット**：デモの key と、本物の component が書く `irori` で始まる key（タイマー・控え・下書き）だけを消して読み直す。`localStorage.clear()` は使わぬ（GitHub Pages のように origin を他と分け合う置き場所で、他人の保存まで消すゆえ）。
- **置かぬもの**：認証と世帯の確かめ・Service Worker・版の更新の案内・通知の購読・使い方のツアー・`next/font/google`（build の時に外へ取りに行く）。

## 本番が混ざらぬことの守り

| 守り | 何を拾うか | どこで |
|---|---|---|
| static export | 差し替え忘れの Server Action（build を拒む） | `pnpm demo:build` |
| `scripts/demo/check-export.mjs` | 次の三つ。<br>・Supabase の client・接続先・Server Action の参照の混入<br>・HTML の参照が外の site を指すこと<br>・前置き（`DEMO_BASE_PATH`）の外を指すこと | `pnpm demo:build` |
| `demo/__tests__/fake-contract.test.ts` | 差し替える本物の module の実在、偽物の export の欠け、`src/` から `demo/` への import | `pnpm test:run` |
| `demo/__tests__/check-export.test.ts` | 上の点検そのものが、前置きの外・外の site を指す参照、告知の欠け、source map、画像・フォントで落ちること（陽性・陰性の対） | `pnpm test:run` |
| `scripts/demo/write-licenses.mjs` | 次の三つ。<br>・build の時の source map から、実際に JS へ束ねた第三者の package を数え、著作権表示と license の全文を `third-party-licenses/`（デモの帯の下のリンク）と `.txt` に書く<br>・許しておらぬ license（`licenses-lib.mjs` の ALLOWED_LICENSES の外）か、全文の無い package があれば build を落とす<br>・map は配らぬ（数えた後に消す） | `pnpm demo:build`（部品は `demo/__tests__/licenses.test.ts`） |
| `e2e-demo/` | 次の二つ。<br>・外への request・前置きの外への request・`/api/` への request・console の error<br>・4 つの操作の結果 | `pnpm demo:e2e`（CI の `demo` job は `/irori` の下で流す） |

検知力の確かめ（2026-12-04）: browser client の差し替えを外して build すると check-export が 3 件で落ち、偽の client の「扱わぬ表」の守りを外すと単体の試験が落ちた。どちらも戻した。

## 同じ PR での回帰

- **CI**：`.github/workflows/ci.yml` の `demo` job が、build・成果物の点検・Playwright の操作を、毎回の PR と main への push で走らせる。
  - 公開と同じ `/irori` の前置きで走らせる。
  - path で絞らぬ。ゆえに、本物の画面や action を変えた PR がデモを壊せば、その PR で落ちる。
  - DB も認証も起こさぬ軽い job じゃ。
- **PR テンプレート**：「デモへの反映」の欄と、`pnpm demo:build`・`pnpm demo:e2e` の確かめを置いた。
- **e2e の文言**：本物の e2e と同じ文言で要素を探す。UI の文言を変えた PR は、両方が同時に落ちる。

## 公開：GitHub Pages の `/irori`（2026-12-05 に本人が許した）

- **配る経路**：`ci.yml` の `demo-pages` job じゃ。
  - main への push で、`ci` と `demo` の両方が通った時だけ動く。
  - `demo` job が `/irori` の下で確かめた `demo/out` を、そのまま Pages へ配る。
  - PR では動かぬ。
- **権限**
  - workflow の既定は `contents: read` じゃ。
  - 書く権限（`pages: write`・`id-token: write`）は、`demo-pages` の job だけが持つ。
  - repository の中身にも、本番（Vercel）にも書かぬ。
- **本番とぶつからぬ**
  - 置き場所は repository の Pages（`<owner>.github.io` の `/irori`）で、本番の Vercel とは別の origin じゃ。公開の URL は、開けることを確かめてから README に載せる。
  - 本番の build（根の `next.config.ts`・`src/`）は変えておらぬ。
- **人が行う設定**
  - repository の Settings → Pages の source を「GitHub Actions」にする。
  - `github-pages` の environment を main だけに絞る。
  - agent は Pages の設定を変えぬ。
- **配った後の確かめ**：`demo-pages` は、配った後に匿名で次を確かめる。
  - 入口の HTML に、その commit の印（`<meta name="irori-demo-commit">`）があること。
  - 深い URL（`baby/`・`calendar/`・`chores/cleaning/`・`chores/cleaning/status/`・`settings/`）が 200 を返すこと。
  - 無い画面（`baby/sleep/`）が 404 を返すこと。

  ゆえに、本物のアプリを変えて main に入れた時、公開のデモがその commit へ入れ替わったことまでを CI が見る。
- **origin を分け合うこと**：Pages の origin（`<user>.github.io`）は、他の Pages と分け合う。リセットが `irori` の key だけを消すのは、このためじゃ。
- **秘密と索引**：環境変数は一つも渡さぬ（デモの build は秘密を読まぬ。`GITHUB_SHA` は commit の印にだけ使う）。HTML は `noindex` にしてある。

別の置き場所（Vercel の別の project）は採らなんだ。本番の Vercel の project と取り違える余地を作らぬためじゃ。
