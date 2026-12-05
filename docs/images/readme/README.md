# README の画面写真

README（日英）に載せる写真は、[公開デモ](https://syouya0618.github.io/irori/) の実際の画面を撮ったものです。家族も記録も、デモの合成データ（架空）だけです。

| file | 画面 | 切り出し（2 倍の画素で x, y, 幅, 高さ） |
|---|---|---|
| `demo-baby.webp` | 育児（`baby/`）を開いたところ | 0, 340, 780, 1348 |
| `demo-feeding-timer.webp` | 授乳タイマー：「左」を押して 6 分 12 秒、「右」を押して 4 分 35 秒進めたところ | 0, 250, 780, 1438 |
| `demo-cleaning.webp` | 掃除（`chores/cleaning/`）：「お風呂の排水口を完了にする」を押したところ。頁の全体を撮ってから切り出す | 0, 2190, 780, 890 |
| `demo-calendar.webp` | 予定（`calendar/`）：「追加」から「公園へ散歩」を足し、dialog と知らせが消えた後 | 0, 340, 780, 1348 |

## 撮り方

1. Playwright の Chromium を、headless の新しい context で起こす。手元の普段の browser は使わぬ。
   - viewport は 390 × 844、`deviceScaleFactor` は 2。
   - `locale` は `ja-JP`、`timezoneId` は `Asia/Tokyo`、`colorScheme` は `light`、`serviceWorkers` は `block`。
2. context の `route` で、`https://syouya0618.github.io/irori/` の下への request だけを通し、他は全て止める。止めた request と console の error が 0 件であることを確かめる。
3. 授乳タイマーは `page.clock.install()` の後に `page.clock.runFor` で時計を進める。待ち時間で待たぬ。
4. 上の表の画面で `page.screenshot` を撮る（掃除だけ `fullPage: true`）。
5. 切り出しと WebP への変換は `cwebp` で行う。例：

   ```bash
   cwebp -m 6 -q 80 -crop 0 340 780 1348 baby.png -o demo-baby.webp
   ```

## 撮り直す時の注意

- デモの合成データは、開いた日を「今日」として組みます。撮り直すと、日付・「◯分前」・生後の日数などが変わります。
- 写真に会社・家族の名前、本物の記録、ロゴ、URL の欄を写さぬこと。デモの帯（「デモです。家族も記録も架空…」）より下だけを切り出します。
