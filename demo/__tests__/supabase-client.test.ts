// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { createClient } from "../fakes/supabase-client"
import { DEMO_HOUSEHOLD_ID } from "../lib/demo-ids"
import { forgetDemoState, getDemoState } from "../lib/demo-store"

/**
 * browser client の偽物は、扱わぬものを「空」で返さず error で返す。空で返すと、本物の画面が
 * 「まだ記録がありません」と偽って描く。
 */

let consoleError: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  localStorage.clear()
  forgetDemoState()
  getDemoState()
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
})

afterEach(() => {
  consoleError.mockRestore()
})

// 型は本物の SupabaseClient として返るゆえ、扱わぬ表の名前は試験の中だけ緩める
const client = () => createClient() as unknown as {
  from: (table: string) => ReturnType<ReturnType<typeof createClient>["from"]>
}

describe("偽の browser client", () => {
  it("扱わぬ表は error（空の配列ではない）", async () => {
    const { data, error } = await client().from("google_connections").select("*")
    expect(data).toBeNull()
    expect(error).not.toBeNull()
    expect(consoleError).toHaveBeenCalled()
  })

  it("書き込みは error（書くのは偽の action だけ）", async () => {
    const { error } = await createClient().from("baby_logs").insert({} as never)
    expect(error).not.toBeNull()
  })

  it("無い列の select は error", async () => {
    const { error } = await createClient().from("children").select("id, no_such_column")
    expect(error?.code).toBe("42703")
  })

  it("絞り込み・or・並べ替え・件数を本物の問い合わせの形で扱う", async () => {
    const { data, error } = await createClient()
      .from("baby_logs")
      .select("id, logged_at, feeding_type")
      .eq("household_id", DEMO_HOUSEHOLD_ID)
      .eq("log_type", "feeding")
      .or("feeding_type.is.null,feeding_type.neq.pumped")
      .order("logged_at", { ascending: false })
      .limit(3)
    expect(error).toBeNull()
    expect(data).toHaveLength(3)
    const times = (data ?? []).map((row) => Date.parse(String(row.logged_at)))
    expect([...times].sort((a, b) => b - a)).toEqual(times)
  })

  it("時刻の比較は表記（Z と +09:00）に依らぬ", async () => {
    const { data } = await createClient()
      .from("baby_logs")
      .select("id")
      .eq("household_id", DEMO_HOUSEHOLD_ID)
      .gte("logged_at", "1970-01-01T09:00:00+09:00")
    expect((data ?? []).length).toBeGreaterThan(0)
  })

  it("maybeSingle は 0 行で null、複数行で error", async () => {
    const none = await createClient().from("children").select("id").eq("id", "nope").maybeSingle()
    expect(none).toMatchObject({ data: null, error: null })
    const many = await createClient().from("baby_logs").select("id").maybeSingle()
    expect(many.error?.code).toBe("PGRST116")
  })

  it("realtime は接続できたことだけを知らせる", async () => {
    const status = await new Promise<string>((resolve) => {
      createClient().channel("x").on("postgres_changes" as never, {} as never, () => {}).subscribe((s) => resolve(s))
    })
    expect(status).toBe("SUBSCRIBED")
  })
})
