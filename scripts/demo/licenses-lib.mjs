/**
 * デモの書き出しに束ねた第三者の package を、source map の `sources` から数える（write-licenses.mjs が使う）。
 * 純粋な関数だけを置く（demo/__tests__/licenses.test.ts が確かめる）。
 */

/** 束ねてよい license（SPDX）。これ以外の package がデモに入れば、build を落とす。 */
export const ALLOWED_LICENSES = new Set([
  "MIT", "ISC", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "0BSD", "MIT-0", "BlueOak-1.0.0", "CC0-1.0", "Unlicense", "Zlib",
  "(MIT AND Zlib)", "(MIT OR Apache-2.0)", "(Apache-2.0 OR MIT)",
])

/**
 * source の path から、それが属する package の置き場所（repository の根からの相対）を取り出す。
 * pnpm の配置（node_modules/.pnpm/<name>@<ver>/node_modules/<name>/…）でも、素の node_modules でも、
 * 最も内側の `node_modules/<name>` を採る。package の外（irori の src・demo）は null。
 */
export function packageDirOf(source) {
  const text = String(source).replace(/^turbopack:\/\/\/\[project\]\//, "").replace(/^webpack:\/\/\/?/, "").replace(/\?.*$/, "")
  const marker = "node_modules/"
  const at = text.lastIndexOf(marker)
  if (at < 0) return null
  const rest = text.slice(at + marker.length)
  const parts = rest.split("/")
  if (parts[0] === ".pnpm" || parts[0] === "") return null
  const nameParts = parts[0].startsWith("@") ? parts.slice(0, 2) : parts.slice(0, 1)
  if (nameParts.length === 0 || nameParts.some((part) => !part)) return null
  return text.slice(0, at + marker.length) + nameParts.join("/")
}

/**
 * source が属しうる package の置き場所の候補（実在する方を呼び出し側が選ぶ）。
 * 1. 最も内側の `node_modules/<name>`
 * 2. pnpm の置き場所の名前（`.pnpm/<name>@<ver>…`、scope は `+`）から引いた `node_modules/<name>`
 *    （package が自分の source map で、包みの外の path（例 lucide-react の `shared/src`）を指す時に要る）
 */
export function packageCandidatesOf(source) {
  const candidates = []
  const inner = packageDirOf(source)
  if (inner) candidates.push(inner)
  const text = String(source).replace(/^turbopack:\/\/\/\[project\]\//, "").replace(/\?.*$/, "")
  const pnpm = /^(.*?node_modules\/\.pnpm\/)([^/]+)\/node_modules\//.exec(text)
  if (pnpm) {
    const segment = pnpm[2]
    const name = segment.startsWith("@") ? segment.slice(0, segment.indexOf("@", 1)).replace("+", "/") : segment.slice(0, segment.indexOf("@"))
    if (name) {
      const dir = `${pnpm[1]}${segment}/node_modules/${name}`
      if (!candidates.includes(dir)) candidates.push(dir)
    }
  }
  return candidates
}

/** source を repository の根からの相対の path にする。 */
export function sourcePathOf(source) {
  return String(source).replace(/^turbopack:\/\/\/\[project\]\//, "").replace(/^webpack:\/\/\/?/, "").replace(/\?.*$/, "")
}

/**
 * map の sources の一覧から、束ねた package の置き場所の集合を作る。`resolve(source, candidates)` は、
 * 実在する置き場所（包みの中に抱えた別の package、例 next/dist/compiled/react なら、その置き場所）を返す。
 */
export function bundledPackageDirs(sourceLists, resolve = (_source, candidates) => candidates[0] ?? null) {
  const dirs = new Set()
  const unresolved = new Set()
  for (const sources of sourceLists) for (const source of sources ?? []) {
    const candidates = packageCandidatesOf(source)
    if (candidates.length === 0) continue
    const dir = resolve(source, candidates)
    if (dir) dirs.add(dir)
    else unresolved.add(candidates[0])
  }
  return { dirs: [...dirs].sort(), unresolved: [...unresolved].sort() }
}

/** package の license の欄（文字列・{type}・古い licenses の配列）を、一つの文字列にする。 */
export function licenseOf(pkg) {
  if (typeof pkg?.license === "string") return pkg.license.trim()
  if (pkg?.license && typeof pkg.license.type === "string") return pkg.license.type.trim()
  if (Array.isArray(pkg?.licenses)) return pkg.licenses.map((item) => item?.type ?? item).filter(Boolean).join(" OR ")
  return ""
}

/**
 * license の欄を持たぬ package（next が抱える react-builtin 等）の license を、全文から読む。
 * MIT の定型の文面である時だけ "MIT" を返す。他は空（＝許さず、build を落とす）。
 */
export function licenseFromText(text) {
  return /^\s*(The )?MIT License\b/i.test(text) && /Permission is hereby granted, free of charge/.test(text) ? "MIT" : ""
}

/** license の全文として読む file（大文字小文字を問わぬ）。 */
export function isLicenseFile(name) {
  return /^(licen[cs]e|copying|notice)(\.|-|$)/i.test(name)
}
