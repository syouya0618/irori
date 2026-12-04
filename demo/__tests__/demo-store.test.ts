// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { parseCleaningLog, parseCleaningRoutine } from "@/lib/domain/cleaning"
import { isTimestamptzText } from "@/lib/domain/timestamptz-text"
import type { DiaperType, FeedingType } from "@/lib/types/database"
import { isClientId } from "@/lib/utils/client-id"
import { DEMO_STORE_KEY } from "../lib/demo-ids"
import { clearDemoStorage, isDemoOwnedKey } from "../lib/demo-reset"
import { forgetDemoState, getDemoState, subscribeDemoState, updateDemoTables } from "../lib/demo-store"
import { seedDemoTables } from "../lib/demo-seed"

const NOW = new Date("2026-12-04T03:00:00Z") // JST 12:00

beforeEach(() => {
  localStorage.clear()
  sessionStorage.clear()
  forgetDemoState()
})

afterEach(() => {
  vi.useRealTimers()
})

describe("合成データ", () => {
  const tables = seedDemoTables(NOW)

  it("ID は本物の検査（UUID の形）を通る", () => {
    for (const name of Object.keys(tables) as (keyof typeof tables)[]) {
      for (const row of tables[name]) {
        if ("id" in row) expect(isClientId(row.id), `${name} の id`).toBe(true)
      }
    }
  })

  it("ID は表の中で重ならぬ", () => {
    for (const rows of Object.values(tables)) {
      const ids = rows.filter((row) => "id" in row).map((row) => row.id)
      expect(new Set(ids).size).toBe(ids.length)
    }
  })

  it("掃除の項目と履歴は本物の parse を通る", () => {
    expect(tables.cleaning_routines.every((row) => parseCleaningRoutine(row) !== null)).toBe(true)
    expect(tables.cleaning_logs.every((row) => parseCleaningLog(row) !== null)).toBe(true)
  })

  it("育児の記録の種類は DB の enum の値だけ（未知の値は画面で退化して描かれる）", () => {
    // 型注釈が、ここに並べた値が本物の enum に在ることを tsc で確かめる
    const feeding: FeedingType[] = ["breast", "breast_left", "breast_right", "bottle", "solid", "pumped"]
    const diaper: DiaperType[] = ["pee", "poop", "both"]
    for (const row of tables.baby_logs) {
      if (row.feeding_type !== null) expect(feeding).toContain(row.feeding_type)
      if (row.diaper_type !== null) expect(diaper).toContain(row.diaper_type)
    }
    for (const row of tables.feeding_amount_history) expect(feeding).toContain(row.feeding_type)
  })

  it("育児の記録は今より前で、版は timestamptz の形", () => {
    for (const row of tables.baby_logs) {
      expect(Date.parse(String(row.logged_at))).toBeLessThan(NOW.getTime())
      expect(isTimestamptzText(row.updated_at)).toBe(true)
    }
    expect(tables.baby_logs.some((row) => row.log_type === "feeding")).toBe(true)
  })
})

describe("店", () => {
  it("初めて読んだ時に合成データを作り、保存する", () => {
    const state = getDemoState()
    expect(state.tables.cleaning_routines.length).toBeGreaterThan(0)
    expect(localStorage.getItem(DEMO_STORE_KEY)).not.toBeNull()
  })

  it("壊れた保存は捨てて作り直す（画面を倒さぬ）", () => {
    localStorage.setItem(DEMO_STORE_KEY, "{not json")
    expect(getDemoState().tables.baby_logs.length).toBeGreaterThan(0)
  })

  it("書くと保存し、購読者へ知らせ、新しい snapshot になる", () => {
    const before = getDemoState()
    const listener = vi.fn()
    const unsubscribe = subscribeDemoState(listener)
    updateDemoTables((tables) => {
      tables.profiles.push({ id: "x" })
    })
    unsubscribe()
    const after = getDemoState()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(after).not.toBe(before)
    expect(before.tables.profiles.some((row) => row.id === "x")).toBe(false)
    expect(JSON.parse(localStorage.getItem(DEMO_STORE_KEY)!).tables.profiles.some((row: { id: string }) => row.id === "x")).toBe(true)
  })
})

describe("リセット", () => {
  it("デモの key と本物の component の `irori` の key だけを消す", () => {
    getDemoState()
    localStorage.setItem("irori:feeding-timer:v3:u:h", "{}")
    localStorage.setItem("irori-last-user-id", "u")
    sessionStorage.setItem("irori:draft:v1:x", "y")
    localStorage.setItem("theme", "dark")
    localStorage.setItem("other-site:key", "keep")

    clearDemoStorage()

    expect(localStorage.getItem(DEMO_STORE_KEY)).toBeNull()
    expect(localStorage.getItem("irori:feeding-timer:v3:u:h")).toBeNull()
    expect(localStorage.getItem("irori-last-user-id")).toBeNull()
    expect(sessionStorage.getItem("irori:draft:v1:x")).toBeNull()
    expect(localStorage.getItem("theme")).toBe("dark")
    expect(localStorage.getItem("other-site:key")).toBe("keep")
  })

  it("key の判定は前置きだけを見る（似た名前の他人の key を消さぬ）", () => {
    expect(isDemoOwnedKey("irori:x")).toBe(true)
    expect(isDemoOwnedKey("irori_original")).toBe(true)
    expect(isDemoOwnedKey("iroriX")).toBe(false)
    expect(isDemoOwnedKey("my-irori:x")).toBe(false)
  })

  it("リセットの後は最初の合成データから始まる", () => {
    updateDemoTables((tables) => {
      tables.cleaning_logs.length = 0
    })
    clearDemoStorage()
    expect(getDemoState().tables.cleaning_logs.length).toBeGreaterThan(0)
  })
})
