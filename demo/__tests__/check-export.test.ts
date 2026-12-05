import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterAll, describe, expect, it } from "vitest"

/**
 * `scripts/demo/check-export.mjs` の、GitHub Pages の前置き（`DEMO_BASE_PATH`）と外の site の点検が、
 * 落とすべき export で本当に落ちることを確かめる（陽性と陰性の対）。合成の HTML だけを使う。
 */

const script = path.join(__dirname, "..", "..", "scripts", "demo", "check-export.mjs")
const PAGES = [
  "index.html", "404.html", "baby/index.html", "calendar/index.html", "chores/index.html",
  "chores/cleaning/index.html", "chores/cleaning/status/index.html", "settings/index.html",
]
const made: string[] = []

function exportWith(html: string, extra: Record<string, string> = {}): string {
  const dir = mkdtempSync(path.join(tmpdir(), "demo-export-"))
  made.push(dir)
  for (const page of PAGES) {
    const file = path.join(dir, page)
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, html)
  }
  writeFileSync(path.join(dir, "third-party-licenses.txt"), "irori — MIT\n")
  mkdirSync(path.join(dir, "third-party-licenses"), { recursive: true })
  writeFileSync(path.join(dir, "third-party-licenses", "index.html"), "<pre>irori — MIT</pre>\n")
  for (const [name, text] of Object.entries(extra)) {
    mkdirSync(path.dirname(path.join(dir, name)), { recursive: true })
    writeFileSync(path.join(dir, name), text)
  }
  return dir
}

function check(dir: string, basePath: string) {
  return spawnSync(process.execPath, [script, "--dir", dir], { encoding: "utf8", env: { ...process.env, DEMO_BASE_PATH: basePath } })
}

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

describe("check-export: 前置きと外の site", () => {
  it("前置きの下・相対・data: だけを指す export は通る", () => {
    const html = '<link rel="stylesheet" href="/irori/_next/a.css"><script src="/irori/_next/b.js"></script><link rel="icon" href="data:,"><a href="./baby/">x</a><a href="#top">y</a>'
    const run = check(exportWith(html), "/irori")
    expect(run.stderr).toBe("")
    expect(run.status).toBe(0)
  })

  it("前置きの外を指す参照で落ちる（Pages では別の site か 404 になる）", () => {
    const run = check(exportWith('<script src="/_next/b.js"></script>'), "/irori")
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("前置き（/irori）の外を指す参照 /_next/b.js")
  })

  it("外の site を指す参照で落ちる（前置きが無くても）", () => {
    const run = check(exportWith('<link rel="stylesheet" href="https://fonts.example.test/x.css">'), "")
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("外を指す参照 https://fonts.example.test/x.css")
  })

  it("前置きが無い build では、/ の下を指す参照を許す", () => {
    expect(check(exportWith('<script src="/_next/b.js"></script>'), "").status).toBe(0)
  })
})

describe("check-export: 配らぬもの（告知・map・画像）", () => {
  it("第三者の告知が無い export は落ちる", () => {
    const dir = exportWith("<p>ok</p>")
    rmSync(path.join(dir, "third-party-licenses.txt"))
    const run = check(dir, "")
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("頁が無い: third-party-licenses.txt")
  })

  it("source map か、map を指す注記が残れば落ちる", () => {
    const run = check(exportWith("<p>ok</p>", { "_next/a.js.map": "{}", "_next/b.js": "x()\n//# sourceMappingURL=b.js.map" }), "")
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("配らぬ種類の file: _next/a.js.map")
    expect(run.stderr).toContain("source map を指す注記: _next/b.js")
  })

  it("画像やフォントの file が混ざれば落ちる（デモは架空のデータの画面だけを配る）", () => {
    const run = check(exportWith("<p>ok</p>", { "meals/dish.webp": "x", "fonts/a.woff2": "x" }), "")
    expect(run.status).toBe(1)
    expect(run.stderr).toContain("配らぬ種類の file: meals/dish.webp")
    expect(run.stderr).toContain("配らぬ種類の file: fonts/a.woff2")
  })
})
