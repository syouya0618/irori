import { describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/types/database"
import { shiftYmd } from "@/lib/utils/date-jst"
import { MAX_CANCEL_PER_PASS, ROLL_DAYS, stopRetiredSeries, type StopIo } from "../series-stop"
import { FakeGoogle } from "./fake-google"

const TODAY = "2026-12-02"
const NOW = Date.parse("2026-12-02T03:00:00Z")
const WINDOW = { start: shiftYmd(TODAY, -90), end: shiftYmd(TODAY, 366) }
const CUT_AT = Date.parse(WINDOW.end + "T00:00:00+09:00")

type Child = { remote: string; bound: boolean; anchor: string; cancelled: boolean; kept: boolean; etag: string | null }
type Payload = Record<string, unknown> & { enqueue?: string[] }

/** In-memory mirror of google_managed_stop_plan / _stop_record (the SQL itself is checked by pgTAP). */
function stopDb(fake: FakeGoogle, init: { etag: string; children: Child[]; ready?: string; windowEnd?: string }) {
  const state = { etag: init.etag, plan: null as Payload | null, note: null as Payload | null, retired: true,
    stopped: null as Payload | null, inbox: [] as string[], log: [] as string[], fail: null as string | null, writesAtPlan: -1,
    windowEnd: init.windowEnd ?? WINDOW.end }
  const db = {
    rpc: async (name: string, args: { p_step?: string; p_payload?: Payload }) => {
      if (state.fail === (args.p_step ?? name)) return { data: null, error: { message: "lease lost" } }
      if (name === "google_managed_stop_plan") {
        state.log.push("read")
        if (!state.retired) return { data: { ready: false, reason: "not_retiring" }, error: null }
        if (init.ready) return { data: { ready: false, reason: init.ready }, error: null }
        return { data: { ready: true, etag: state.etag, plan: state.plan, windowStart: WINDOW.start, windowEnd: state.windowEnd, children: init.children }, error: null }
      }
      if (name !== "google_managed_stop_record") throw new Error("unexpected rpc " + name)
      const payload = args.p_payload!
      state.log.push(args.p_step!)
      state.inbox.push(...(payload.enqueue ?? []))
      if (!state.retired) return { data: false, error: null }
      if (args.p_step === "plan") {
        // Mirrors the SQL: a plan that would rewrite the master is refused.
        if (payload.etag !== state.etag || payload.lines !== null) return { data: false, error: null }
        const { enqueue: _, ...rest } = payload
        state.plan = rest
        state.note = null
        state.writesAtPlan = fake.writes().length
      } else if (args.p_step === "withhold") {
        state.note = { reason: payload.reason, count: payload.count }
        if (payload.abandon) state.plan = null
      } else {
        if (!state.plan || payload.etag !== state.etag) return { data: false, error: null }
        state.retired = false
        state.stopped = { etag: payload.etag, doc: payload.doc }
        state.note = null
        state.plan = null
      }
      return { data: true, error: null }
    },
  }
  return { state, db: db as unknown as SupabaseClient<Database> }
}

const iso = (point: string | number) => typeof point === "string" ? point : new Date(point).toISOString()

/** A retired series after phase A: irori cancelled every occurrence of its window through that occurrence's ETag. */
function retiredSeries(input: { allDay?: boolean; recurrence?: string[]; start?: string | number; windowEnd?: string; skip?: number; deadline?: number } = {}) {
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
  const io: StopIo = { calendar: "dedicated", lease: "lease", marker: "owner", api: fake.api, db, now: () => NOW, deadline: input.deadline }
  return { fake, master, children, state, io, retiredEtag: master.etag }
}
const live = (fake: FakeGoogle, until: string | number) => fake.instances("gmaster", until).filter(event => event.status !== "cancelled")
const FAR = Date.parse("2030-01-01T00:00:00Z")
const masterWrites = (fake: FakeGoogle) => fake.writes().filter(w => w.path.endsWith("/gmaster"))
const reachYmd = (windowEnd: string) => shiftYmd(windowEnd, ROLL_DAYS)
const REACH_AT = Date.parse(reachYmd(WINDOW.end) + "T00:00:00+09:00")
const deletedIds = (fake: FakeGoogle) => fake.writes().filter(w => w.method === "DELETE").map(w => decodeURIComponent(w.path.split("/").pop()!))
/** Every DELETE carried exactly the ETag the occurrence had when it was generated (never a blind write). */
const allConditional = (fake: FakeGoogle, etag: string) =>
  fake.writes().filter(w => w.method === "DELETE").every(w => w.ifMatch === `"g-${etag}-${w.path.split("gmaster_").pop()}"`)

describe("stopRetiredSeries", () => {
  it("keeps an endless series cancelled ahead of the window without ever writing the master", async () => {
    const s = retiredSeries()
    const before = JSON.stringify(s.fake.events.get("gmaster"))
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
    expect(JSON.stringify(s.fake.events.get("gmaster"))).toBe(before)
    expect(masterWrites(s.fake)).toEqual([])
    // Exactly the plain occurrences from the window end up to the reach, each through its own ETag.
    const ahead = s.fake.anchors(s.master, REACH_AT - 1).filter(point => (point as number) >= CUT_AT)
    expect(ahead.length).toBe(8)
    expect(deletedIds(s.fake)).toEqual(ahead.map(point => s.fake.instanceId("gmaster", point)))
    expect(allConditional(s.fake, s.retiredEtag)).toBe(true)
    expect(s.state.note).toEqual({ reason: "rolling", count: 0 })
    expect(s.state.retired).toBe(true)
    // Not finished, and not hidden: the series still generates in Google past the reach.
    expect(live(s.fake, FAR).map(event => Date.parse(event.start!.dateTime!)).every(at => at >= REACH_AT)).toBe(true)
    expect(live(s.fake, FAR).length).toBeGreaterThan(0)

    // A second pass at the same window has nothing left to cancel.
    s.fake.requests.length = 0
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
    expect(s.fake.writes()).toEqual([])
  })

  it("moves with the window: a week later it cancels only the week that entered the reach", async () => {
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=DAILY"] })
    await stopRetiredSeries(s.io, "gmaster")
    const first = deletedIds(s.fake)
    expect(first.length).toBe(ROLL_DAYS)
    s.fake.requests.length = 0
    s.state.windowEnd = shiftYmd(WINDOW.end, 7)
    // The occurrences that entered the window are the ones cancelled last week; nothing there is unsettled.
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
    const second = deletedIds(s.fake)
    expect(second.length).toBe(7)
    expect(second.some(id => first.includes(id))).toBe(false)
    expect(masterWrites(s.fake)).toEqual([])
  })

  it("cannot lose a spouse's edit made at any moment during the stop, because the master is not written", async () => {
    // With the pessimistic fake, any trim would cancel this exception and drop its content.
    const s = retiredSeries()
    const far = s.fake.anchors(s.master, Date.parse("2029-06-01T00:00:00Z")).at(-1)!
    s.fake.hooks.before = request => {
      if (request.path.endsWith("/instances") && request.query.get("maxResults") === "50") s.fake.editOccurrence("gmaster", far, { summary: "直前の編集" })
    }
    // The re-read since the enumeration notices the edit before any cancellation.
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "changed_during_check" })
    expect(s.fake.writes()).toEqual([])
    expect(s.fake.events.get(s.fake.instanceId("gmaster", far))).toMatchObject({ status: "confirmed", summary: "直前の編集" })
    expect(s.state.inbox).toContain(s.fake.instanceId("gmaster", far))
    // The next pass sees the edit and hands it to the owner instead of cancelling anything.
    s.fake.requests.length = 0
    s.fake.hooks.before = undefined
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unconfirmed_exception" })
    expect(s.state.inbox).toContain(s.fake.instanceId("gmaster", far))
    expect(s.fake.writes()).toEqual([])
  })

  it("does not mistake a quiet edit made between the enumeration and the range listing for a plain occurrence", async () => {
    // Only the ETag changes (as with an edit to the description): title, time and length still match the series.
    const s = retiredSeries()
    const target = s.fake.anchors(s.master, REACH_AT - 1).filter(point => (point as number) >= CUT_AT)[1] as number
    let edited: { etag: string } | null = null
    s.fake.hooks.before = request => {
      if (request.path.endsWith("/instances") && request.query.has("timeMax") && !edited) edited = s.fake.editOccurrence("gmaster", target, {})
    }
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "changed_during_check" })
    expect(s.fake.writes()).toEqual([])
    expect(s.fake.events.get(s.fake.instanceId("gmaster", target))).toMatchObject({ status: "confirmed", etag: edited!.etag })
    expect(s.state.inbox).toEqual([s.fake.instanceId("gmaster", target)])
  })

  it("keeps an occurrence moved by the spouse even when it was moved into the range being cancelled", async () => {
    const s = retiredSeries()
    const target = s.fake.anchors(s.master, REACH_AT - 1).filter(point => (point as number) >= CUT_AT)[2] as number
    const moved = target + 2 * 3_600_000
    s.fake.editOccurrence("gmaster", target, { start: { dateTime: new Date(moved).toISOString() }, end: { dateTime: new Date(moved + 3_600_000).toISOString() } })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unconfirmed_exception" })
    expect(s.fake.writes()).toEqual([])
    expect(s.fake.events.get(s.fake.instanceId("gmaster", target))).toMatchObject({ status: "confirmed", start: { dateTime: new Date(moved).toISOString() } })
  })

  it("finishes without touching the master once the owner ended the series in Google", async () => {
    // The owner set COUNT/UNTIL in Google; the exchange took that version (same ETag as retirement here).
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"] })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(s.fake.writes()).toEqual([])
    expect(s.state.stopped).toMatchObject({ etag: s.retiredEtag })
  })

  it("withholds while a Google-only edit of a far occurrence is unconfirmed, and keeps it once confirmed", async () => {
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=80"] })
    const anchors = s.fake.anchors(s.master)
    const far = anchors.at(-1) as number
    expect(far).toBeGreaterThan(CUT_AT)
    const edited = s.fake.editOccurrence("gmaster", far, { summary: "配偶者が変えた回" })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unconfirmed_exception" })
    expect(s.state.inbox).toContain(edited.id)
    expect(s.fake.writes()).toEqual([])

    // The owner keeps that occurrence; the conflict path records its exact version.
    s.children.push({ remote: edited.id, bound: true, anchor: iso(far), cancelled: false, kept: true, etag: edited.etag })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(s.fake.events.get(edited.id)).toMatchObject({ status: "confirmed", summary: "配偶者が変えた回", etag: edited.etag })
    // Plain occurrences between the window and the kept one were cancelled one by one with their own ETag.
    const deletes = s.fake.writes().filter(w => w.method === "DELETE")
    const between = anchors.filter(point => (point as number) >= CUT_AT && point !== far)
    expect(deletes.map(w => w.path.split("/").pop())).toEqual(between.map(point => s.fake.instanceId("gmaster", point)))
    expect(deletes.every(w => w.ifMatch === `"g-${s.retiredEtag}-${w.path.split("gmaster_").pop()}"`)).toBe(true)
    expect(masterWrites(s.fake)).toEqual([])
    expect(live(s.fake, FAR).map(event => event.id)).toEqual([edited.id])
  })

  it("stops on a concurrent edit to one occurrence it is about to cancel, and keeps the edit", async () => {
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=80"] })
    const anchors = s.fake.anchors(s.master)
    const far = anchors.at(-1) as number
    const kept = s.fake.editOccurrence("gmaster", far, { summary: "残す回" })
    s.children.push({ remote: kept.id, bound: true, anchor: iso(far), cancelled: false, kept: true, etag: kept.etag })
    const target = anchors.find(point => (point as number) >= CUT_AT)!
    s.fake.hooks.before = request => {
      if (request.method === "DELETE" && request.path.endsWith(s.fake.instanceId("gmaster", target))) s.fake.editOccurrence("gmaster", target, { summary: "同時の編集" })
    }
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "changed_during_check" })
    expect(s.fake.events.get(s.fake.instanceId("gmaster", target))).toMatchObject({ status: "confirmed", summary: "同時の編集" })
    expect(s.state.inbox).toContain(s.fake.instanceId("gmaster", target))
  })

  it("resumes after a lost reply to an occurrence cancellation without repeating it", async () => {
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=80"] })
    const anchors = s.fake.anchors(s.master)
    const far = anchors.at(-1) as number
    const kept = s.fake.editOccurrence("gmaster", far, { summary: "残す回" })
    s.children.push({ remote: kept.id, bound: true, anchor: iso(far), cancelled: false, kept: true, etag: kept.etag })
    let lost = false
    s.fake.hooks.afterWrite = request => { if (request.method === "DELETE" && !lost) { lost = true; throw new Error("socket hang up") } }
    await expect(stopRetiredSeries(s.io, "gmaster")).rejects.toThrow("socket hang up")
    s.fake.hooks.afterWrite = undefined
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    const deleted = s.fake.writes().filter(w => w.method === "DELETE").map(w => w.path)
    expect(new Set(deleted).size).toBe(deleted.length)
  })

  it("refuses to proceed when the master changed in Google after retirement", async () => {
    const s = retiredSeries()
    await s.fake.api("/calendars/dedicated/events/gmaster", { method: "PATCH", headers: { "If-Match": s.retiredEtag }, body: JSON.stringify({ summary: "全回の名前を変更" }) })
    s.fake.requests.length = 0
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "master_changed" })
    expect(s.state.inbox).toEqual(["gmaster"])
    expect(s.fake.writes()).toEqual([])
  })

  it("lets an old edit before the window stay as history, but not one moved into the window", async () => {
    const past = Date.parse("2026-03-09T01:00:00Z")
    const history = retiredSeries({ start: Date.parse("2026-03-02T01:00:00Z") })
    history.fake.editOccurrence("gmaster", past, { summary: "半年前に変えた回" })
    expect(await stopRetiredSeries(history.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
    expect(history.fake.events.get(history.fake.instanceId("gmaster", past))).toMatchObject({ status: "confirmed", summary: "半年前に変えた回" })

    const moved = retiredSeries({ start: Date.parse("2026-03-02T01:00:00Z") })
    const into = Date.parse("2026-12-10T01:00:00Z")
    moved.fake.editOccurrence("gmaster", past, { start: { dateTime: new Date(into).toISOString() }, end: { dateTime: new Date(into + 3_600_000).toISOString() } })
    expect(await stopRetiredSeries(moved.io, "gmaster")).toEqual({ state: "withheld", reason: "unconfirmed_exception" })
    expect(moved.fake.writes()).toEqual([])
  })

  it("never trusts an enumeration that did not finish", async () => {
    const unfinished = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"] })
    unfinished.fake.hooks.before = request => request.method === "GET" && request.path.endsWith("/events") ? Response.json({ items: [] }) : undefined
    expect(await stopRetiredSeries(unfinished.io, "gmaster")).toEqual({ state: "withheld", reason: "listing_incomplete" })
    expect(unfinished.fake.writes()).toEqual([])
  })

  it("needs the occurrences irori cancelled to appear in the listing before it trusts an empty exception list", async () => {
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=4"] })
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
    const s = retiredSeries({ recurrence: ["RRULE:FREQ=WEEKLY;COUNT=80"] })
    const far = s.fake.anchors(s.master).at(-1) as number
    const kept = s.fake.editOccurrence("gmaster", far, { summary: "残す回" })
    s.children.push({ remote: kept.id, bound: true, anchor: iso(far), cancelled: false, kept: true, etag: kept.etag })
    s.state.fail = "plan"
    await expect(stopRetiredSeries(s.io, "gmaster")).rejects.toThrow("stop record failed")
    expect(s.fake.writes()).toEqual([])
  })

  it("never cuts into the past", async () => {
    const past = retiredSeries({ windowEnd: TODAY })
    expect(await stopRetiredSeries(past.io, "gmaster")).toEqual({ state: "withheld", reason: "unsupported_rule" })
    expect(past.fake.writes()).toEqual([])
  })

  it("cancels explicit dates only within the reach and never rewrites them", async () => {
    // 20280110 lies between the window end (2027-12-03) and the reach (2028-01-28); 20290115 lies beyond.
    const s = retiredSeries({ allDay: true, start: "2026-11-10", recurrence: ["RDATE;VALUE=DATE:20261117,20270105,20280110,20290115"] })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
    expect(deletedIds(s.fake)).toEqual(["gmaster_20280110"])
    expect(masterWrites(s.fake)).toEqual([])
    expect(s.fake.events.get("gmaster")!.recurrence).toEqual(["RDATE;VALUE=DATE:20261117,20270105,20280110,20290115"])
    expect(live(s.fake, "2030-01-01").map(event => event.id)).toEqual(["gmaster_20290115"])
  })

  describe("the end of the series against the reach", () => {
    it("stops once the remaining occurrences end inside the reach", async () => {
      const until = shiftYmd(WINDOW.end, 30).replace(/-/g, "") + "T000000Z"
      const s = retiredSeries({ recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${until}`] })
      expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
      expect(deletedIds(s.fake).length).toBe(4)
      expect(allConditional(s.fake, s.retiredEtag)).toBe(true)
      expect(live(s.fake, FAR)).toEqual([])
      expect(masterWrites(s.fake)).toEqual([])
      expect(s.state.stopped).toMatchObject({ etag: s.retiredEtag })
    })

    it("keeps rolling when the series ends beyond the reach", async () => {
      const until = shiftYmd(WINDOW.end, ROLL_DAYS + 30).replace(/-/g, "") + "T000000Z"
      const s = retiredSeries({ recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${until}`] })
      expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
      expect(s.state.retired).toBe(true)
      expect(live(s.fake, FAR).length).toBeGreaterThan(0)
    })

    it("treats an occurrence starting exactly at the window end as outside the window, and one exactly at the reach as beyond it", async () => {
      // Daily at 00:00 JST: one occurrence starts exactly on each boundary.
      const s = retiredSeries({ recurrence: ["RRULE:FREQ=DAILY"], start: Date.parse("2026-11-02T00:00:00+09:00") })
      expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
      const deleted = deletedIds(s.fake)
      expect(deleted[0]).toBe(s.fake.instanceId("gmaster", CUT_AT))
      expect(deleted).not.toContain(s.fake.instanceId("gmaster", REACH_AT))
      expect(deleted.length).toBe(ROLL_DAYS)
      expect(s.fake.events.get(s.fake.instanceId("gmaster", REACH_AT))).toBeUndefined()
    })

    it("compares all-day series by JST date", async () => {
      const s = retiredSeries({ allDay: true, start: "2026-11-02", recurrence: ["RRULE:FREQ=WEEKLY"] })
      expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
      const deleted = deletedIds(s.fake).map(id => id.split("_").pop()!)
      const reach = reachYmd(WINDOW.end).replace(/-/g, "")
      const end = WINDOW.end.replace(/-/g, "")
      expect(deleted.length).toBe(8)
      expect(deleted.every(day => day >= end && day < reach)).toBe(true)
    })
  })

  describe("bounded passes", () => {
    it("cancels at most one occurrence per pass past the deadline, continues next pass, and only then stops", async () => {
      const until = shiftYmd(WINDOW.end, 30).replace(/-/g, "") + "T000000Z"
      const s = retiredSeries({ recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${until}`], deadline: 0 })
      const outcomes = []
      for (let pass = 0; pass < 6 && s.state.retired; pass++) outcomes.push(await stopRetiredSeries(s.io, "gmaster"))
      expect(outcomes).toEqual([
        { state: "withheld", reason: "rolling" }, { state: "withheld", reason: "rolling" }, { state: "withheld", reason: "rolling" },
        { state: "stopped" },
      ])
      const deleted = deletedIds(s.fake)
      expect(deleted.length).toBe(4)
      expect(new Set(deleted).size).toBe(4)
      // Nearest first: a pass cut short leaves the gap at the far end.
      expect([...deleted].sort()).toEqual(deleted)
    })

    it("cancels no more than the per-pass limit even with time to spare", async () => {
      // A kept occurrence far out moves the cut past the reach, so more plain occurrences lie before it than one pass may cancel.
      const s = retiredSeries({ recurrence: ["RRULE:FREQ=DAILY;COUNT=600"] })
      const last = s.fake.anchors(s.master).at(-1) as number
      const kept = s.fake.editOccurrence("gmaster", last, { summary: "残す回" })
      s.children.push({ remote: kept.id, bound: true, anchor: iso(last), cancelled: false, kept: true, etag: kept.etag })
      expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
      expect(deletedIds(s.fake).length).toBe(MAX_CANCEL_PER_PASS)
      let passes = 1
      while (s.state.retired && passes < 10) { await stopRetiredSeries(s.io, "gmaster"); passes++ }
      expect(s.state.stopped).toMatchObject({ etag: s.retiredEtag })
      expect(live(s.fake, FAR).map(event => event.id)).toEqual([kept.id])
      expect(new Set(deletedIds(s.fake)).size).toBe(deletedIds(s.fake).length)
    })
  })
})
