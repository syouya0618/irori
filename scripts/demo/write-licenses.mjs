#!/usr/bin/env node
/**
 * デモの書き出し（`demo/out`）に、束ねた第三者のソフトウェアの license の全文と著作権表示を添える。
 *
 *   node scripts/demo/write-licenses.mjs [--dir demo/out]
 *
 * 1. `demo/next.config.ts` の productionBrowserSourceMaps で出た map の `sources` から、実際に JS へ
 *    束ねた package を数える（推測の一覧ではない）
 * 2. 各 package の package.json（名前・版・license・著者・置き場所）と license の file を読み、
 *    `third-party-licenses.txt` に、irori 自身の MIT と合わせて全文で書く
 * 3. license が ALLOWED_LICENSES の外、または license の全文が無い package があれば、書かずに落とす
 * 4. map と、map を指す `sourceMappingURL` の注記を消す（map は配らぬ。数えるためだけに作る）
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { ALLOWED_LICENSES, bundledPackageDirs, isLicenseFile, licenseFromText, licenseOf, sourcePathOf } from "./licenses-lib.mjs"

const index = process.argv.indexOf("--dir")
const out = path.resolve(index !== -1 ? process.argv[index + 1] : "demo/out")
const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..", "..")

function walk(dir) {
  const files = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) files.push(...walk(full))
    else files.push(full)
  }
  return files
}

const all = walk(out)
const maps = all.filter((file) => file.endsWith(".map"))
if (maps.length === 0) {
  console.error("write-licenses: source map が無い（demo/next.config.ts の productionBrowserSourceMaps を確かめる）")
  process.exit(1)
}
/** 名前を持つ package.json か。dist の中の {"type":"module"} だけの file は package と数えぬ。 */
function namedPackage(dir) {
  const file = path.join(repo, dir, "package.json")
  if (!existsSync(file)) return false
  try {
    return typeof JSON.parse(readFileSync(file, "utf8")).name === "string"
  } catch {
    return false
  }
}

/** dir を抱える外側の package（例 next/dist/compiled/react なら next）の名前と版。 */
function enclosingPackage(dir) {
  const at = dir.lastIndexOf("node_modules/")
  const rest = dir.slice(at + "node_modules/".length).split("/")
  const root = dir.slice(0, at + "node_modules/".length) + (rest[0].startsWith("@") ? rest.slice(0, 2) : rest.slice(0, 1)).join("/")
  if (root === dir) return null
  const pkg = JSON.parse(readFileSync(path.join(repo, root, "package.json"), "utf8"))
  return `${pkg.name} ${pkg.version}`
}

/**
 * 実在する候補の中で、source の file から上へ辿って最も近い、名前と版を持つ package を採る。
 * 包みの中に抱えた別の package（next が抱える react・react-dom・scheduler 等）は、その package として数える。
 */
function resolvePackage(source, candidates) {
  const file = sourcePathOf(source)
  for (const root of candidates) {
    if (!namedPackage(root)) continue
    if (file.startsWith(`${root}/`)) {
      for (let dir = path.posix.dirname(file); dir.length > root.length; dir = path.posix.dirname(dir)) {
        if (namedPackage(dir)) return dir
      }
    }
    return root
  }
  return null
}

const { dirs, unresolved } = bundledPackageDirs(maps.map((file) => JSON.parse(readFileSync(file, "utf8")).sources), resolvePackage)

const failures = unresolved.map((dir) => `束ねた source の package を特定できぬ: ${dir}`)
const entries = []
for (const dir of dirs) {
  const full = path.join(repo, dir)
  let pkg
  try {
    pkg = JSON.parse(readFileSync(path.join(full, "package.json"), "utf8"))
  } catch {
    failures.push(`package.json を読めぬ: ${dir}`)
    continue
  }
  const texts = readdirSync(full).filter(isLicenseFile).sort().map((name) => ({ name, text: readFileSync(path.join(full, name), "utf8").trim() }))
  const version = typeof pkg.version === "string" ? pkg.version : `(${enclosingPackage(dir) ?? "版の記載なし"} に同梱)`
  // license の欄が無い時だけ、全文が MIT の定型である場合に限って MIT と読む
  const license = licenseOf(pkg) || (texts.length === 1 ? licenseFromText(texts[0].text) : "")
  if (!ALLOWED_LICENSES.has(license)) failures.push(`許しておらぬ license「${license || "（無し）"}」: ${pkg.name} ${version}`)
  if (texts.length === 0) failures.push(`license の全文の file が無い: ${pkg.name} ${version}`)
  const author = typeof pkg.author === "string" ? pkg.author : pkg.author?.name
  const where = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url ?? pkg.homepage ?? ""
  entries.push({ name: pkg.name, version, license, author, where, texts })
}

if (failures.length > 0) {
  console.error(`write-licenses: ${failures.length} 件の問題（告知を書かずに止める）`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}

const rule = "=".repeat(72)
const lines = [
  "うちのログ（irori）操作できるデモ — 使っているソフトウェアの license",
  "Uchi no Log (irori) interactive demo — licenses of the software it ships",
  "",
  "このデモの JavaScript には、irori 自身のコードと、次の第三者のソフトウェアが含まれます。",
  "各々の著作権表示と license の全文を、package に含まれる file のまま載せます。",
  "This demo's JavaScript contains irori's own code and the third-party software listed below,",
  "each with its copyright notice and full license text as shipped in the package.",
  "",
  `第三者の package: ${entries.length}（build の時に、source map から実際に束ねたものを数えた）`,
  "フォントと画像は配っていません。 / No fonts or images are served.",
  "",
  rule,
  "irori — MIT",
  rule,
  readFileSync(path.join(repo, "LICENSE"), "utf8").trim(),
]
for (const entry of entries) {
  lines.push("", rule, `${entry.name} ${entry.version} — ${entry.license}`)
  if (entry.author) lines.push(`author: ${entry.author}`)
  if (entry.where) lines.push(`source: ${entry.where}`)
  lines.push(rule)
  for (const { name, text } of entry.texts) lines.push(`--- ${name} ---`, text, "")
}
const notice = lines.join("\n") + "\n"
writeFileSync(path.join(out, "third-party-licenses.txt"), notice)
// デモの中から開く頁。平文の file を直に開くと browser が site の根の favicon を取りに行き 404 を出すゆえ、
// 空の icon を持つ HTML に同じ全文を載せる（外の site も前置きの外も指さぬ。check-export が確かめる）
const escaped = notice.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
mkdirSync(path.join(out, "third-party-licenses"), { recursive: true })
writeFileSync(path.join(out, "third-party-licenses", "index.html"), [
  "<!doctype html>",
  '<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">',
  '<meta name="robots" content="noindex, nofollow"><link rel="icon" href="data:,">',
  "<title>使っているソフトウェアのライセンス（うちのログのデモ）</title></head>",
  '<body><main><h1 style="font-size:1rem">使っているソフトウェアのライセンス</h1>',
  `<pre style="white-space:pre-wrap;word-break:break-word;font-size:0.8rem">${escaped}</pre></main></body></html>`,
  "",
].join("\n"))

// map は配らぬ。消した map を指す注記も消す（開発者の道具が 404 を取りに行かぬように）
for (const file of maps) rmSync(file)
for (const file of all.filter((item) => item.endsWith(".js") || item.endsWith(".css"))) {
  const text = readFileSync(file, "utf8")
  const stripped = text.replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, "\n").replace(/\n?\/\*# sourceMappingURL=[^\s*]+\s*\*\/\s*$/, "\n")
  if (stripped !== text) writeFileSync(file, stripped)
}
console.log(`write-licenses: ${entries.length} 個の package の告知を書き、map ${maps.length} 個を消した`)
