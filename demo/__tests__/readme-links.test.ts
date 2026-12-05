import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

/**
 * 初見の人が最初に読む文書の、repository の中を指すリンクが切れておらぬか。
 * Markdown の `](…)` に加え、HTML の `src="…"`・`href="…"`（README の画面写真は幅を決めるため `<img>` で書く）も照らす。
 * 外の URL は確かめぬ（CI から外の網へ出ぬ）。見出しへの `#…` は、同じ file か指す先の Markdown の
 * 見出しから GitHub と同じ規則で作った slug と照らす。
 */

const root = path.join(__dirname, "..", "..")

const DOCS = [
  "README.md",
  "README.en.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "docs/operations.md",
  "docs/operations.en.md",
  "docs/oss/demo-feasibility.md",
  "docs/images/readme/README.md",
  ".github/PULL_REQUEST_TEMPLATE.md",
]

/** GitHub の見出しの slug（小文字・記号を除く・空白は -）。 */
function slugOf(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-")
}

function headingSlugs(file: string): Set<string> {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "")
  const slugs = new Set<string>()
  const seen = new Map<string, number>()
  for (const match of text.matchAll(/^#{1,6}\s+(.+)$/gm)) {
    const base = slugOf(match[1].replace(/`/g, ""))
    const count = seen.get(base) ?? 0
    seen.set(base, count + 1)
    slugs.add(count === 0 ? base : `${base}-${count}`)
  }
  return slugs
}

function relativeLinks(file: string): string[] {
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "")
  const links: string[] = []
  const targets = [
    ...[...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]),
    ...[...text.matchAll(/\s(?:src|href)="([^"]+)"/g)].map((match) => match[1]),
  ]
  for (const target of targets) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue // http(s):・mailto: 等
    links.push(target)
  }
  return links
}

describe.each(DOCS)("%s のリンク", (doc) => {
  const file = path.join(root, doc)

  it("文書が在る", () => {
    expect(existsSync(file)).toBe(true)
  })

  it("repository の中を指すリンクと見出しの slug が切れておらぬ", () => {
    const broken: string[] = []
    for (const link of relativeLinks(file)) {
      const [target, anchor] = link.split("#")
      const resolved = target === "" ? file : path.resolve(path.dirname(file), decodeURIComponent(target))
      if (!existsSync(resolved)) {
        broken.push(`${link}（file が無い）`)
        continue
      }
      if (anchor && resolved.endsWith(".md") && !headingSlugs(resolved).has(decodeURIComponent(anchor))) {
        broken.push(`${link}（見出しが無い）`)
      }
    }
    expect(broken).toEqual([])
  })
})

describe("README の先頭のデモ", () => {
  it.each(["README.md", "README.en.md"])("%s は手元でデモを動かす command を載せる", (doc) => {
    const text = readFileSync(path.join(root, doc), "utf8")
    expect(text).toContain("pnpm demo:build")
    expect(text).toContain("pnpm demo:serve")
  })
})
