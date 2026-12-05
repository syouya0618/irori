# 運用の手順：導入・更新・バックアップ・エクスポート・削除

English: [operations.en.md](./operations.en.md)

自分の家族のために irori を動かす人（運用者）向けの手順じゃ。手元で試すだけなら、[README の最短手順](../README.md#手元での最短手順セルフホスト) で足りる。

**全体の約束**

- 本番の鍵は、repository にも、chat にも、log にも貼らぬ。対象は service_role、Google の secret、VAPID の秘密鍵、CRON_SECRET。
- DB を変える操作の前には、必ずバックアップを取る（§3）。
- 手順は人が行う。この repository の自動化（CI・agent）は、本番の DB にも本番の配備にも書き込まぬ。

## 1. 導入（家族の端末から使える配備）

1. **Supabase の project を作る。** 地域は、家族の居る場所に近いものを選ぶ。
2. **migration を当てる。** repository の根で、検証済みの commit を取り出した状態で行う。

   ```bash
   supabase link --project-ref <project-ref>
   supabase migration list --linked     # まだ当たっておらぬ版を確かめる
   supabase db push --dry-run           # 流れる版だけを表示する。seed や roles が混じれば止める
   supabase db push                     # 適用し、履歴も CLI が書く。SQL Editor に貼らぬ
   ```

3. **最初の運用者を決める。** 新しい利用者は、運用者の承認が無いと世帯を作れぬ。新しいインスタンスには、承認できる者がまだおらぬ。最初の利用者がログインした後に、[承認の手順](./runbooks/approvals.md) の「2.3 運用者の登録」の SQL で、自分を運用者として登録し、承認する。
4. **Next.js を配備する**（例：Vercel）。
   - **環境変数**：`env.example` の名前のとおりに入れる。必須は次の 4 つ。任意のもの（Google・Push・AI）は、使う時だけ入れる。
     - `NEXT_PUBLIC_SUPABASE_URL`
     - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
     - `SUPABASE_SERVICE_ROLE_KEY`
     - `NEXT_PUBLIC_APP_URL`
   - **region**：`vercel.json` は `hnd1`（東京）にしてある。Supabase の地域に合わせて変える。離れておると、毎回の往復が遅くなる。
   - **cron**：`vercel.json` の cron は、Google の同期を一日一回だけ走らせる。通知の cron は Supabase の pg_cron から呼ぶ（[通知 cron](./runbooks/notify-cron.md)）。
5. **任意の機能**
   - **Google**：Google Cloud で OAuth の client を作り、redirect の URI に `<NEXT_PUBLIC_APP_URL>/api/google/oauth/callback` を入れる。
     - **「テスト」の状態のままにせぬ。** 外部向けで「テスト」の状態の app は、カレンダーのような基本の範囲を超える権限だと、refresh token が 7 日で失効する。そのため日次の同期が止まる（[Google OAuth 2.0](https://developers.google.com/identity/protocols/oauth2)）。
     - 続けて使うには、公開の状態を「本番（In production）」にする。カレンダーの権限は Google の審査の対象になりうる。
     - Google Workspace の組織の中だけで使う場合は、組織の管理者が app を信頼済みにする道もある。
   - **Web Push**：VAPID の鍵の組を作って入れる。cron の秘密は、推測できぬ長い値にする。
   - **AI**：既定は OFF じゃ。有効にする時は [地域ニュース](./runbooks/regional-news.md) と [献立の AI 補助](./runbooks/meal-ai.md) を読む。

## 2. 更新（アップグレード）

1. `CHANGELOG.md` と、その版の PR の本文を読む。migration と、移行の順番の指示を確かめる。
2. バックアップを取る（§3）。
3. **DB を先に当てる**：`supabase migration list --linked` と `supabase db push --dry-run` で、流れる版がその版の migration「だけ」であることを確かめてから、`supabase db push` する。
4. **アプリを後に配備する**：新しいコードは、新しい列や関数を前提にすることが多いからじゃ。
   - 版によって順番が逆のこともある。PR に書かれた順番を優先する。
5. **戻し方**
   - アプリは、前の commit を配備し直せば戻る。
   - DB を戻す migration は用意しておらぬ。追加だけの migration なら、そのままで前のアプリが動くこともある。版ごとの注意を確かめる。

## 3. バックアップと復元

[バックアップと復元の手順](./runbooks/backup-restore.md) に従う。要点は次のとおり。

- **Supabase の自動バックアップ**：有無と保持の期間は、プランで変わる。使っておるプランで確かめる。
- **論理 dump**：運用者が取る。暗号化して、repository・CI・共有ドライブの外に置く。
- **復元の先**：cron・Push の鍵・Google の同期を止めてから入れる。古いデータに基づく通知が、本物の家族の端末へ届くのを防ぐためじゃ。

## 4. エクスポート（家族が自分で行える）

- **設定のエクスポート**：子どもの記録を、次の二つの形で書き出せる。
  - 小児科に見せる PDF
  - 機械で読める JSON
- **Google の連携**：設定から解除できる。Google の側でも、アカウントの「サードパーティのアクセス」から irori の権限を外せる。

## 5. 削除

**今のアプリには、退会や世帯を削除する画面は無い。** 次のとおりに行う。

| 消したいもの | 方法 |
|---|---|
| 記録・日記・予定の 1 件 | アプリの中で削除する。物理的に削除され、取り消しはバックアップからの復元しかない |
| Google の連携 | 設定から解除する。Google の側でもアクセスを外す |
| 通知 | 設定で OFF にし、端末の通知の許可も外す |
| 世帯ごと | 運用者が SQL で行う。`households` の行を消すと、紐づく行も CASCADE で消える。必ずバックアップの後に、対象の id を確かめてから行う |
| 利用者のアカウント | 運用者が、Supabase の dashboard の Authentication から消す。世帯に他の家族が残る場合は、先に世帯の扱いを決める |

アプリの中の退会と削除の画面は、今後の課題じゃ。
