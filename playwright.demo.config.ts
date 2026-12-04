import { defineConfig, devices } from "@playwright/test"

/**
 * 操作できるデモ（`demo/`）の e2e。本物の e2e（`playwright.config.ts`・DB と認証を起こす）とは別じゃ。
 *
 * 前提: `pnpm demo:build` で `demo/out` を作ってあること。ここでは静的な export を
 * `scripts/demo/serve.mjs` で配るだけで、server・DB・網は使わぬ。
 */
const PORT = Number(process.env.DEMO_PORT ?? "3100")

export default defineConfig({
  testDir: "e2e-demo",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "playwright-report-demo" }]] : "list",
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    locale: "ja-JP",
    timezoneId: "Asia/Tokyo",
    trace: "retain-on-failure",
    serviceWorkers: "block",
  },
  // 本物の e2e と同じ端末。試験の本体は、この幅（1280×720・touch なし）の Chromium で流して確かめた
  projects: [{ name: "demo-chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `node scripts/demo/serve.mjs --port ${PORT}`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    timeout: 30_000,
  },
})
