import { expect, test as base, type Page } from "@playwright/test"

/**
 * デモの e2e の共通の守り。どの試験でも、次のどれかが一つでも起きれば落とす:
 * - 配っておる origin の外への request（デモは外へ出ぬ）
 * - `/api/` への request（デモは server を持たぬ。答えは browser の中の `demo-api.ts`）
 * - console の error・捕まらなかった例外（`demo-api.ts` も偽の client も、扱わぬものは console.error で残す）
 *
 * 時刻は JST の昼に止める（`page.clock`）。合成データは開いた日を「今日」として組むゆえ、
 * 日付の変わり目で試験が揺れぬようにする。
 */

export const FIXED_NOW = new Date("2026-12-04T12:00:00+09:00")

export const test = base.extend<{ guarded: Page }>({
  guarded: async ({ page, baseURL }, use) => {
    const origin = new URL(baseURL!).origin
    const problems: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (url.protocol === "data:" || url.protocol === "blob:") return
      if (url.origin !== origin) problems.push(`外への request: ${request.url()}`)
      else if (url.pathname.startsWith("/api/")) problems.push(`API への request: ${request.url()}`)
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

/** デモの店（localStorage）を読む。 */
export async function readStore(page: Page): Promise<{ tables: Record<string, Array<Record<string, unknown>>> }> {
  return page.evaluate(() => JSON.parse(localStorage.getItem("irori-demo:v1") ?? "null"))
}
