import { expect, test as base, type Page } from "@playwright/test"

/**
 * デモの e2e の共通の守り。どの試験でも、次のどれかが一つでも起きれば落とす:
 * - 配っておる origin の外への request（デモは外へ出ぬ）
 * - 前置き（`DEMO_BASE_PATH`、Pages では `/irori`）の外への request。Pages では、そこは別の site か 404 じゃ
 * - `/api/` への request（デモは server を持たぬ。答えは browser の中の `demo-api.ts`）
 * - console の error・捕まらなかった例外（`demo-api.ts` も偽の client も、扱わぬものは console.error で残す）
 *
 * 時刻は JST の昼に止める（`page.clock`）。合成データは開いた日を「今日」として組むゆえ、
 * 日付の変わり目で試験が揺れぬようにする。
 */

export const FIXED_NOW = new Date("2026-12-04T12:00:00+09:00")
/** playwright.demo.config.ts と同じ前置き。空なら `/` の下で配っておる。 */
export const BASE_PATH = (process.env.DEMO_BASE_PATH ?? "").trim().replace(/\/$/, "")

/** 守りの判定（試験の外からも同じ判定を使えるよう、純粋な関数にしておく）。 */
export function requestProblem(raw: string, origin: string): string | null {
  const url = new URL(raw)
  if (url.protocol === "data:" || url.protocol === "blob:") return null
  if (url.origin !== origin) return `外への request: ${raw}`
  if (!url.pathname.startsWith(`${BASE_PATH}/`)) return `前置き（${BASE_PATH || "/"}）の外への request: ${raw}`
  if (url.pathname.startsWith(`${BASE_PATH}/api/`) || url.pathname.startsWith("/api/")) return `API への request: ${raw}`
  return null
}

export const test = base.extend<{ guarded: Page }>({
  guarded: async ({ page, baseURL }, use) => {
    const origin = new URL(baseURL!).origin
    const problems: string[] = []
    page.on("request", (request) => {
      const problem = requestProblem(request.url(), origin)
      if (problem) problems.push(problem)
    })
    page.on("console", (message) => {
      if (message.type() === "error") problems.push(`console.error: ${message.text()}`)
    })
    page.on("pageerror", (error) => problems.push(`例外: ${error.message}`))
    await page.clock.install({ time: FIXED_NOW })
    await use(page)
    expect(problems, "デモが外・API へ出たか、error を出した").toEqual([])
  },
})

export { expect }

type DemoStore = { seededAt: string; tables: Record<string, Array<Record<string, unknown>>> }

/** デモの店（localStorage）を読む。無ければ null。 */
export async function readStore(page: Page): Promise<DemoStore> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("irori-demo:v1") ?? "null"))
}

/**
 * 保存された店を読む。店は、画面が最初に描かれる時（demo-store.ts の getDemoState）に合成データを作って
 * 保存する。静的な HTML は「読み込んでいます」だけで、開いた直後（load の直後）はまだ描画の前のことがある
 * （CPU を 20 倍遅くすると 5 回中 5 回 null。CI の d36c1840 でも null で落ちた）。ゆえに、在ることを待ってから読む。
 */
export async function persistedStore(page: Page): Promise<DemoStore> {
  await expect.poll(async () => (await readStore(page)) !== null, { message: "デモの店が localStorage に保存される" }).toBe(true)
  return readStore(page)
}
