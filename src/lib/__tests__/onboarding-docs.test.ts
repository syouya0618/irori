import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

/**
 * 初見の人の導入の文書（README の日英・CONTRIBUTING・env.example）が、実際の設定と食い違わぬか。
 *
 * 2026-12 まで README・CONTRIBUTING・env.example は `localhost:3000` を勧めておったが、手元の Supabase の
 * 認証（GoTrue）の site_url と E2E は `127.0.0.1:3000` じゃった。ログインのリンクは site_url へ戻るゆえ、
 * `localhost` で開くとログインが完了せぬ。正は設定の側（config.toml・playwright.config.ts・e2e-env.sh・
 * .nvmrc・package.json・e2e.yml）とし、文書がそれに合うことを確かめる。
 */

const root = path.join(__dirname, "..", "..", "..")
const read = (file: string) => readFileSync(path.join(root, file), "utf8")
const DOCS = ["README.md", "README.en.md", "CONTRIBUTING.md"] as const

/**
 * config.toml の `[section]` の直下の `key = value` を読む。値を正規表現へ埋め込まず、行を文字列のまま
 * 比べて取り出す（キー名・値に正規表現の特殊文字が入っても、意味が変わらぬように）。
 */
function tomlValue(text: string, section: string, key: string): string {
  const start = text.indexOf(`[${section}]`)
  expect(start, `[${section}] が config.toml に在る`).toBeGreaterThanOrEqual(0)
  const body = text.slice(start + section.length + 2).split(/^\[/m)[0]
  const line = body.split(/\r?\n/).find((candidate) => {
    const head = candidate.split("=")[0]
    return candidate.includes("=") && !candidate.startsWith(" ") && !candidate.startsWith("\t") && head.trim() === key
  })
  expect(line, `${section}.${key} が在る`).toBeDefined()
  const raw = line!.slice(line!.indexOf("=") + 1).trim()
  if (!raw.startsWith('"')) return raw
  const close = raw.indexOf('"', 1)
  expect(close, `${section}.${key} の引用が閉じておる`).toBeGreaterThan(0)
  return raw.slice(1, close)
}

/** env.example の `KEY=` で始まる行の全て（注記の `#` 行は含まぬ）。 */
function envAssignments(text: string, key: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.startsWith(`${key}=`))
}

const config = read("supabase/config.toml")
const siteUrl = tomlValue(config, "auth", "site_url")
const apiPort = tomlValue(config, "api", "port")
const mailPort = tomlValue(config, "inbucket", "port")
const dbPort = tomlValue(config, "db", "port")
const studioPort = tomlValue(config, "studio", "port")

describe("手元の origin", () => {
  it("GoTrue の site_url・E2E・env.example の既定が同じ 127.0.0.1:3000 じゃ", () => {
    expect(siteUrl).toBe("http://127.0.0.1:3000")
    expect(read("playwright.config.ts")).toContain(`baseURL: "${siteUrl}"`)
    expect(read("scripts/e2e-env.sh")).toContain(`NEXT_PUBLIC_APP_URL="${siteUrl}"`)
    // 正規表現を組まず、行をそのまま比べる。代入の行はちょうど 1 つで、値が site_url と一字一句同じ
    expect(envAssignments(read("env.example"), "NEXT_PUBLIC_APP_URL")).toEqual([`NEXT_PUBLIC_APP_URL=${siteUrl}`])
  })

  it.each(DOCS)("%s は localhost:3000 を勧めず、site_url を開く URL として示す", (doc) => {
    const text = read(doc)
    expect(text).not.toContain("localhost:3000")
    expect(text).toContain(siteUrl)
  })

  it("env.example は localhost:3000 を残さぬ（Google の戻り先も NEXT_PUBLIC_APP_URL から作る）", () => {
    expect(read("env.example")).not.toContain("localhost:3000")
  })
})

describe("導入の手順の版と port", () => {
  const nodeMajor = read(".nvmrc").trim()
  const pnpmVersion = /"packageManager":\s*"pnpm@([^"]+)"/.exec(read("package.json"))![1]
  const e2e = read(".github/workflows/e2e.yml")
  const cliVersion = /setup-cli@v1[\s\S]*?version:\s*([0-9.]+)/.exec(e2e)![1]
  const dbImage = /IRORI_DB_IMAGE_TAG:\s*"([^"]+)"/.exec(e2e)![1]

  it.each(["README.md", "README.en.md"] as const)("%s の最短手順は、CI と同じ版・手元の port を示す", (doc) => {
    const text = read(doc)
    expect(text).toContain(`Node.js ${nodeMajor}`)
    expect(text).toContain(`pnpm ${pnpmVersion}`)
    expect(text).toContain(`Supabase CLI ${cliVersion}`)
    expect(text).toContain(`printf '${dbImage}\\n' > supabase/.temp/postgres-version`)
    expect(text).toContain(`http://127.0.0.1:${apiPort}`)
    expect(text).toContain(`http://127.0.0.1:${mailPort}`)
    expect(text).toContain(`http://127.0.0.1:${studioPort}`)
    expect(text).toContain(`127.0.0.1:${dbPort}/postgres`)
    expect(text).toContain("docs/runbooks/approvals.md")
    expect(text).toContain("/setup")
  })

  it("CONTRIBUTING は同じ版と Mailpit の port を示す", () => {
    const text = read("CONTRIBUTING.md")
    expect(text).toContain(`pnpm ${pnpmVersion}`)
    expect(text).toContain(`Supabase CLI ${cliVersion}`)
    expect(text).toContain(`http://127.0.0.1:${mailPort}`)
  })
})
