#!/usr/bin/env node
/**
 * デモの静的な export（`demo/out`）に、本物の server・DB へつながるものが混ざっておらぬかを確かめる。
 *
 *   node scripts/demo/check-export.mjs [--dir demo/out]
 *
 * 落とすもの:
 * - Supabase の本物の client（REST・Auth・Realtime の path、client の印）と接続先の変数
 * - Server Action の参照（`createServerReference("<id>", …)` の呼び出し。React の runtime が持つ
 *   関数の定義そのものは数えぬ）
 * - 入口の頁の欠け
 * - HTML の参照（`src`・`href`）が、外の site か、前置き（`DEMO_BASE_PATH`。Pages では `/irori`）の外を指すこと
 *   （Pages では前置きの外は別の site か 404。外の site はデモが外へ出ることになる）
 * 差し替え（`demo/next.config.ts` の resolveAlias）が外れると、ここか build が落ちる。
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import path from "node:path"

const index = process.argv.indexOf("--dir")
const root = path.resolve(index !== -1 ? process.argv[index + 1] : "demo/out")
// build と同じ値を読む（package.json の demo:build は同じ環境で build とこの点検を続けて流す）
const basePath = (process.env.DEMO_BASE_PATH ?? "").trim().replace(/\/$/, "")

/** HTML の参照の問題。相対の参照・`data:`・頁の中の `#` は許す。 */
function referenceProblems(html, file) {
  const problems = []
  for (const match of html.matchAll(/\s(?:src|href)="([^"]*)"/g)) {
    const ref = match[1]
    if (ref === "" || ref.startsWith("#") || ref.startsWith("data:")) continue
    if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("//")) problems.push(`外を指す参照 ${ref}: ${file}`)
    else if (ref.startsWith("/") && !ref.startsWith(`${basePath}/`)) problems.push(`前置き（${basePath || "/"}）の外を指す参照 ${ref}: ${file}`)
  }
  return problems
}

const REQUIRED_PAGES = [
  "index.html",
  "404.html",
  "baby/index.html",
  "calendar/index.html",
  "chores/index.html",
  "chores/cleaning/index.html",
  "chores/cleaning/status/index.html",
  "settings/index.html",
  // 束ねた第三者のソフトウェアの告知（scripts/demo/write-licenses.mjs）。デモの中からは HTML を開く
  "third-party-licenses.txt",
  "third-party-licenses/index.html",
]

const FORBIDDEN = [
  { name: "Supabase の接続先", pattern: /\.supabase\.co\b/ },
  { name: "Supabase の REST の path", pattern: /\/rest\/v1\// },
  { name: "Supabase の Auth の path", pattern: /\/auth\/v1\// },
  { name: "Supabase の Realtime の path", pattern: /\/realtime\/v1\b/ },
  { name: "supabase-js の client の印", pattern: /supabase-js(?:-web)?\/\d/ },
  { name: "Supabase の接続先の変数", pattern: /NEXT_PUBLIC_SUPABASE_(?:URL|ANON_KEY)/ },
  { name: "Server Action の参照", pattern: /createServerReference\)?\(\s*["'][0-9a-f]{20,}["']/ },
]

function files(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...files(full))
    else if (/\.(js|html|txt|json|css)$/.test(name)) out.push(full)
  }
  return out
}

/** 配らぬもの：source map と、画像・フォント・動画（デモは架空のデータの画面だけを配る）。 */
function forbiddenFiles(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) out.push(...forbiddenFiles(full))
    else if (/\.(map|png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?|heic|woff2?|ttf|otf|mp4|webm|mov|pdf)$/i.test(name)) out.push(full)
  }
  return out
}

const failures = []
for (const file of forbiddenFiles(root)) failures.push(`配らぬ種類の file: ${path.relative(root, file)}`)
for (const page of REQUIRED_PAGES) {
  try {
    statSync(path.join(root, page))
  } catch {
    failures.push(`頁が無い: ${page}`)
  }
}

let scanned = 0
for (const file of files(root)) {
  scanned += 1
  const text = readFileSync(file, "utf8")
  for (const { name, pattern } of FORBIDDEN) {
    if (pattern.test(text)) failures.push(`${name}: ${path.relative(root, file)}`)
  }
  if (file.endsWith(".html")) failures.push(...referenceProblems(text, path.relative(root, file)))
  if (/\.(js|css)$/.test(file) && /sourceMappingURL=/.test(text)) failures.push(`source map を指す注記: ${path.relative(root, file)}`)
}

if (scanned === 0) failures.push(`走査する file が無い: ${root}`)

if (failures.length > 0) {
  console.error(`demo export check: ${failures.length} 件の問題`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(`demo export check: ok（${scanned} files、前置き ${basePath || "/"}）`)
