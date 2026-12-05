import path from "node:path"
import type { NextConfig } from "next"

/**
 * 操作できるデモ（静的な export）。本物の `src/` の component を、そのまま描く。
 *
 * 本物と違うのは、次の module を build の時だけ偽物へ差し替える所じゃ（`turbopack.resolveAlias`）:
 * - Server Action の module → `demo/fakes/*-actions.ts`（店へ書く。型は本物と同じ）
 * - browser の Supabase client → `demo/fakes/supabase-client.ts`（店を読むだけ）
 *
 * 本物の画面は action を `@/app/(main)/…/actions` の綴りで import する（相対の綴りは使っておらぬ）。
 * その綴りが変わると差し替えが外れ、本物の Server Action が static export で build を落とす
 * （＝気づかずに本番の action が混ざることはない）。差し替えの一覧と本物の export の一致は
 * `demo/__tests__/fake-contract.test.ts` が確かめる。
 *
 * server も DB も持たぬ。`basePath` は公開の置き場所（GitHub Pages の `/<repo>` 等）に合わせて
 * `DEMO_BASE_PATH` で渡す（既定は空）。
 */

const repoRoot = path.join(__dirname, "..")
const basePath = (process.env.DEMO_BASE_PATH ?? "").trim().replace(/\/$/, "")
/**
 * 配ったデモがどの commit かの印（`<meta name="irori-demo-commit">`）。CI の `GITHUB_SHA` を使い、
 * 手元の build では "local"。ci.yml の demo-pages は、配った後に匿名で開いてこの印を確かめる。
 */
const githubSha = process.env.GITHUB_SHA?.trim() ?? ""
const commit = /^[0-9a-f]{40}$/.test(githubSha) ? githubSha : "local"

export const DEMO_ALIASES: Record<string, string> = {
  "@/app/(main)/baby/actions": "./fakes/baby-actions.ts",
  "@/app/(main)/calendar/actions": "./fakes/calendar-actions.ts",
  "@/app/(main)/chores/cleaning/actions": "./fakes/cleaning-actions.ts",
  "@/app/(main)/chores/garbage/actions": "./fakes/garbage-actions.ts",
  "@/lib/supabase/client": "./fakes/supabase-client.ts",
  // 購読の異常を Server Action で server へ送る module（`realtime-anomaly-action.ts`）を引き込むゆえ
  "@/lib/supabase/realtime-log": "./fakes/realtime-log.ts",
}

const nextConfig: NextConfig = {
  output: "export",
  trailingSlash: true,
  basePath,
  reactCompiler: true,
  images: { unoptimized: true },
  // 束ねた依存を正確に数えるため（scripts/demo/write-licenses.mjs）。map は告知を作った後に消し、配らぬ
  productionBrowserSourceMaps: true,
  env: {
    IRORI_BUILD_SHA: "demo",
    IRORI_DEMO_BASE_PATH: basePath,
    IRORI_DEMO_COMMIT: commit,
  },
  turbopack: {
    root: repoRoot,
    resolveAlias: DEMO_ALIASES,
  },
}

export default nextConfig
