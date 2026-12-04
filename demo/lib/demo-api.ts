import { DEMO_HOUSEHOLD_ID } from "./demo-ids"
import { readDemoTable } from "./demo-store"

/**
 * 本物の画面が直に叩く API の、browser の中の代わり。
 *
 * 本物の component は次の 2 つを `fetch` で読む（action とは別の道）:
 * - `GET /api/version` … server の時計の見本・届くかの確かめ（`server-clock.ts`・`refresh-gate.ts`）
 * - `GET /api/baby-logs/lookup` … 結果の分からぬ保存の照合（`baby-log-lookup-client.ts`）
 *
 * デモは server を持たぬゆえ、同じ origin の `/api/` への fetch をここで受けて、店から答える。
 * 網へは出さぬ。上の 2 つ以外の `/api/` は 503 で断り、`console.error` に残す（e2e は console の
 * error で落ちる = デモが知らぬ API を新しく叩き始めたら CI が気づく）。
 */

const DEMO_RELEASE_NAME = "デモ"

type FetchArgs = Parameters<typeof fetch>

let installed = false

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  })
}

/** 同じ origin の `/api/…` なら、basePath を除いた path を返す。それ以外は null。 */
function apiPathOf(input: FetchArgs[0], basePath: string): URL | null {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
  let url: URL
  try {
    url = new URL(raw, window.location.href)
  } catch {
    return null
  }
  if (url.origin !== window.location.origin) return null
  const path = basePath && url.pathname.startsWith(`${basePath}/`) ? url.pathname.slice(basePath.length) : url.pathname
  if (!path.startsWith("/api/")) return null
  url.pathname = path
  return url
}

function answer(url: URL): Response {
  if (url.pathname === "/api/version") {
    return json({ buildId: "demo", releaseName: DEMO_RELEASE_NAME, serverTime: Date.now() })
  }
  if (url.pathname === "/api/baby-logs/lookup") {
    const ids = new Set(url.searchParams.getAll("id"))
    const logs = readDemoTable("baby_logs").filter(
      (row) => row.household_id === DEMO_HOUSEHOLD_ID && typeof row.id === "string" && ids.has(row.id),
    )
    return json({ logs })
  }
  console.error("[demo] デモでは扱わぬ API が呼ばれた", { path: url.pathname })
  return json({ error: "デモでは使えません" }, 503)
}

/** 一度だけ `window.fetch` を包む。`/api/` 以外はそのまま元の fetch へ渡す。 */
export function installDemoApi(basePath: string): void {
  if (installed || typeof window === "undefined") return
  installed = true
  const original = window.fetch.bind(window)
  window.fetch = async (...args: FetchArgs) => {
    const url = apiPathOf(args[0], basePath)
    if (!url) return original(...args)
    const signal = args[1]?.signal
    if (signal?.aborted) throw new DOMException("The operation was aborted.", "AbortError")
    return answer(url)
  }
}
