# 操作できるデモの成り立ち

- **基準**：GitHub main `6fbfaca3`。#279（双方向の同期）は未 merge ゆえ、デモには含めぬ。
- **作業の場**：OSS 用の branch の独立した差分じゃ。#279 と速度の作業の差分には触れぬ。
- **状態**：手元で動く。公開の置き場所は未定（下の「公開」）。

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
| `scripts/demo/check-export.mjs` | Supabase の client・接続先・Server Action の参照の混入 | `pnpm demo:build` |
| `demo/__tests__/fake-contract.test.ts` | 差し替える本物の module の実在、偽物の export の欠け、`src/` から `demo/` への import | `pnpm test:run` |
| `e2e-demo/` | 外への request・`/api/` への request・console の error、4 つの操作の結果 | `pnpm demo:e2e`（CI の `demo` job） |

検知力の確かめ（2026-12-04）: browser client の差し替えを外して build すると check-export が 3 件で落ち、偽の client の「扱わぬ表」の守りを外すと単体の試験が落ちた。どちらも戻した。

## 同じ PR での回帰

- **CI**：`.github/workflows/ci.yml` の `demo` job が、build・成果物の点検・Playwright の操作を毎回の PR で走らせる。DB も認証も起こさぬ軽い job じゃ。
- **PR テンプレート**：「デモへの反映」の欄と、`pnpm demo:build`・`pnpm demo:e2e` の確かめを置いた。
- **e2e の文言**：本物の e2e と同じ文言で要素を探す。UI の文言を変えた PR は、両方が同時に落ちる。

## 公開（本人の判断が要る）

公開はしておらぬ。置き場所の案は二つ。どちらも公開の操作ゆえ、本人が決めて行う。

1. **GitHub Pages**：`DEMO_BASE_PATH=/irori pnpm demo:build` で `demo/out` を作り、Pages の workflow で配る。
   - 費用なし。repository と同じ公開の範囲。
   - Pages の origin（`<user>.github.io`）は他の Pages と分け合う。リセットが `irori` の key だけを消すのは、このためじゃ。
2. **Vercel の別の project**：root を `demo/`、出力を `demo/out` にした静的な配備。本番の project とは分ける。

どちらでも、環境変数は一つも渡さぬ（デモの build は秘密を読まぬ）。HTML は `noindex` にしてある。
