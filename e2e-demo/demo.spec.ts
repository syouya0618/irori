import { expect, persistedStore, readStore, test } from "./fixtures"

/**
 * 操作できるデモの代表の流れ。本物の e2e と同じ文言で要素を探す（UI を変えた PR は、本物の e2e と
 * この試験が同時に落ちる = デモへの反映を忘れぬ）。流れを足したら、ここにも 1 本足す。
 *
 * path は前置き（`DEMO_BASE_PATH`。Pages では `/irori`）に対する相対で書く。`/baby/` と書くと前置きを
 * 飛び越し、Pages では別の site を開く。CI はこの試験を `/irori` の下で流す（ci.yml の demo）。
 */

test("入口から 3 つの流れへ行ける", async ({ guarded: page }) => {
  await page.goto("./")
  await expect(page.getByRole("heading", { name: "うちのログ（デモ）" })).toBeVisible()
  const flows = page.getByRole("navigation", { name: "デモで触れる流れ" })
  for (const [label, path] of [
    ["授乳タイマー", "baby/"],
    ["掃除のワンタップ", "chores/cleaning/"],
    ["予定", "calendar/"],
  ] as const) {
    await flows.getByRole("link", { name: new RegExp(label) }).click()
    await expect(page).toHaveURL(path)
    await page.goto("./")
  }
})

test("授乳タイマー: 左右を測って停めると、記録に残る", async ({ guarded: page }) => {
  await page.goto("baby/")
  await page.getByRole("button", { name: "左", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "授乳を記録" })
  await expect(dialog).toBeVisible()
  await page.clock.runFor(30_000)
  await dialog.getByRole("button", { name: "右" }).click()
  await page.clock.runFor(20_000)
  await dialog.getByRole("button", { name: "停止して記録" }).click()
  await expect(page.getByText(/授乳を記録しました（左から・左1回\d+秒・右1回\d+秒）/)).toBeVisible()

  const store = await readStore(page)
  const saved = store.tables.baby_logs.filter(
    (row) => row.feeding_type === "breast" && row.breast_left_sec !== null && Number(row.breast_left_sec) >= 25 && Number(row.breast_left_sec) <= 35,
  )
  expect(saved).toHaveLength(1)
  expect(Number(saved[0].duration_sec)).toBe(Number(saved[0].breast_left_sec) + Number(saved[0].breast_right_sec))

  // 読み直しても残る（保存は browser の中）
  await page.reload()
  await expect(page.getByText("母乳（左から）").first()).toBeVisible()
})

test("掃除のワンタップ: 完了を押すと記録され、取り消せる", async ({ guarded: page }) => {
  await page.goto("chores/cleaning/")
  await page.getByRole("checkbox", { name: "お風呂の排水口を完了にする" }).click()
  await expect(page.getByText("「お風呂の排水口」を完了にしました。").first()).toBeVisible()
  let store = await readStore(page)
  expect(store.tables.cleaning_logs.filter((row) => row.done_on === "2026-12-04" && row.voided_at === null)).toHaveLength(1)

  await page.getByRole("button", { name: "取り消す" }).first().click()
  await expect(page.getByRole("checkbox", { name: "お風呂の排水口を完了にする" })).toBeVisible()
  store = await readStore(page)
  expect(store.tables.cleaning_logs.filter((row) => row.done_on === "2026-12-04" && row.voided_at === null)).toHaveLength(0)
})

test("予定: 追加した予定が月の画面に出て、読み直しても残る", async ({ guarded: page }) => {
  await page.goto("calendar/")
  await page.getByRole("button", { name: /追加/ }).last().click()
  const dialog = page.getByRole("dialog", { name: "予定を追加" })
  await dialog.getByRole("textbox", { name: "タイトル" }).fill("デモの e2e の予定")
  await dialog.getByRole("button", { name: "追加", exact: true }).click()
  await expect(page.getByText("予定を追加しました")).toBeVisible()
  await expect(page.getByText("デモの e2e の予定").first()).toBeVisible()
  await page.reload()
  await expect(page.getByText("デモの e2e の予定").first()).toBeVisible()
})

test("リセット: 記録と走っておるタイマーを消し、最初の合成データへ戻る", async ({ guarded: page }) => {
  await page.goto("baby/")
  // 描画が店を作って保存するのを待ってから数える（開いた直後は描画の前で、店がまだ無いことがある）
  await expect(page.getByRole("button", { name: "左", exact: true })).toBeVisible()
  const initial = await persistedStore(page)
  const seeded = initial.tables.baby_logs.length
  expect(seeded).toBeGreaterThan(0)
  // 側を替えてから閉じると、計測は走り続ける（端末の保存に残る）
  await page.getByRole("button", { name: "左", exact: true }).click()
  const dialog = page.getByRole("dialog", { name: "授乳を記録" })
  await page.clock.runFor(5_000)
  await dialog.getByRole("button", { name: "右" }).click()
  await dialog.getByRole("button", { name: "閉じる（計測は続きます）" }).click()
  const timerKeys = await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("irori:feeding-timer")))
  expect(timerKeys.length).toBeGreaterThan(0)

  await page.goto("chores/cleaning/")
  await page.getByRole("checkbox", { name: "お風呂の排水口を完了にする" }).click()
  await expect(page.getByText("「お風呂の排水口」を完了にしました。").first()).toBeVisible()

  await page.goto("settings/")
  await page.getByRole("button", { name: "デモをリセット" }).click()
  const reloaded = page.waitForEvent("load")
  await page.getByRole("button", { name: "消して始め直す" }).click()
  await reloaded
  await page.goto("baby/")
  await expect(page.getByRole("button", { name: "左", exact: true })).toBeVisible()
  const keys = await page.evaluate(() => Object.keys(localStorage))
  expect(keys.filter((key) => key.startsWith("irori:feeding-timer"))).toEqual([])
  const store = await persistedStore(page)
  expect(store.tables.baby_logs.length).toBe(seeded)
  expect(store.tables.cleaning_logs.filter((row) => row.done_on === "2026-12-04")).toHaveLength(0)

  // 戻した状態は保存されておる：読み直しても、同じ店のまま（消した記録もタイマーも戻らぬ）
  await page.reload()
  await expect(page.getByRole("button", { name: "左", exact: true })).toBeVisible()
  expect(await persistedStore(page)).toEqual(store)
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("irori:feeding-timer")))).toEqual([])
})

test("使っているソフトウェアのライセンスを、デモの中から開ける", async ({ guarded: page }) => {
  await page.goto("./")
  await page.getByRole("link", { name: "使っているソフトウェアのライセンス" }).click()
  await expect(page).toHaveURL("third-party-licenses/")
  const text = await page.locator("body").innerText()
  expect(text).toContain("irori — MIT")
  // next が抱えて配る React も、自分の著作権表示と全文で載る
  expect(text).toMatch(/react-dom-builtin .* — MIT/)
  expect(text).toContain("Permission is hereby granted, free of charge")
})

// 404 の文書は browser が console に「Failed to load resource」を出すゆえ、この 1 本だけ守りの外で見る
test("デモに無い画面は、デモの入口へ案内する", async ({ page, baseURL }) => {
  const outside: string[] = []
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== new URL(baseURL!).origin && !request.url().startsWith("data:")) {
      outside.push(request.url())
    }
  })
  const response = await page.goto("baby/sleep/")
  expect(response?.status()).toBe(404)
  await expect(page.getByRole("heading", { name: "この画面はデモにありません" })).toBeVisible()
  await page.getByRole("link", { name: "デモの入口へ" }).click()
  await expect(page).toHaveURL("./")
  expect(outside).toEqual([])
})
