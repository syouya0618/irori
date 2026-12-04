# コントリビューションガイド

irori への貢献に興味を持っていただきありがとうございます。バグ報告・機能提案・Pull Request いずれも歓迎します。

## 前提ツール

- Node.js 24（`.nvmrc` 参照。CI も Node 24 で実行）
- pnpm 10.33.2（`package.json` の `packageManager`。`corepack enable` で有効化できます）
- Docker と Supabase CLI 2.101.0（ローカルスタック用。`.github/workflows/e2e.yml` と同じ版）

DB もログインも要らない操作できるデモだけなら、Docker も Supabase も不要です（README の「デモ」）。

## セットアップ

手元で動かす手順（版の固定・`.env.local` の必須の値・最初のログイン・最初の運用者と承認・世帯の作成・動作の確かめ）は、README の「[手元での最短手順（セルフホスト）](./README.md#手元での最短手順セルフホスト)」に一本化しています。要点:

1. リポジトリを fork して clone し、`corepack enable && pnpm install --frozen-lockfile`
2. DB の image を CI と同じ版に固定して `supabase start`（`supabase/config.toml` と `supabase/migrations/` を反映）
3. `cp env.example .env.local` し、`supabase status` の値を写す（`NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000`）
4. 開発サーバを起動: `pnpm dev` → **http://127.0.0.1:3000**（`localhost` ではなく。GoTrue の `site_url` と一致させるため）
5. ログインのメールは Mailpit（http://127.0.0.1:54324）に届きます。最初の一人は [承認の手順](./docs/runbooks/approvals.md) の「2.3 運用者の登録」で自分を運用者にして承認し、`/setup` で世帯を作ります

リモートの Supabase project へ当てる時は、`supabase link --project-ref <project-ref>` の後に `supabase db push` です（[運用の手順](./docs/operations.md)）。

## ブランチとコミット

- `main` への直接コミットは禁止です。必ず feature ブランチで作業し、Pull Request を作成してください。
- ブランチ名の例: `feat/...`, `fix/...`, `chore/...`, `docs/...`
- コミットメッセージは [Conventional Commits](https://www.conventionalcommits.org/ja/) を推奨します（`feat(scope): ...` / `fix(scope): ...` など）。
- 1 つの Pull Request は 1 つの関心事に絞ってください。

## 提出前チェック

Pull Request を出す前に、以下がすべて通ることを確認してください:

```bash
pnpm test:run          # テスト
pnpm lint              # ESLint
pnpm exec tsc --noEmit # 型チェック
pnpm build             # ビルド
```

## E2E テスト（Playwright）

ローカルの Supabase スタック（Docker 必須）に対して Playwright の E2E テストを実行できます。
認証はメール OTP（マジックリンク）の実経路を使い、メールは Mailpit（ポート 54324）から取得します。

```bash
supabase start   # ローカル Supabase スタックを起動（Docker が必要）
pnpm e2e:env     # supabase status から .env.e2e を生成
pnpm e2e:build   # .env.e2e の値で Next.js を本番ビルド（.env.local は変更されません）
pnpm e2e         # Playwright テストを実行（next start は Playwright が自動起動）
```

補足:

- 初回は `pnpm exec playwright install chromium` でブラウザのインストールが必要です。
- `pnpm e2e:ui`（UI モード）/ `pnpm e2e:headed`（ブラウザ表示）も使えます。
- ベース URL は `http://127.0.0.1:3000` 固定です（GoTrue の `site_url` と一致させるため、`localhost` は使いません）。
- E2E 用ビルドは `.next/` を上書きします。通常の開発に戻る場合は `pnpm dev` をそのまま使えます。
- CI では `.github/workflows/e2e.yml` が同じ手順を実行します。

## コーディング規約

- デザイン指針は [`docs/DESIGN_SYSTEM.md`](./docs/DESIGN_SYSTEM.md) を参照してください。
- Supabase RLS は `FOR ALL` を使わず、SELECT / INSERT / UPDATE / DELETE を分離します。
- Next.js 16 ではミドルウェアに `middleware.ts` ではなく `proxy.ts` を使います。
- `new Date("YYYY-MM-DD")` は UTC 解釈の罠があるため、JST 日付処理は `src/lib/utils/date-jst.ts` を使います。
- その他の注意点は [README](./README.md) の「重要な注意」節にまとまっています。

## 行動規範

本プロジェクトへの参加にあたっては [行動規範](./CODE_OF_CONDUCT.md) の遵守をお願いします。

## ライセンス

貢献いただいたコードは、本プロジェクトと同じ [MIT License](./LICENSE) の下で公開されることに同意したものとみなされます。
