/**
 * E2E 認証ヘルパー（Mailpit 経由のマジックリンクログイン）
 *
 * ## なぜ admin.generateLink を使わないか（回帰防止メモ）
 *
 * `admin.auth.admin.generateLink({ type: "magiclink" })` は PKCE 非対応で、
 * action_link を踏むと GoTrue は implicit flow のフラグメント
 * (`#access_token=...`) を返す。本アプリの /auth/callback は `?code=` クエリ
 * しか処理しない（フラグメントはサーバーに届かない）ため、この経路では
 * 絶対にログインできない（調査済み・確定）。
 *
 * よって「実ログイン UI で signInWithOtp → Mailpit API でメール本文から
 * verify リンクを取得 → page.goto(リンク)」という実ユーザーと同一の経路を使う。
 * signInWithOtp が code_verifier を Cookie に保存し、/auth/callback?code= の
 * exchangeCodeForSession が同じブラウザコンテキストでそれを参照する。
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { expect, type Page } from "@playwright/test"
import { loadE2eEnv } from "./env"

const MAILPIT_URL = "http://127.0.0.1:54324"
const MAILPIT_POLL_INTERVAL_MS = 500
const MAILPIT_POLL_TIMEOUT_MS = 15_000
const FETCH_TIMEOUT_MS = 5_000

export interface E2eUser {
  id: string
  email: string
}

/**
 * Supabase error は plain object / message 非列挙の class で、
 * `String(err)` だと "[object Object]" に化けるため明示的にフィールドを抽出する。
 */
function formatSupabaseError(error: {
  message?: string
  code?: string
  details?: string
  hint?: string
  status?: number
} | null): string {
  if (!error) return "(no error object)"
  return JSON.stringify({
    message: error.message,
    code: error.code,
    details: error.details,
    hint: error.hint,
    status: error.status,
  })
}

let cachedAdminClient: SupabaseClient | null = null
const createdFixtureUsers = new Set<string>()

/** service_role キーで動く管理クライアント（RLS バイパス）。 */
export function adminClient(): SupabaseClient {
  if (cachedAdminClient) return cachedAdminClient

  const env = loadE2eEnv()
  const url = env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY

  if (!url || !serviceRoleKey) {
    throw new Error(
      ".env.e2e に NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY がありません。`pnpm e2e:env` を再実行してください。"
    )
  }

  if (url !== "http://127.0.0.1:54321") throw new Error("E2E admin operations require the disposable loopback Supabase stack")

  cachedAdminClient = createClient(url, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })
  return cachedAdminClient
}

/** worker ごと・実行ごとに一意なテスト用メールアドレス。 */
export function uniqueEmail(workerIndex: number): string {
  return `e2e-w${workerIndex}-${Date.now()}@example.com`
}

/**
 * auth.users を作る（handle_new_user トリガが profiles 行を生成する）。
 * `password` は、実 Auth（GoTrue）でサインインして利用者の JWT で PostgREST を叩く試験だけが渡す
 * （使い捨てのローカルスタック専用の合成値。保存も出力もせぬ）。
 */
async function createAuthUser(email: string, password?: string): Promise<string> {
  const admin = adminClient()

  const { data, error } = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    ...(password === undefined ? {} : { password }),
  })
  if (error || !data.user) {
    throw new Error(
      `createUser failed for ${email}: ${formatSupabaseError(error)}`
    )
  }
  createdFixtureUsers.add(data.user.id)
  return data.user.id
}

/**
 * 実 UI のサインアップ（初めての宛先へ magic link を送る）で GoTrue が作った利用者を、この worker の
 * 合成の fixture として後始末（cleanupUser）の対象にする。宛先は呼び出し側の一意な `@example.test` に限る。
 */
export async function adoptSignedUpUser(email: string): Promise<string> {
  if (!email.endsWith("@example.test")) throw new Error("adoptSignedUpUser accepts only synthetic @example.test addresses")
  const admin = adminClient()
  const perPage = 200
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage })
    if (error) throw new Error(`listUsers failed: ${formatSupabaseError(error)}`)
    const found = data.users.find((user) => user.email === email)
    if (found) {
      createdFixtureUsers.add(found.id)
      return found.id
    }
    if (data.users.length < perPage) break
  }
  throw new Error(`signed-up user not found for ${email}`)
}

/**
 * 承認済みユーザーを作成する。
 * handle_new_user トリガが profiles を is_approved=false で作るため、
 * service_role で is_approved=true に更新する（承認フローのバイパス）。
 */
export async function createApprovedUser(email: string): Promise<E2eUser> {
  const admin = adminClient()
  const userId = await createAuthUser(email)

  // .update() は 0 行更新でも error: null のため .select().single() で行数を検証する
  const { data: updated, error: updateError } = await admin
    .from("profiles")
    .update({ is_approved: true })
    .eq("id", userId)
    .select("id")
    .single()
  if (updateError || !updated) {
    throw new Error(
      `profiles approve failed for ${userId}: ${formatSupabaseError(updateError)}`
    )
  }

  return { id: userId, email }
}

/**
 * **未承認**ユーザーを作成する（承認ゲートの e2e 用）。
 *
 * createApprovedUser とは別 export にしている。boolean 引数で分岐させると
 * 既存の全 e2e が通る経路に手を入れることになり、基準値（13 passed）を
 * 壊すリスクを負うだけで得がない。
 *
 * profiles.is_approved の既定は false（20260408000002）で、承認は
 * create_household / approve_user の SECURITY DEFINER 経路でしか立たない。
 * ただし **「作った直後は未承認のはず」を仮定で済ませると、将来トリガや既定値が
 * 変わったときこのテストが無言で骨抜きになる**（未承認ユーザーが居ないまま
 * 「ゲートが効いた」と読める）。ゆえに行の実体を読んで fail-loud に固定する。
 */
export async function createUnapprovedUser(email: string): Promise<E2eUser> {
  const admin = adminClient()
  const userId = await createAuthUser(email)

  const { data: profile, error: profileError } = await admin
    .from("profiles")
    .select("is_approved")
    .eq("id", userId)
    .single()
  if (profileError || !profile) {
    throw new Error(
      `profiles lookup failed for ${userId}: ${formatSupabaseError(profileError)}`
    )
  }
  if (profile.is_approved !== false) {
    throw new Error(
      `新規ユーザー ${userId} の is_approved が false ではありません` +
        `（実測: ${JSON.stringify(profile.is_approved)}）。` +
        "承認ゲートの e2e が検証対象を失うため fail-loud で止めます。"
    )
  }

  return { id: userId, email }
}

/**
 * パスワードでサインインできる利用者を作る（承認は `approved` のときだけ service_role で立てる）。
 * 実 Auth → PostgREST → RPC を、Server Action を通さず利用者の JWT で直に叩く試験用
 * （`e2e/chores-rpc-auth.spec.ts`）。世帯は作らぬ — 世帯の作成・参加は試験側が利用者の RPC で行う。
 */
export async function createPasswordUser(
  email: string,
  password: string,
  options: { approved: boolean },
): Promise<E2eUser> {
  const admin = adminClient()
  const userId = await createAuthUser(email, password)
  if (options.approved) {
    const { data: updated, error: updateError } = await admin
      .from("profiles")
      .update({ is_approved: true })
      .eq("id", userId)
      .select("id")
      .single()
    if (updateError || !updated) {
      throw new Error(`profiles approve failed for ${userId}: ${formatSupabaseError(updateError)}`)
    }
  }
  return { id: userId, email }
}

/**
 * 利用者としてサインインした supabase-js クライアント（anon キー + 利用者のセッション）。
 * service_role へ切り替えず、RLS と RPC の認可をそのまま通る。`password` を渡さねば未ログインの anon。
 */
export async function userClient(email?: string, password?: string): Promise<SupabaseClient> {
  const env = loadE2eEnv()
  const url = env.NEXT_PUBLIC_SUPABASE_URL
  const anonKey = env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !anonKey) {
    throw new Error(".env.e2e に NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY がありません。`pnpm e2e:env` を再実行してください。")
  }
  if (url !== "http://127.0.0.1:54321") throw new Error("E2E user clients require the disposable loopback Supabase stack")
  const client = createClient(url, anonKey, { auth: { autoRefreshToken: false, persistSession: false } })
  if (email === undefined || password === undefined) return client
  const { data, error } = await client.auth.signInWithPassword({ email, password })
  if (error || !data.session) {
    throw new Error(`signInWithPassword failed for ${email}: ${formatSupabaseError(error)}`)
  }
  return client
}

/** Delete only users created by this worker, on the disposable loopback stack.
 * Fail teardown on an inconsistent cleanup; a green run must not hide orphan data.
 */
export async function cleanupUser(userId: string, householdId?: string): Promise<void> {
  if (!createdFixtureUsers.has(userId)) throw new Error("cleanup requires this worker's synthetic fixture user")
  const admin = adminClient()
  const checked = (operation: string, error: Parameters<typeof formatSupabaseError>[0]) => {
    if (error) throw new Error(`[e2e cleanup] ${operation}: ${formatSupabaseError(error)}`)
  }
  if (householdId) {
    const { data, error: ownerError } = await admin.from("profiles").select("household_id,role").eq("id", userId).single()
    checked("verify household owner", ownerError)
    if (data?.household_id !== householdId || data?.role !== "owner") throw new Error("cleanup cannot delete another fixture owner's household")
    for (const table of ["news_deliveries", "news_batches", "calendar_events", "medical_records", "custom_records", "custom_fields"] as const) {
      const { error } = await admin.from(table).delete().eq("household_id", householdId)
      checked(`scoped ${table} delete`, error)
    }
    const { error } = await admin.from("households").delete().eq("id", householdId)
    checked("household delete", error)
  }
  // A secondary family member is removed before the primary owner's fixture.
  // These NO ACTION FKs otherwise turn Auth deletion into an opaque HTTP 500.
  const { error: logError } = await admin.from("baby_logs").delete().eq("logged_by", userId)
  checked("user log delete", logError)
  const { error: inviteError } = await admin.from("invitations").update({ accepted_by: null }).eq("accepted_by", userId)
  checked("accepted invitation detach", inviteError)
  const { error } = await admin.auth.admin.deleteUser(userId)
  checked("Auth user delete", error)
  const { data: remaining, error: profileError } = await admin.from("profiles").select("id").eq("id", userId).maybeSingle()
  checked("profile cleanup verification", profileError)
  if (remaining) throw new Error("fixture profile remained after Auth deletion")
  createdFixtureUsers.delete(userId)
}

interface MailpitSearchMessage {
  ID: string
  Created: string
}

interface MailpitSearchResponse {
  messages: MailpitSearchMessage[]
}

interface MailpitMessageDetail {
  Text?: string
  HTML?: string
}

const VERIFY_LINK_PATTERN =
  /http:\/\/127\.0\.0\.1:54321\/auth\/v1\/verify\?[^\s"<\]]+/

async function fetchJson<T>(url: string): Promise<T> {
  // 外部 API 呼び出しのためタイムアウト必須
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`Mailpit API error: ${response.status} ${url}`)
  }
  return (await response.json()) as T
}

function extractVerifyLink(detail: MailpitMessageDetail): string | null {
  const fromText = detail.Text?.match(VERIFY_LINK_PATTERN)
  if (fromText) return fromText[0]

  // HTML パートでは & が &amp; にエスケープされているため戻してから抽出する
  const fromHtml = detail.HTML?.replace(/&amp;/g, "&").match(
    VERIFY_LINK_PATTERN
  )
  if (fromHtml) return fromHtml[0]

  return null
}

/**
 * Mailpit からマジックリンク（GoTrue verify URL）を取得する。
 * sentAfterMs 以前の古いメールは無視し、500ms 間隔で最大 15 秒ポーリングする。
 */
export async function fetchMagicLink(
  email: string,
  sentAfterMs: number
): Promise<string> {
  const query = encodeURIComponent(`to:"${email}"`)
  const searchUrl = `${MAILPIT_URL}/api/v1/search?query=${query}`
  const deadline = Date.now() + MAILPIT_POLL_TIMEOUT_MS

  // Mailpit 側のタイムスタンプ丸め誤差を吸収する小さなマージン
  const createdAfterMs = sentAfterMs - 2_000

  while (Date.now() < deadline) {
    const result = await fetchJson<MailpitSearchResponse>(searchUrl)
    // Mailpit 公式 doc は検索結果の sort 順を保証していないため、
    // 「先頭 = 最新」を仮定せず Created 降順に明示 sort してから先頭を取る
    const latest = [...(result.messages ?? [])].sort(
      (a, b) => new Date(b.Created).getTime() - new Date(a.Created).getTime()
    )[0]

    if (latest && new Date(latest.Created).getTime() >= createdAfterMs) {
      const detail = await fetchJson<MailpitMessageDetail>(
        `${MAILPIT_URL}/api/v1/message/${latest.ID}`
      )
      const link = extractVerifyLink(detail)
      if (link) return link
    }

    await new Promise((resolve) =>
      setTimeout(resolve, MAILPIT_POLL_INTERVAL_MS)
    )
  }

  throw new Error(
    `Magic link mail for ${email} not found in Mailpit within ${MAILPIT_POLL_TIMEOUT_MS}ms (${searchUrl})`
  )
}

/**
 * 実ログイン UI からマジックリンクログインを行う。
 * /login → メール送信 → Mailpit からリンク取得 → リンクへ遷移（/auth/callback?code= 経由）。
 */
export async function loginViaMagicLink(
  page: Page,
  email: string
): Promise<void> {
  await page.goto("/login")
  await page.getByLabel("メールアドレス").fill(email)
  await expect(page.getByLabel("メールアドレス")).toHaveValue(email)

  const sentAtMs = Date.now()
  await page.getByRole("button", { name: "マジックリンクを送信" }).click()
  await expect(
    // 2026-10-27 E3: 「受け付けた」ことだけを言う見出しへ（配達は端末から確かめられぬ）
    page.getByRole("heading", { name: "ログインリンクを送りました" })
  ).toBeVisible()

  const link = await fetchMagicLink(email, sentAtMs)
  await page.goto(link)

  // issue #16 修正済み: callback の origin は getAppOrigin（NEXT_PUBLIC_APP_URL
  // 優先、e2e build では http://127.0.0.1:3000）で解決されるため、Location は
  // 127.0.0.1 を維持する。Next.js には NextRequest の loopback host を
  // localhost に正規化する仕様 (next/dist/server/web/next-url.js の
  // REGEX_LOCALHOST_HOSTNAME) があり、localhost への回帰をここで機械検証する。
  await expect(page).toHaveURL(/^http:\/\/127\.0\.0\.1:3000\//)
  // 防御として残置: 仕様変更等で origin が揺れても baseURL へ冪等に帰還する。
  await page.goto("/")
}
