#!/usr/bin/env node
/**
 * デモの静的な export（`demo/out`）を手元で配る小さな server。依存を足さず node だけで動く。
 *
 *   node scripts/demo/serve.mjs [--port 3100] [--dir demo/out] [--base-path /irori]
 *
 * - `127.0.0.1` だけで待つ（外の端末へは出さぬ）
 * - `x/` は `x/index.html`、無い path は `404.html`（GitHub Pages と同じ振る舞い）
 * - `--base-path` は `DEMO_BASE_PATH` で build した時に合わせる
 */
import { createReadStream } from "node:fs"
import { stat } from "node:fs/promises"
import { createServer } from "node:http"
import path from "node:path"

function argValue(name, fallback) {
  const index = process.argv.indexOf(name)
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback
}

const port = Number(argValue("--port", process.env.PORT ?? "3100"))
const root = path.resolve(argValue("--dir", "demo/out"))
const basePath = argValue("--base-path", process.env.DEMO_BASE_PATH ?? "").replace(/\/$/, "")

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".webmanifest": "application/manifest+json",
}

async function fileAt(urlPath) {
  const decoded = decodeURIComponent(urlPath)
  const target = path.resolve(root, `.${decoded}`)
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) return null
  for (const candidate of [target, path.join(target, "index.html"), `${target}.html`]) {
    try {
      const info = await stat(candidate)
      if (info.isFile()) return candidate
    } catch {
      // 次の候補へ
    }
  }
  return null
}

function send(res, status, file) {
  res.writeHead(status, {
    "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
    "Cache-Control": "no-store",
  })
  createReadStream(file).pipe(res)
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405).end()
    return
  }
  let pathname = url.pathname
  if (basePath) {
    if (pathname !== basePath && !pathname.startsWith(`${basePath}/`)) {
      res.writeHead(404).end()
      return
    }
    pathname = pathname.slice(basePath.length) || "/"
  }
  const file = await fileAt(pathname)
  if (file) {
    send(res, 200, file)
    return
  }
  const notFound = await fileAt("/404.html")
  if (notFound) send(res, 404, notFound)
  else res.writeHead(404).end()
})

server.listen(port, "127.0.0.1", () => {
  console.log(`demo: http://127.0.0.1:${port}${basePath}/  (${root})`)
})
