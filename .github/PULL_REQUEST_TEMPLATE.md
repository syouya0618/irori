<!-- 1 PR = 1 関心事。複数の機能をまとめないでください。 -->

## 概要

<!-- 何を・なぜ変更したかを簡潔に -->

## 関連 Issue

<!-- 例: Closes #123 -->

## 変更内容

-

## 確認

- [ ] `pnpm test:run` が通る
- [ ] `pnpm lint` が通る
- [ ] `pnpm exec tsc --noEmit` が通る
- [ ] `pnpm build` が通る
- [ ] 必要に応じて関連ドキュメントを更新した

## デモへの反映（機能・UI を変えた PR は必須）

<!-- どちらか一つに印を付け、対象外なら理由を書く。デモは架空データだけで動く。本物の家族の情報・写真・予定、OAuth、本番の API と DB は使わぬ（docs/oss/demo-feasibility.md）。
     デモは本物の component をそのまま描き、Server Action と browser client だけを demo/fakes/ の偽物へ差し替える。
     action の署名を変えたら偽物も直す（型が合わねば demo の build が落ちる）。新しい action の module を画面から import したら、
     demo/next.config.ts の差し替えに足す（足さねば static export が build を拒む）。CI の demo job が両方を確かめる。 -->

- [ ] デモに反映した（変えた画面と流れ: ）
- [ ] 対象外（理由: ）
- [ ] `pnpm demo:build` と `pnpm demo:e2e` が通る（デモで触れる画面・action を変えた時）

## 補足

<!-- スクリーンショット・動作確認の手順など -->
