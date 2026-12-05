import { test, expect } from "./fixtures/test"
import { adminClient, adoptSignedUpUser, cleanupUser, loginViaMagicLink } from "./fixtures/auth"

/**
 * README の「手元での最短手順（セルフホスト）」に書いた、新しい利用者の流れをそのまま通す。
 *
 * 1. `http://127.0.0.1:3000/login` で初めての宛先へリンクを送り、Mailpit のリンクを開く（＝サインアップ）
 * 2. 承認待ちの画面（`/pending-approval`）になる
 * 3. docs/runbooks/approvals.md の「2.3 運用者の登録」と同じ手順で、自分を運用者に登録し、
 *    承認待ちの時だけ承認する（確かめる → 登録 → 承認 → 確認。SQL と同じ条件を service_role で当てる）
 * 4. 読み直すと世帯の作成（`/setup`）。世帯名を入れて作ると育児の画面（`/baby`）が開く
 *
 * 範囲: CI の E2E が立てる使い捨ての DB だけ。宛先は合成（`@example.test`）。
 * 後始末: 運用者の行・世帯・利用者を消す（README の文面が変わったら、この試験も直す）。
 */
test("README の最短手順: 最初のログインから、最初の運用者の承認と世帯の作成まで", async ({ page }, testInfo) => {
  const email = `first-operator-w${testInfo.workerIndex}-${Date.now()}@example.test`
  const admin = adminClient()
  let userId: string | undefined
  let householdId: string | undefined
  try {
    // 1・2. 最初のログイン（README: /login → Mailpit → リンク）→ 承認待ち
    await loginViaMagicLink(page, email)
    userId = await adoptSignedUpUser(email)
    await expect(page).toHaveURL(/\/pending-approval\/?$/)

    // 3. approvals.md 2.3: 確かめる
    const before = await admin.from("profiles").select("is_approved,household_id").eq("id", userId).single()
    expect(before.error).toBeNull()
    expect(before.data).toEqual({ is_approved: false, household_id: null })
    // 登録（on conflict do nothing）
    const registered = await admin.from("app_operators").upsert({ user_id: userId }, { onConflict: "user_id", ignoreDuplicates: true })
    expect(registered.error).toBeNull()
    // 承認待ちの時だけ承認
    const approved = await admin.from("profiles").update({ is_approved: true }).eq("id", userId).eq("is_approved", false).select("id")
    expect(approved.error).toBeNull()
    expect(approved.data).toHaveLength(1)
    // 確認
    const operators = await admin.from("app_operators").select("user_id").eq("user_id", userId)
    expect(operators.error).toBeNull()
    expect(operators.data).toHaveLength(1)

    // 4. 読み直すと /setup。世帯を作ると /baby
    await page.goto("/")
    await expect(page).toHaveURL(/\/setup\/?$/)
    await page.getByLabel("世帯名").fill("試しの家")
    await page.getByRole("button", { name: "世帯を作成する" }).click()
    await expect(page).toHaveURL(/\/baby\/?$/)

    const after = await admin.from("profiles").select("household_id,role,is_approved").eq("id", userId).single()
    expect(after.error).toBeNull()
    expect(after.data?.role).toBe("owner")
    expect(after.data?.is_approved).toBe(true)
    householdId = after.data?.household_id ?? undefined
    expect(householdId).toBeTruthy()
  } finally {
    if (userId) {
      const { error } = await admin.from("app_operators").delete().eq("user_id", userId)
      if (error) throw new Error(`app_operators cleanup failed: ${error.message}`)
      await cleanupUser(userId, householdId)
    }
  }
})
