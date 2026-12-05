# うちのログ（irori）

夫婦の育児記録・予定・家事（ごみ・掃除・ごはん）を、ひとつにまとめる家庭運営の PWA です。

**[公開デモを開く](https://syouya0618.github.io/irori/)**（ログイン不要・架空のデータ）　English: [README.en.md](./README.en.md)

<p align="center">
  <img src="./docs/images/readme/demo-baby.webp" width="300" alt="公開デモの育児の画面。最後の授乳からの経過と次の授乳の目安、左右の授乳タイマーの釦、ミルク・搾乳・離乳食・おむつのワンタップの記録が並ぶ。家族も記録も架空">
</p>

> 「irori」はリポジトリ／プロジェクトのコードネーム、「うちのログ」はアプリ名です。

## はじめての方へ

### 使い方の流れ

1. **触ってみる**：[公開デモ](https://syouya0618.github.io/irori/) をブラウザで開くだけです。ログインも導入も要りません。
2. **自分の家族で使う**：Supabase を用意して、自分で動かします（セルフホスト）。下の「[手元での最短手順（セルフホスト）](#手元での最短手順セルフホスト)」から始め、配備・承認・バックアップは [運用の手順](./docs/operations.md) に従います。
3. **必要なら足す**：Google カレンダー連携・通知・AI の補助は任意です。無くても動きます（下の「必要なもの」）。

### デモ

**操作できるデモ**を、[https://syouya0618.github.io/irori/](https://syouya0618.github.io/irori/) で公開しています（main に入った版を、CI が下の試験を通した後に GitHub Pages へ配ります）。同じものを手元でも動かせます。

<p align="center">
  <img src="./docs/images/readme/demo-feeding-timer.webp" width="240" align="top" alt="授乳タイマーの画面。左から始めて左1回6分12秒、右で吸わせ中4分34秒、合計10分47秒。停止して記録の釦がある">
  <img src="./docs/images/readme/demo-cleaning.webp" width="240" align="top" alt="掃除を記録の札。お風呂の排水口を押して記録済みになり、完了にしましたの知らせと取り消すの釦が出ている">
  <img src="./docs/images/readme/demo-calendar.webp" width="240" align="top" alt="予定の月の画面。2026年12月の月表示と、今日の予定として追加した公園へ散歩と、ふたりで買い出しが並ぶ">
</p>

- **触れる流れ**（写真の順）
  - **授乳タイマー**：吸わせる側を押して切り替え、停めると左右の回数と時間が 1 回の授乳として残ります。
  - **掃除のワンタップ**：終わった掃除を 1 回押すだけで記録します。押し間違いは、その場で取り消せます。
  - **予定**：家族の予定を月で見て、足して、直せます。
- **デモに無いもの**：家族の別の端末との即時の反映、Google カレンダー連携、通知、書き出し、設定の変更、献立から買い物の流れ。これらは、自分で動かす本体（セルフホスト）で使えます。
- **データ**：家族も記録も全て架空です。ログインはありません。外の server や service とは通信せず、配っている静的なファイルだけを読みます。押した内容はブラウザの中にだけ残り、「リセット」で最初の状態に戻せます。
- **作り**：本物の画面の component をそのまま描きます。保存の処理だけを、ブラウザの中の偽物に差し替えています（[設計メモ](./docs/oss/demo-feasibility.md)）。写真の撮り方は [docs/images/readme/README.md](./docs/images/readme/README.md) に残しています。
- **手元で動かす**：Supabase も Docker も要りません。`http://127.0.0.1:3100/` を開きます。

  ```bash
  corepack enable && pnpm install
  pnpm demo:build    # demo/out に静的な HTML を作り、本物の server へつながるものが混ざっておらぬかを確かめる
  pnpm demo:serve    # http://127.0.0.1:3100/
  ```

- **公開と同じ置き場所で試す**：`DEMO_BASE_PATH=/irori pnpm demo:build` の後に `DEMO_BASE_PATH=/irori pnpm demo:serve` で `http://127.0.0.1:3100/irori/` を開きます。CI はこの形で build し、操作の e2e を流します。
- 運用者が自分の家族のために動かしている本番の配備は、デモではありません。公開もしていません。

### 対象と対象外

- **対象**
  - 自分の家族のために、育児の記録・予定・家事を一つの PWA にまとめたい人。
  - Next.js と Supabase を自分で用意して動かせる人（セルフホスト）。
- **対象外**
  - 多くの世帯に提供する SaaS としての運用。利用者の承認は、運用者の手作業です。
  - 医療の判断。
  - アレルギーの判定の保証。
  - 家事の貢献度の順位。
  - 一般の AI チャット。

### 必要なもの（必須と任意）

| 区分 | もの | 用途 | 無い時 |
|---|---|---|---|
| 必須 | Node.js 24（`.nvmrc`）と pnpm 10（`corepack enable`） | build と開発 | — |
| 必須 | Supabase（Auth・Database・Realtime） | ログイン、全てのデータ、家族の間の即時の反映 | 動きません |
| 手元で必須 | Docker と Supabase CLI | `supabase start` で手元に隔離した DB を立てる | Supabase の project を別に用意する |
| 任意 | Vercel などの Next.js の配備先 | 家族の端末から使う | 手元でだけ動きます |
| 任意 | Google OAuth（`GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`） | Google カレンダーの読み取りの同期と、専用カレンダーへの一方向の共有 | 予定は irori の中だけで動きます |
| 任意 | Web Push の鍵（`NEXT_PUBLIC_VAPID_PUBLIC_KEY` ほか）と cron の秘密（`CRON_SECRET` / `NOTIFY_CRON_SECRET`） | 予定のリマインダー、毎朝のまとめ | 通知は送られません |
| 任意（既定 OFF） | Cloudflare Workers AI（`NEWS_AI_*` / `MEAL_AI_*`） | 地域ニュースの語の抽出、献立の希望の読み取り | 規則だけで全機能が動きます |

### 費用（無料で使える条件と、使うほど増えるもの）

- **前提**：Supabase と Vercel の無料枠の範囲で、一つの家族が使う規模を想定して作っています。
- **注意**：各社の料金と制限は変わります。使う前に、公式の料金表を確かめてください。この README は、料金を保証しません。
  - Supabase の無料の project は、使われぬ期間が続くと一時停止されることがあります。
  - Vercel の Hobby は、個人で非商用に使う前提です。
- **使うほど増えるもの**
  - DB の容量と転送量（記録・予定・日記が増えるほど）
  - cron の実行回数（通知・Google 同期）
  - AI の呼び出し（既定 OFF。有効にした場合だけ）
- **呼ばぬ経路**：有料の AI API には繋ぎません。

### 三つの使い方

| 使い方 | 要るもの | 入口 |
|---|---|---|
| デモ（DB もログインも不要） | ブラウザだけ（手元で動かすなら Node.js と pnpm） | [公開デモ](https://syouya0618.github.io/irori/) と上の「デモ」。架空のデータだけで、外の server と通信しません |
| セルフホスト（自分の家族で使う） | Supabase。手元では Docker と Supabase CLI | 下の「手元での最短手順」と、[運用の手順](./docs/operations.md) |
| Google カレンダー連携（任意） | セルフホストに加えて、自分の Google Cloud の OAuth client | `env.example` の Google の欄と、[運用の手順](./docs/operations.md)。無くても予定は irori の中だけで動きます。手元（`http://127.0.0.1:3000`）の戻り先を Google が受け付けるかは未検証です（この手順では OAuth を行っていません） |

### 手元での最短手順（セルフホスト）

手元だけの、隔離した DB で動かします。値は全て例です。本番の値・本物の家族の情報は使わないでください。

**前提**（版は CI と同じにそろえます）

- Node.js 24（`.nvmrc`）と pnpm 10.33.2（`package.json` の `packageManager`。`corepack enable` で入ります）
- Docker（Docker Desktop・OrbStack など）と Supabase CLI 2.101.0（`.github/workflows/e2e.yml` と同じ版）
- 空いておる port：3000（アプリ）と、54321〜54324・54327・54329（手元の Supabase。`supabase/config.toml`）

**手順**

```bash
corepack enable && pnpm install --frozen-lockfile
mkdir -p supabase/.temp && printf '17.6.1.156\n' > supabase/.temp/postgres-version   # DB の image を CI と同じ版に固定（下の「セットアップ」の注記）
supabase start                        # Docker が必要。migration が手元の DB に当たる（家族のデータは入りません）
supabase status                       # API URL・anon key・service_role key を表示（手元だけの値）
cp env.example .env.local
pnpm dev                              # 開くのは http://127.0.0.1:3000
```

`.env.local` の必須の 4 つ（鍵は `supabase status` の表示を写します）:

```bash
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<supabase status の anon key>
SUPABASE_SERVICE_ROLE_KEY=<supabase status の service_role key>
NEXT_PUBLIC_APP_URL=http://127.0.0.1:3000
```

- **開く URL は `http://127.0.0.1:3000` です（`localhost` ではありません）**：手元の Supabase の認証（GoTrue）は `site_url = "http://127.0.0.1:3000"`（`supabase/config.toml`）で、ログインのリンクの戻り先もこれに合わせます。`localhost` で開くと、リンクが別の origin へ戻り、ログインが完了しません。E2E も同じ URL を使います。
- **最初のログイン**：`http://127.0.0.1:3000/login` でメールアドレス（例 `owner@example.test`）を送ります。メールは手元の Mailpit（`http://127.0.0.1:54324`）に届きます。リンクを開いてください。
- **最初の運用者と承認**：ログインすると、承認待ちの画面（`/pending-approval`）になります。新しい DB には承認できる運用者がまだいません。最初の一人だけ、自分を運用者として登録して承認する SQL を、手元の DB に一度だけ流してください。
  - SQL は、[承認の手順](./docs/runbooks/approvals.md) の「2.3 運用者の登録」にあります（確かめる → 登録 → 承認待ちの時だけ承認 → 確認）。
  - 流す先は、手元の Studio（`http://127.0.0.1:54323` の SQL Editor）か、`psql postgresql://postgres:postgres@127.0.0.1:54322/postgres` です。どちらも手元だけの既定値です。
- **最初の世帯**：読み直すと、世帯の作成（`/setup`）になります。世帯の名前（例「試しの家」）を入れて作ると、育児の画面が開きます。家族は、設定の招待リンクから加えます。
- **動いておるかの確かめ**
  - `supabase status` で、各サービスが動いておること。
  - `curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3000/login` が `200` を返すこと。
  - Mailpit（`http://127.0.0.1:54324`）が開くこと。
- **止める**：`supabase stop` で止めます（手元の DB のデータは残ります）。同じ repository の別の clone で `supabase start` しておる時は、project_id（`irori`）が同じため、同じ Docker の容器と volume を使います。
- **以降の操作**：導入・更新・バックアップと復元・エクスポート・削除は [運用の手順](./docs/operations.md)、運用者と承認の権限は [承認の手順](./docs/runbooks/approvals.md)、費用は上の「費用」、セキュリティの報告は [セキュリティポリシー](./SECURITY.md) です。

## 現在地

`main`（Next.js 版）は、育児ログ・予定・設定の主要機能を実装済みです。育児ログは授乳タイマーや週間サマリーまで含みます。起動時は育児ページ（`/baby`）が開き（設定で予定に変更可）、ボトムナビは 育児 / 予定 / 家事 / 設定 の 4 タブです（家事 `/chores` の下に ごみ・掃除・ごはん の入口を置きます）。

> かつて `flutter/` 配下に Flutter 版の移行を並行して進めていましたが、DB スキーマへの未追随が積み上がり維持コストが上回ったため 2026-07-31 に廃止しました。コードは git 履歴から復元できます。
> また、旧版の献立・買い物・在庫（レシート OCR 含む）の各機能は 2026-09 に廃止しました。こちらも git 履歴から復元できます。
> 2026-11 に足した「ごはん」（夕食の献立・食材・買い物リスト）は、旧版のテーブル・画面を引き継がない別の実装です（レシート OCR・写真の保存はありません）。

主な実装済み機能:

- 認証: Supabase magic link、callback、未認証リダイレクト、承認待ち画面
- 世帯管理: 世帯作成、招待リンク、招待受け入れ、運用者による承認（`docs/runbooks/approvals.md`）。子どもの追加・切替と、期限・共有項目を指定した閲覧招待（世帯参加とは別）
- 育児ログ: 授乳、おむつ、体温、成長記録（身長・体重の推移グラフ）、メモ、日記、授乳タイマー（閉じても計測が続く）、週間サマリー、記録者の表示、日付へ移動、全履歴の検索（`/baby/search`）、過去日の追記と日時の修正、Realtime
- 予定: 共有カレンダー（月表示・アジェンダ・繰り返し）、Google カレンダー連携（読み取り同期）、Web Push 通知（予定リマインダー・毎朝のまとめ）、「今日・明日の予定」カード
- 設定: 起動時のページ、テーマ、赤ちゃん情報、通知、Google 連携、エクスポート（小児科用 PDF / 機械可読な JSON）

- 子ども別の睡眠・生活リズム、予防接種・乳幼児健診、成長パーセンタイル帯、カスタム記録、年齢別ホーム。量候補は本人・児・種類別の直近最大5件
- 地域ニュース: 育児の「ニュース」または設定から地域を選択して保存。掛川・札幌・横浜に対応し、通知OFFでも記事を閲覧できます。未取得なら「配信元から記事を更新」。年齢絞り込みを外して全年齢の記事も確認できます
- 更新履歴: 設定最下部の「更新履歴を見る」。要望は設定の「使い方と要望」、運用者には専用受信箱
- 家事（`/chores`。ごみ・掃除・ごはんの入口と、それぞれの今日の要約）
  - ごみ（`/chores/garbage`）: 既存の予定（Google 由来を含む）を手動で「ごみの日」に分類し、月表示・選択日の一覧・「今日・明日の予定」でアイコンと名称で見分ける。シリーズ全体の既定と、その回だけの例外（通常の予定へ戻す・別の種別）を分ける。通知は既存の予定リマインダーへつなぎ、初期値は前日 20:00（新しい cron・配信経路は無い）
  - 掃除（`/chores/cleaning`）: 週・月・年 ×「固定した曜日・日付」「実施から一定期間後」のルーティーン。今日・今週やること、前回実施日からの暦日数、1 タップ完了と取り消し、過去日の記録と訂正、延期、スキップ、休止・再開。通知・貢献度の順位は無い
  - ごはん（`/chores/meals`）: 登録した食材から今日作れる料理の提案、1〜7 日分の夕食の献立（固定・1 日／1 品の差し替え・手動の料理）、献立からの買い物リスト（売場別・購入チェック・在庫への補充）、世帯で共有する「使わない食材」（アレルギー・苦手）、食後の評価と好み、2 歳以降向けの取り分けの案内（出典を持つレシピだけ）。レシピは Irori 独自作成のものをコードに同梱し、DB への seed はしない

家事分担レポート・貢献度のランキング・一般 AI チャットは対象外です。アレルギーについては、献立と提案から「使わない食材」を外す設定だけを持ちます。判定は Irori の食材辞書（一般的な原材料）にもとづき、商品ごとの原材料・製造時の混入は確認できません。診断・治療・新しい食材を始める時期の判断は扱わず、栄養の保証もしません。取り分けの案内は公的機関の公開資料をもとにした独自の要約で、専門家の監修は受けていません（出典と独自作成の範囲は [第三者データ](THIRD_PARTY_DATA.md)）。

生成 AI は**アダプター実装済み／実接続は資格情報待ち**（既定 OFF。実 API への呼出しはまだ 0 回）です。資格情報が未設定の間は呼び出さず、全機能が規則ベースで動きます（献立の中核はアプリ内の規則による自動献立）。有効にした場合だけ、地域ニュースは公開見出しからの固定語彙の抽出、献立は希望の文の読み取りと候補の並べ替えを補助します。経路は Cloudflare Workers AI の無料枠への直接呼出しだけで、有料の API・AI Gateway・有料モデルへの切替は実装していません（無料であることは、運用者が対象アカウントが Workers Free だと確認することに依存します）。手順と送るデータは [ニュース運用](docs/runbooks/regional-news.md) と [献立の AI 補助](docs/runbooks/meal-ai.md) を参照してください。

## 技術スタック

### Web（Next.js）

- Next.js 16.4.3 App Router
- React 19.2
- TypeScript
- Tailwind CSS v4
- shadcn/ui + Liquid Glass design system
- Supabase Auth / Database / Realtime（Storage は 2026-09 の機能廃止以降使っていない）
- Vitest
- pdfmake

## セットアップ

詳細な手順とコントリビューション方法は [CONTRIBUTING.md](./CONTRIBUTING.md) を参照してください。

手元で動かすまでは、上の「手元での最短手順」を見てください。開く URL は `http://127.0.0.1:3000` です。

検証（CI `.github/workflows/ci.yml` と同じ順）:

```bash
pnpm lint
pnpm exec tsc --noEmit
pnpm test:run
pnpm build | tee /tmp/next-build.log
# 静的検出器（いずれも --strict。CI と同じ引数）
./scripts/check-proxy-effective.py --strict --build-log /tmp/next-build.log
./scripts/check-supabase-error-destructure.py --strict
./scripts/check-transition-reject-guard.py --strict
./scripts/check-transition-all.py --strict
# DB と実ブラウザ（Docker が必要。CI では e2e.yml が実行する）
# CLI 2.101.0 の既定の DB イメージ 17.6.1.106 は、EXECUTE の無い関数を anon 等が呼ぶ拒否試験で backend が落ちる
# （supautils 3.2.0）。e2e.yml の IRORI_DB_IMAGE_TAG と同じ版へ揃えてから起動する（`supabase link` はこの値を上書きする）
mkdir -p supabase/.temp && printf '17.6.1.156\n' > supabase/.temp/postgres-version
supabase start && supabase test db
pnpm e2e:env && pnpm e2e:build && pnpm e2e
```

## 重要な注意

- Next.js 16では `middleware.ts` ではなく `proxy.ts` を使う。
- `pnpm build` は Turbopack で行う（Issue #17: 16.2.2 で発生した compile 待ちが 16.2.6 で解消し、`--webpack` 固定を解除した）。
- Server Actionsは各route配下の `actions.ts` に置く。
- Supabase RLSは `FOR ALL` ではなく SELECT/INSERT/UPDATE/DELETE を分離する。
- `new Date("YYYY-MM-DD")` はUTC解釈の罠があるため、JST日付処理は `src/lib/utils/date-jst.ts` を使う。
- pdfmakeの `setFonts()` はモジュールスコープで1回だけ行う。

## コントリビューション

- [コントリビューションガイド](./CONTRIBUTING.md)
- [行動規範](./CODE_OF_CONDUCT.md)
- [セキュリティポリシー](./SECURITY.md)

## ライセンス

本プロジェクトは [MIT License](./LICENSE) の下で公開されています。

- 同梱フォント Noto Sans JP（`fonts/`。小児科用の PDF に埋め込みます）は [SIL Open Font License 1.1](./fonts/OFL.txt) の下で配布されています。
- 画面の文字の Geist と Geist Mono は、build の時に `next/font/google` が Google Fonts から取り込み、アプリの origin から配ります（SIL Open Font License 1.1。repository には同梱していません）。
- 第三者のデータ（成長の基準値・公的な資料に基づく案内・自治体の RSS）とその使い方は、[THIRD_PARTY_DATA.md](./THIRD_PARTY_DATA.md) を見てください。
- 操作できるデモ（`demo/`）は、フォントも画像も配りません。デモが束ねる第三者のソフトウェアの著作権表示と license の全文は、デモの中の「使っているソフトウェアのライセンス」に載せます（build の時に、実際に束ねた package を数えて作ります。`scripts/demo/write-licenses.mjs`）。

## 関連ドキュメント

- [デザインシステム](./docs/DESIGN_SYSTEM.md)
- 運用 runbook: [承認](./docs/runbooks/approvals.md) / [通知 cron](./docs/runbooks/notify-cron.md) / [締め出し時のログイン](./docs/runbooks/locked-out.md) / [地域ニュース](./docs/runbooks/regional-news.md) / [献立の AI 補助](./docs/runbooks/meal-ai.md)
- [家事（ごみ・掃除・ごはん）の要件台帳・設計メモ・進捗（2026-11）](./docs/plans/2026-11-10-household-chores/)
- [本番品質化の監査と台帳（2026-10）](./docs/plans/production-readiness-2026-10.md)

## 製品拡張の初期構築

複数児、子ども別の閲覧共有、睡眠、予防接種・健診、成長基準帯、世帯の独自項目、年齢別ホーム、任意の地域ニュース、家事（ごみ・掃除・ごはん）を同じNext.js / pnpm / Supabase構成で使えます。追加のクラウド契約・AI APIは不要です（AI 補助はアダプター実装済み／実接続は資格情報待ちで、資格情報を設定しなくても全機能が規則ベースで動きます）。

専用のローカルSupabaseを起動できる環境では `supabase start` → `supabase db reset` でmigrationを一括適用します。`db reset` はローカルの使い捨て環境専用です。既存環境への適用はバックアップを確認してmigration履歴に一度ずつ追加し、SQLを手作業で再実行しないでください。既存1児データの移行・アプリの戻し方は [拡張計画](docs/plans/product-expansion.md) を参照してください。

地域ニュースは `/news` で任意設定。初期対応は公式RSSを確認済みの札幌市・横浜市です。取得と朝8時の通知は [既存の通知cron](docs/runbooks/notify-cron.md) を再利用します。Push環境変数が未設定なら通知を実行しません。地域未設定では配信元への取得を行いません。対応地域以外の住所入力・位置情報は使いません。AI 補助は既定 OFF で、有効にした場合も公開見出しから固定語彙を抜き出すだけです（家族情報・本文は送りません）。

機能テストは合成データだけで行います。`pnpm test:run` と `supabase test db`、専用の合成Supabaseを用意したうえで `pnpm e2e` を実行してください。環境制限で実行できない項目は未実行として扱います。成長統計の出典・加工内容・利用条件は [第三者データ](THIRD_PARTY_DATA.md) に記載しています。
