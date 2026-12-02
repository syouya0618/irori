import { describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/types/database"
import { shiftYmd } from "@/lib/utils/date-jst"
import { sameRecurrence, stopRetiredSeries, trimRecurrence, type StopIo } from "../series-stop"
import { FakeGoogle } from "./fake-google"

const TODAY = "2026-12-02"
const NOW = Date.parse("2026-12-02T03:00:00Z")
const WINDOW = { start: shiftYmd(TODAY, -90), end: shiftYmd(TODAY, 366) }
const CUT_AT = Date.parse(WINDOW.end + "T00:00:00+09:00")

describe("trimRecurrence", () => {
  const timed = { allDay: false as const, at: CUT_AT }
  it("ends an endless weekly rule just before the cut, in UTC for a timed series", () => {
    expect(trimRecurrence(["RRULE:FREQ=WEEKLY;BYDAY=MO"], timed, { generatesBeyondCut: true }))
      .toEqual({ lines: ["RRULE:FREQ=WEEKLY;BYDAY=MO;UNTIL=20271202T145959Z"], changed: true })
  })
  it("uses a DATE for an all-day series", () => {
    expect(trimRecurrence(["RRULE:FREQ=DAILY"], { allDay: true, date: "2027-12-03" }, { generatesBeyondCut: true })?.lines)
      .toEqual(["RRULE:FREQ=DAILY;UNTIL=20271202"])
  })
  it("never extends a series: an earlier UNTIL is kept and COUNT needs an observed later occurrence", () => {
    expect(trimRecurrence(["RRULE:FREQ=WEEKLY;UNTIL=20270101T000000Z"], timed, { generatesBeyondCut: true }))
      .toEqual({ lines: ["RRULE:FREQ=WEEKLY;UNTIL=20270101T000000Z"], changed: false })
    expect(trimRecurrence(["RRULE:FREQ=WEEKLY;COUNT=500"], timed, { generatesBeyondCut: false })).toBeNull()
    expect(trimRecurrence(["RRULE:FREQ=WEEKLY;COUNT=500"], timed, { generatesBeyondCut: true })?.lines)
      .toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20271202T145959Z"])
    // Control: a later UNTIL is replaced.
    expect(trimRecurrence(["RRULE:FREQ=WEEKLY;UNTIL=20300101T000000Z"], timed, { generatesBeyondCut: true })?.lines)
      .toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20271202T145959Z"])
  })
  it("drops RDATE values at or after the cut, keeps EXDATE, and never empties the recurrence", () => {
    const allDay = { allDay: true as const, date: "2027-12-03" }
    expect(trimRecurrence(["RDATE;VALUE=DATE:20261117,20271202,20271203,20290101", "EXDATE;VALUE=DATE:20261124"], allDay, { generatesBeyondCut: true })?.lines)
      .toEqual(["RDATE;VALUE=DATE:20261117,20271202", "EXDATE;VALUE=DATE:20261124"])
    expect(trimRecurrence(["RDATE;VALUE=DATE:20290101"], allDay, { generatesBeyondCut: true })?.lines).toEqual(["RRULE:FREQ=DAILY;COUNT=1"])
  })
  it("refuses forms it cannot rewrite with certainty", () => {
    for (const lines of [["EXRULE:FREQ=WEEKLY"], ["RRULE:FREQ=WEEKLY", "RRULE:FREQ=DAILY"], ["RDATE;VALUE=PERIOD:20270101T000000Z/PT1H"],
      ["RDATE;TZID=America/New_York:20270101T090000"], ["RRULE:FREQ=WEEKLY;UNTIL=20280101T000000"], ["RRULE:BYDAY=MO"], ["RRULE:FREQ=WEEKLY\nX"]]) {
      expect(trimRecurrence(lines, timed, { generatesBeyondCut: true })).toBeNull()
    }
  })
  it("compares recurrences regardless of order but not of content", () => {
    expect(sameRecurrence(["EXDATE:2,1", "RRULE:UNTIL=1;FREQ=WEEKLY"], ["RRULE:FREQ=WEEKLY;UNTIL=1", "EXDATE:1,2"])).toBe(true)
    expect(sameRecurrence(["RRULE:FREQ=WEEKLY;UNTIL=1"], ["RRULE:FREQ=WEEKLY;UNTIL=2"])).toBe(false)
    expect(sameRecurrence(undefined, [])).toBe(false)
  })
})

type Child = { remote: string; bound: boolean; anchor: string; cancelled: boolean; kept: boolean; etag: string | null }
type Payload = Record<string, unknown> & { enqueue?: string[] }

/** In-memory mirror of google_managed_stop_plan / _stop_record (the SQL itself is checked by pgTAP). */
function stopDb(fake: FakeGoogle, init: { etag: string; children: Child[]; ready?: string; windowEnd?: string }) {
  const state = { etag: init.etag, plan: null as Payload | null, note: null as Payload | null, retired: true,
    stopped: null as Payload | null, inbox: [] as string[], log: [] as string[], fail: null as string | null, writesAtPlan: -1 }
  const db = {
    rpc: async (name: string, args: { p_step?: string; p_payload?: Payload }) => {
      if (state.fail === (args.p_step ?? name)) return { data: null, error: { message: "lease lost" } }
      if (name === "google_managed_stop_plan") {
        state.log.push("read")
        if (!state.retired) return { data: { ready: false, reason: "not_retiring" }, error: null }
        if (init.ready) return { data: { ready: false, reason: init.ready }, error: null }
        return { data: { ready: true, etag: state.etag, plan: state.plan, windowStart: WINDOW.start, windowEnd: init.windowEnd ?? WINDOW.end, children: init.children }, error: null }
      }
      if (name !== "google_managed_stop_record") throw new Error("unexpected rpc " + name)
      const payload = args.p_payload!
      state.log.push(args.p_step!)
      state.inbox.push(...(payload.enqueue ?? []))
      if (!state.retired) return { data: false, error: null }
      if (args.p_step === "plan") {
        if (payload.etag !== state.etag) return { data: false, error: null }
        const { enqueue: _, ...rest } = payload
        state.plan = rest
        state.note = null
        state.writesAtPlan = fake.writes().length
      } else if (args.p_step === "withhold") {
        state.note = { reason: payload.reason, count: payload.count }
        if (payload.abandon) state.plan = null
      } else {
        if (!state.plan) return { data: false, error: null }
        state.retired = false
        state.stopped = { etag: payload.etag, doc: payload.doc }
        state.note = payload.reason ? { reason: payload.reason, count: payload.count } : null
        state.plan = null
      }
      return { data: true, error: null }
    },
  }
  return { state, db: db as unknown as SupabaseClient<Database> }
}

const iso = (point: string | number) => typeof point === "string" ? point : new Date(point).toISOString()

/** A retired series after phase A: irori cancelled every occurrence of its window through that occurrence's ETag. */
function retiredSeries(input: { allDay?: boolean; recurrence?: string[]; start?: string | number; windowEnd?: string; skip?: number } = {}) {
  const fake = new FakeGoogle("dedicated")
  const allDay = input.allDay === true
  const start = input.start ?? (allDay ? "2026-11-02" : Date.parse("2026-11-02T01:00:00Z"))
  const master = fake.addMaster("gmaster", { summary: "習い事", start, recurrence: input.recurrence ?? ["RRULE:FREQ=WEEKLY"] })
  const windowEnd = input.windowEnd ?? WINDOW.end
  const last = allDay ? shiftYmd(windowEnd, -1) : Date.parse(windowEnd + "T00:00:00+09:00") - 1
  const first = allDay ? WINDOW.start : Date.parse(WINDOW.start + "T00:00:00+09:00")
  const children: Child[] = fake.anchors(master, last).filter(point => point >= first).filter((_, index) => index !== input.skip).map(point => {
    const cancelled = fake.cancelOccurrence("gmaster", point)
    return { remote: cancelled.id, bound: true, anchor: iso(point), cancelled: true, kept: false, etag: cancelled.etag }
  })
  const { db, state } = stopDb(fake, { etag: master.etag, children, windowEnd })
  const io: StopIo = { calendar: "dedicated", lease: "lease", marker: "owner", api: fake.api, db, now: () => NOW }
  return { fake, master, children, state, io, retiredEtag: master.etag }
}
const live = (fake: FakeGoogle, until: string | number) => fake.instances("gmaster", until).filter(event => event.status !== "cancelled")
const FAR = Date.parse("2030-01-01T00:00:00Z")

describe("stopRetiredSeries", () => {
  it("trims an endless series after its cancelled window, with the master ETag recorded at retirement", async () => {
    const s = retiredSeries()
    // Control: before the stop the master still generates past the window.
    expect(live(s.fake, FAR).some(event => Date.parse(event.start!.dateTime!) >= CUT_AT)).toBe(true)
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(s.fake.events.get("gmaster")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20271202T145959Z"])
    expect(live(s.fake, FAR)).toEqual([])
    const writes = s.fake.writes()
    expect(writes.map(w => [w.method, w.path.split("/").pop(), w.ifMatch])).toEqual([["PATCH", "gmaster", s.retiredEtag]])
    expect(s.state.writesAtPlan).toBe(0)
    expect(s.state.log).toEqual(["read", "plan", "stopped"])
    expect(s.state.stopped).toMatchObject({ etag: s.fake.events.get("gmaster")!.etag, doc: { rule: { lines: ["RRULE:FREQ=WEEKLY;UNTIL=20271202T145959Z"] } } })
  })

  it("withholds the stop while a Google-only edit of a far occurrence is unconfirmed, then keeps it", async () => {
    const s = retiredSeries()
    const far = s.fake.anchors(s.master, Date.parse("2028-04-01T00:00:00Z")).at(-1) as number
    const edited = s.fake.editOccurrence("gmaster", far, { summary: "配偶者が変えた回" })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unconfirmed_exception" })
    expect(s.state.inbox).toContain(edited.id)
    expect(s.state.note).toEqual({ reason: "unconfirmed_exception", count: 1 })
    expect(s.fake.writes()).toEqual([])
    expect(s.fake.events.get(edited.id)).toMatchObject({ status: "confirmed", summary: "配偶者が変えた回" })

    // The owner keeps that occurrence; the conflict path records its exact version.
    s.children.push({ remote: edited.id, bound: true, anchor: iso(far), cancelled: false, kept: true, etag: edited.etag })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(s.fake.events.get(edited.id)).toMatchObject({ status: "confirmed", summary: "配偶者が変えた回", etag: edited.etag })
    expect(s.fake.events.get("gmaster")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=" + new Date(far).toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "")])
    // Plain occurrences between the window and the kept one were cancelled one by one with their own ETag.
    const deletes = s.fake.writes().filter(w => w.method === "DELETE")
    const between = s.fake.anchors(s.master, far).filter(point => (point as number) >= CUT_AT && point !== far)
    expect(deletes.map(w => w.path.split("/").pop())).toEqual(between.map(point => s.fake.instanceId("gmaster", point)))
    expect(deletes.length).toBeGreaterThan(0)
    expect(deletes.every(w => w.ifMatch === `"g-${s.retiredEtag}-${w.path.split("gmaster_").pop()}"`)).toBe(true)
    expect(live(s.fake, FAR).map(event => event.id)).toEqual([edited.id])
  })

  it("lets an old edit before the window stay as history, but not one moved into the window", async () => {
    const past = Date.parse("2026-03-09T01:00:00Z")
    const history = retiredSeries({ start: Date.parse("2026-03-02T01:00:00Z") })
    history.fake.editOccurrence("gmaster", past, { summary: "半年前に変えた回" })
    expect(await stopRetiredSeries(history.io, "gmaster")).toEqual({ state: "stopped" })
    expect(history.fake.events.get(history.fake.instanceId("gmaster", past))).toMatchObject({ status: "confirmed", summary: "半年前に変えた回" })

    const moved = retiredSeries({ start: Date.parse("2026-03-02T01:00:00Z") })
    const into = Date.parse("2026-12-10T01:00:00Z")
    moved.fake.editOccurrence("gmaster", past, { start: { dateTime: new Date(into).toISOString() }, end: { dateTime: new Date(into + 3_600_000).toISOString() } })
    expect(await stopRetiredSeries(moved.io, "gmaster")).toEqual({ state: "withheld", reason: "unconfirmed_exception" })
    expect(moved.fake.writes()).toEqual([])
  })

  it("refuses to trim when the master changed in Google after retirement", async () => {
    const s = retiredSeries()
    await s.fake.api("/calendars/dedicated/events/gmaster", { method: "PATCH", headers: { "If-Match": s.retiredEtag }, body: JSON.stringify({ summary: "全回の名前を変更" }) })
    s.fake.requests.length = 0
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "master_changed" })
    expect(s.state.inbox).toEqual(["gmaster"])
    expect(s.fake.writes()).toEqual([])
    expect(live(s.fake, FAR).length).toBeGreaterThan(0)
  })

  it("aborts when an occurrence changes between the enumeration and the freshness check", async () => {
    const s = retiredSeries()
    const far = s.fake.anchors(s.master, Date.parse("2029-06-01T00:00:00Z")).at(-1)!
    s.fake.hooks.before = request => {
      if (request.query.has("syncToken")) s.fake.editOccurrence("gmaster", far, { summary: "確認後の編集" })
    }
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "changed_during_check" })
    expect(s.fake.writes()).toEqual([])
    expect(s.fake.events.get(s.fake.instanceId("gmaster", far))).toMatchObject({ summary: "確認後の編集", status: "confirmed" })
  })

  it("reports a possible loss when an edit lands after the last check but before the trim", async () => {
    const s = retiredSeries()
    const far = s.fake.anchors(s.master, Date.parse("2029-06-01T00:00:00Z")).at(-1)!
    s.fake.hooks.before = request => {
      if (request.method === "PATCH") s.fake.editOccurrence("gmaster", far, { summary: "直前の編集" })
    }
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped", reason: "possible_loss" })
    expect(s.state.note).toEqual({ reason: "possible_loss", count: 1 })
  })

  it("never trims when the cursor expired or the enumeration did not finish", async () => {
    const expired = retiredSeries()
    expired.fake.hooks.before = request => request.query.has("syncToken") ? new Response(null, { status: 410 }) : undefined
    expect(await stopRetiredSeries(expired.io, "gmaster")).toEqual({ state: "withheld", reason: "changed_during_check" })
    expect(expired.fake.writes()).toEqual([])

    const unfinished = retiredSeries()
    unfinished.fake.hooks.before = request => request.method === "GET" && request.path.endsWith("/events") && !request.query.has("syncToken")
      ? Response.json({ items: [] }) : undefined
    expect(await stopRetiredSeries(unfinished.io, "gmaster")).toEqual({ state: "withheld", reason: "listing_incomplete" })
    expect(unfinished.fake.writes()).toEqual([])
  })

  it("recognises its own trim after a lost reply and never computes a new cut", async () => {
    const s = retiredSeries()
    s.fake.hooks.afterWrite = request => { if (request.method === "PATCH") throw new Error("socket hang up") }
    await expect(stopRetiredSeries(s.io, "gmaster")).rejects.toThrow("socket hang up")
    expect(s.state.plan).toMatchObject({ etag: s.retiredEtag, lines: ["RRULE:FREQ=WEEKLY;UNTIL=20271202T145959Z"] })
    s.fake.hooks.afterWrite = undefined
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(s.fake.writes().filter(w => w.method === "PATCH")).toHaveLength(1)
    expect(s.state.stopped).toMatchObject({ etag: s.fake.events.get("gmaster")!.etag })
  })

  it("treats a different recurrence after a lost reply as someone else's edit", async () => {
    const s = retiredSeries()
    s.fake.hooks.afterWrite = request => { if (request.method === "PATCH") throw new Error("socket hang up") }
    await expect(stopRetiredSeries(s.io, "gmaster")).rejects.toThrow()
    s.fake.hooks.afterWrite = undefined
    const landed = s.fake.events.get("gmaster")!
    await s.fake.api("/calendars/dedicated/events/gmaster", { method: "PATCH", headers: { "If-Match": landed.etag }, body: JSON.stringify({ recurrence: ["RRULE:FREQ=WEEKLY"] }) })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "master_changed" })
    expect(s.state.plan).toBeNull()
  })

  it("needs the occurrences irori cancelled to appear in the listing before it trusts an empty exception list", async () => {
    const s = retiredSeries()
    s.fake.hideExceptionsInListing = true
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "listing_unverified" })
    expect(s.fake.writes()).toEqual([])
  })

  it("sends an occurrence of the window that was never cancelled back to the queue", async () => {
    const s = retiredSeries({ skip: 3 })
    const missed = s.fake.instanceId("gmaster", s.fake.anchors(s.master)[3])
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unsettled_occurrence" })
    expect(s.state.inbox).toEqual([missed])
    expect(s.fake.writes()).toEqual([])
  })

  it("does nothing while children wait, for legacy copies, or when the lease is lost", async () => {
    for (const ready of ["children_unsettled", "master_unresolved", "legacy"]) {
      const fake = new FakeGoogle("dedicated")
      const master = fake.addMaster("gmaster", { summary: "x", start: NOW, recurrence: ["RRULE:FREQ=WEEKLY"] })
      const { db } = stopDb(fake, { etag: master.etag, children: [], ready })
      expect(await stopRetiredSeries({ calendar: "dedicated", lease: "lease", marker: "owner", api: fake.api, db, now: () => NOW }, "gmaster"))
        .toEqual({ state: "waiting", reason: ready })
      expect(fake.requests).toEqual([])
    }
    const s = retiredSeries()
    s.state.fail = "plan"
    await expect(stopRetiredSeries(s.io, "gmaster")).rejects.toThrow("stop record failed")
    expect(s.fake.writes()).toEqual([])
  })

  it("never cuts into the past or empties a series that starts after the cut", async () => {
    const past = retiredSeries({ windowEnd: TODAY })
    expect(await stopRetiredSeries(past.io, "gmaster")).toEqual({ state: "withheld", reason: "unsupported_rule" })
    expect(past.fake.writes()).toEqual([])
  })

  it("stops a finite all-day series with dates past the window by dropping those dates", async () => {
    const s = retiredSeries({ allDay: true, start: "2026-11-10", recurrence: ["RDATE;VALUE=DATE:20261117,20270105,20280110,20290115"] })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(s.fake.events.get("gmaster")!.recurrence).toEqual(["RDATE;VALUE=DATE:20261117,20270105"])
    expect(live(s.fake, "2099-12-31")).toEqual([])
  })

  it("finishes without a write when the series already ends inside the window", async () => {
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"] })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(s.fake.writes()).toEqual([])
    expect(s.fake.events.get("gmaster")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;COUNT=4"])
  })

  it("withholds instead of guessing when the rule cannot be rewritten", async () => {
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY", "EXRULE:FREQ=MONTHLY"] })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unsupported_rule" })
    expect(s.fake.writes().filter((w: { method: string }) => w.method === "PATCH")).toEqual([])
  })
})
