import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { DEMO_ALIASES } from "../next.config"

/**
 * デモの差し替え（`demo/next.config.ts` の resolveAlias）の契約。
 *
 * - 差し替える本物の module が在ること（綴りが変われば差し替えが外れる。外れた時は static export が
 *   Server Action を拒んで build が落ちるが、ここで先に名指しする）
 * - 偽物が、本物の module の関数と同じ名前を全て export すること（型は各偽物の `typeof Real.…` が見る。
 *   ここは「本物に関数が増えたのに偽物に無い」を拾う）
 * - 本物の `src/` が `demo/` を import しておらぬこと（本番の build にデモが混ざらぬ）
 */

const root = path.join(__dirname, "..", "..")
const demoDir = path.join(root, "demo")

function realFileOf(alias: string): string | null {
  const base = path.join(root, "src", alias.replace(/^@\//, ""))
  for (const candidate of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** 本物の module が実行時に export する関数・定数の名前（型・interface は除く）。 */
function runtimeExportNames(file: string): string[] {
  const source = readFileSync(file, "utf8")
  const names = new Set<string>()
  for (const match of source.matchAll(/^export\s+(?:async\s+)?(?:function|const|let)\s+([A-Za-z0-9_$]+)/gm)) {
    names.add(match[1])
  }
  return [...names].sort()
}

describe("デモの差し替えの一覧", () => {
  const entries = Object.entries(DEMO_ALIASES)

  it("一覧は空でない", () => {
    expect(entries.length).toBeGreaterThan(0)
  })

  it.each(entries)("%s の本物と偽物が在る", (alias, target) => {
    expect(realFileOf(alias), `本物の module が見つからぬ: ${alias}`).not.toBeNull()
    expect(existsSync(path.join(demoDir, target)), `偽物が見つからぬ: ${target}`).toBe(true)
  })

  it.each(entries)("%s の偽物は本物の関数を全て export する", async (alias, target) => {
    const real = realFileOf(alias)!
    const fake = (await import(path.join(demoDir, target))) as Record<string, unknown>
    const missing = runtimeExportNames(real).filter((name) => !(name in fake))
    expect(missing, `${target} に無い export`).toEqual([])
  })

  it("Server Action の module（\"use server\"）を差し替える時は、その export が全て関数", async () => {
    for (const [alias, target] of entries) {
      const real = realFileOf(alias)!
      if (!/^\s*["']use server["']/.test(readFileSync(real, "utf8"))) continue
      const fake = (await import(path.join(demoDir, target))) as Record<string, unknown>
      for (const name of runtimeExportNames(real)) {
        expect(typeof fake[name], `${target} の ${name}`).toBe("function")
      }
    }
  })
})

function sourceFiles(dir: string): string[] {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full))
    else if (/\.(ts|tsx|mts)$/.test(name)) out.push(full)
  }
  return out
}

describe("本番の code とデモの分離", () => {
  it("src/ は demo/ を import せぬ", () => {
    const offenders = sourceFiles(path.join(root, "src")).filter((file) =>
      /from\s+["'][^"']*\/demo\/|import\(\s*["'][^"']*\/demo\//.test(readFileSync(file, "utf8")),
    )
    expect(offenders.map((file) => path.relative(root, file))).toEqual([])
  })

  it("本番の next.config はデモの差し替えを持たぬ", () => {
    const config = readFileSync(path.join(root, "next.config.ts"), "utf8")
    expect(config).not.toMatch(/resolveAlias|demo\//)
  })
})
