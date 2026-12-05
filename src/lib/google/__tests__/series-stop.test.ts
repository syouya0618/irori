import { describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/types/database"
import { shiftYmd } from "@/lib/utils/date-jst"
import { MASTER_TRIM_VERIFIED, MAX_CANCEL_PER_PASS, ROLL_DAYS, stopRetiredSeries, trimmedRecurrence, type StopIo } from "../series-stop"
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
        // Mirrors the SQL (20261204100001): the retirement version must hold; a
        // plan that rewrites the master's recurrence must name the version it writes against.
        if (payload.etag !== state.etag) return { data: false, error: null }
        if (payload.lines !== null && (!Array.isArray(payload.lines) || !payload.lines.length || typeof payload.masterEtag !== "string")) {
          return { data: false, error: null }
        }
        const { enqueue: _, ...rest } = payload
        state.plan = rest
        state.note = null
        state.writesAtPlan = fake.writes().length
      } else if (args.p_step === "withhold") {
        state.note = { reason: payload.reason, count: payload.count }
        if (payload.abandon) state.plan = null
      } else {
        // A trimmed master has a new version; the DB takes it only for exactly the recorded lines.
        const lines = state.plan?.lines
        const rule = (payload.doc as { rule?: { lines?: string[] } } | undefined)?.rule?.lines
        const accepted = Array.isArray(lines)
          ? JSON.stringify([...(rule ?? [])].sort()) === JSON.stringify([...lines].sort())
          : payload.etag === state.etag
        if (!state.plan || !accepted) return { data: false, error: null }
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
function retiredSeries(input: {
  allDay?: boolean; recurrence?: string[]; start?: string | number; windowEnd?: string; skip?: number; deadline?: number
  /** Google versions the master for every occurrence change (runbook point 1 holds). */
  covering?: boolean
  /** Opens MASTER_TRIM_VERIFIED for this test only. */
  gate?: boolean
  timeZone?: string; minutes?: number
} = {}) {
  const fake = new FakeGoogle("dedicated")
  fake.masterEtagCoversExceptions = input.covering === true
  const allDay = input.allDay === true
  const start = input.start ?? (allDay ? "2026-11-02" : Date.parse("2026-11-02T01:00:00Z"))
  const master = fake.addMaster("gmaster", { summary: "習い事", start, recurrence: input.recurrence ?? ["RRULE:FREQ=WEEKLY"], timeZone: input.timeZone, minutes: input.minutes })
  const windowEnd = input.windowEnd ?? WINDOW.end
  const last = allDay ? shiftYmd(windowEnd, -1) : Date.parse(windowEnd + "T00:00:00+09:00") - 1
  const first = allDay ? WINDOW.start : Date.parse(WINDOW.start + "T00:00:00+09:00")
  const children: Child[] = fake.anchors(master, last).filter(point => point >= first).filter((_, index) => index !== input.skip).map(point => {
    const cancelled = fake.cancelOccurrence("gmaster", point)
    return { remote: cancelled.id, bound: true, anchor: iso(point), cancelled: true, kept: false, etag: cancelled.etag }
  })
  // Under `covering`, phase A itself gave the master new versions; the exchange is
  // assumed to have taken the last one (inferred from the SQL, see the runbook).
  const retiredEtag = fake.events.get("gmaster")!.etag
  const { db, state } = stopDb(fake, { etag: retiredEtag, children, windowEnd })
  const io: StopIo = { calendar: "dedicated", lease: "lease", marker: "owner", api: fake.api, db, now: () => NOW, deadline: input.deadline,
    ...(input.gate ? { trimVerified: true } : {}) }
  return { fake, master, children, state, io, retiredEtag }
}
/** Same assumption after a test changes occurrences under `covering`: the exchange took the master's new version. */
const settle = (s: ReturnType<typeof retiredSeries>) => { s.state.etag = s.fake.events.get("gmaster")!.etag }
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

const basicUtc = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "")
const patches = (fake: FakeGoogle) => fake.writes().filter(w => w.method === "PATCH")
const recurrenceOf = (request: { body: unknown }) => (request.body as { recurrence: string[] }).recurrence

describe("trimmedRecurrence", () => {
  const timed = { allDay: false as const, at: Date.parse("2027-12-02T15:00:00Z") }
  it("ends the one rule just before the cut, drops COUNT and an old UNTIL, and keeps the other lines", () => {
    expect(trimmedRecurrence(["RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=200", "EXDATE;TZID=Asia/Tokyo:20270104T100000"], timed))
      .toEqual(["RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=20271202T145959Z", "EXDATE;TZID=Asia/Tokyo:20270104T100000"])
    expect(trimmedRecurrence(["RRULE:FREQ=DAILY;UNTIL=20300101T000000Z"], timed)).toEqual(["RRULE:FREQ=DAILY;UNTIL=20271202T145959Z"])
    expect(trimmedRecurrence(["RRULE:FREQ=WEEKLY"], { allDay: true, date: "2027-12-03" })).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20271202"])
  })
  it("refuses what one rule change cannot end safely", () => {
    expect(trimmedRecurrence(["RRULE:FREQ=WEEKLY", "RRULE:FREQ=DAILY"], timed)).toBeNull()
    expect(trimmedRecurrence(["RRULE:FREQ=WEEKLY", "EXRULE:FREQ=MONTHLY"], timed)).toBeNull()
    expect(trimmedRecurrence(["RDATE;VALUE=DATE:20290115"], { allDay: true, date: "2027-12-03" })).toBeNull()
    expect(trimmedRecurrence(["RRULE:FREQ=WEEKLY", "RDATE:20280101T010000Z"], timed)).toBeNull()
    expect(trimmedRecurrence(["RRULE:FREQ=WEEKLY", "RDATE;TZID=Asia/Tokyo:20270101T100000"], timed)).toBeNull()
    expect(trimmedRecurrence(["RRULE:FREQ=WEEKLY", "RDATE:20270101T010000Z"], timed)).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20271202T145959Z", "RDATE:20270101T010000Z"])
  })
})

describe("ending the series through the master, behind MASTER_TRIM_VERIFIED", () => {
  it("is closed, and closed it never writes the master even where Google would version it", async () => {
    expect(MASTER_TRIM_VERIFIED).toBe(false)
    const s = retiredSeries({ covering: true })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
    expect(masterWrites(s.fake)).toEqual([])
  })

  it("ends an endless series just before the cut with one PATCH of the recurrence alone, conditional on the master's current ETag", async () => {
    const s = retiredSeries({ covering: true, gate: true })
    let before: string | null = null
    s.fake.hooks.before = request => { if (request.method === "PATCH") before = s.fake.events.get("gmaster")!.etag }
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    const [patch, ...more] = patches(s.fake)
    expect(more).toEqual([])
    expect(patch.path).toBe("/calendars/dedicated/events/gmaster")
    expect(patch.query.get("sendUpdates")).toBe("none")
    expect(Object.keys(patch.body as object)).toEqual(["recurrence"])
    expect(recurrenceOf(patch)).toEqual([`RRULE:FREQ=WEEKLY;UNTIL=${basicUtc(CUT_AT - 1000)}`])
    // The version after irori's own cancellations, not the one recorded at retirement.
    expect(patch.ifMatch).toBe(before)
    expect(before).not.toBe(s.retiredEtag)
    // Never a POST or a DELETE of the master: every occurrence keeps its ID and link.
    expect(s.fake.writes().filter(w => w.method === "POST")).toEqual([])
    expect(s.fake.writes().filter(w => w.method === "DELETE").every(w => w.path.includes("gmaster_"))).toBe(true)
    expect(live(s.fake, FAR)).toEqual([])
    expect(s.state.stopped).toMatchObject({ etag: s.fake.events.get("gmaster")!.etag })
    // Done: the next pass has nothing to do.
    s.fake.requests.length = 0
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "waiting", reason: "not_retiring" })
    expect(s.fake.writes()).toEqual([])
  })

  it("keeps changed, moved, cancelled and kept occurrences exactly as they are, with their IDs and links", async () => {
    const s = retiredSeries({ covering: true, gate: true })
    const ahead = s.fake.anchors(s.master, FAR).filter(point => (point as number) >= CUT_AT) as number[]
    const changed = s.fake.editOccurrence("gmaster", ahead[20], { summary: "配偶者が変えた回" })
    // Moved later than the changed one: the trim must reach past where it now starts.
    const movedTo = ahead[30] + 3 * 3_600_000
    const moved = s.fake.editOccurrence("gmaster", ahead[10], { start: { dateTime: iso(movedTo) }, end: { dateTime: iso(movedTo + 3_600_000) } })
    const cancelled = s.fake.cancelOccurrence("gmaster", ahead[40])
    s.children.push({ remote: changed.id, bound: true, anchor: iso(ahead[20]), cancelled: false, kept: true, etag: changed.etag },
      { remote: moved.id, bound: true, anchor: iso(ahead[10]), cancelled: false, kept: true, etag: moved.etag })
    settle(s)
    const snapshot = (id: string) => JSON.stringify(s.fake.events.get(id))
    const before = [changed.id, moved.id, cancelled.id].map(snapshot)
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect([changed.id, moved.id, cancelled.id].map(snapshot)).toEqual(before)
    expect(s.fake.events.get(changed.id)!.htmlLink).toBe(s.fake.htmlLink(changed.id))
    expect(recurrenceOf(patches(s.fake)[0])).toEqual([`RRULE:FREQ=WEEKLY;UNTIL=${basicUtc(movedTo)}`])
    expect(live(s.fake, FAR).map(event => event.id)).toEqual([moved.id, changed.id])
    // The spouse's cancellation stays cancelled; nothing comes back.
    expect(s.fake.events.get(cancelled.id)!.status).toBe("cancelled")
  })

  it("loses nothing to an edit made after the last re-read: the master's If-Match fails and the edit stays", async () => {
    const s = retiredSeries({ covering: true, gate: true })
    const far = s.fake.anchors(s.master, Date.parse("2029-06-01T00:00:00Z")).at(-1)!
    s.fake.hooks.before = request => {
      if (request.method === "PATCH" && request.path.endsWith("/gmaster")) s.fake.editOccurrence("gmaster", far, { summary: "直前の編集" })
    }
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "changed_during_check" })
    expect(s.fake.events.get(s.fake.instanceId("gmaster", far))).toMatchObject({ status: "confirmed", summary: "直前の編集" })
    expect(s.fake.events.get("gmaster")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY"])
    expect(s.state.retired).toBe(true)
    expect(s.state.inbox).toContain("gmaster")
  })

  it("loses nothing to an edit made while it cancels: the re-read before the trim sees it, so the master is not written", async () => {
    // The edit gives the master a new version too, so the master's If-Match alone would not catch it.
    const s = retiredSeries({ covering: true, gate: true })
    const far = s.fake.anchors(s.master, Date.parse("2029-06-01T00:00:00Z")).at(-1)!
    let edited = false
    s.fake.hooks.afterWrite = request => {
      if (request.method === "DELETE" && !edited) { edited = true; s.fake.editOccurrence("gmaster", far, { summary: "取り消しの最中の編集" }) }
    }
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "changed_during_check" })
    expect(masterWrites(s.fake)).toEqual([])
    expect(s.fake.events.get(s.fake.instanceId("gmaster", far))).toMatchObject({ status: "confirmed", summary: "取り消しの最中の編集" })
    expect(s.state.inbox).toContain(s.fake.instanceId("gmaster", far))
  })

  it("refuses to trim where Google did not version the master for irori's own cancellations (point 1 does not hold here)", async () => {
    const s = retiredSeries({ gate: true })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "trim_unprotected" })
    expect(masterWrites(s.fake)).toEqual([])
    expect(s.state.note).toEqual({ reason: "trim_unprotected", count: 0 })
    expect(s.state.retired).toBe(true)
  })

  it("turns COUNT, or an end beyond the reach, into the trim's UNTIL", async () => {
    const counted = retiredSeries({ covering: true, gate: true, recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=2;COUNT=200"] })
    expect(await stopRetiredSeries(counted.io, "gmaster")).toEqual({ state: "stopped" })
    const rule = recurrenceOf(patches(counted.fake)[0])[0]
    expect(rule).toMatch(/^RRULE:FREQ=WEEKLY;INTERVAL=2;UNTIL=\d{8}T\d{6}Z$/)
    expect(rule).not.toContain("COUNT")
    const until = shiftYmd(WINDOW.end, ROLL_DAYS + 30).replace(/-/g, "") + "T000000Z"
    const ended = retiredSeries({ covering: true, gate: true, recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${until}`] })
    expect(await stopRetiredSeries(ended.io, "gmaster")).toEqual({ state: "stopped" })
    expect(recurrenceOf(patches(ended.fake)[0])).toEqual([`RRULE:FREQ=WEEKLY;UNTIL=${basicUtc(CUT_AT - 1000)}`])
  })

  it("ends an all-day series with a DATE on the JST day before the cut", async () => {
    const s = retiredSeries({ covering: true, gate: true, allDay: true, start: "2026-11-02" })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(recurrenceOf(patches(s.fake)[0])).toEqual([`RRULE:FREQ=WEEKLY;UNTIL=${shiftYmd(WINDOW.end, -1).replace(/-/g, "")}`])
    expect(live(s.fake, "2030-01-01")).toEqual([])
  })

  it("bounds an occurrence that crosses midnight by its start: the one starting before the cut stays in the series", async () => {
    const s = retiredSeries({ covering: true, gate: true, recurrence: ["RRULE:FREQ=DAILY"], start: Date.parse("2026-11-02T23:30:00+09:00"), minutes: 90 })
    const straddling = CUT_AT - 30 * 60_000
    expect(s.fake.anchors(s.master, CUT_AT)).toContain(straddling)
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(recurrenceOf(patches(s.fake)[0])).toEqual([`RRULE:FREQ=DAILY;UNTIL=${basicUtc(CUT_AT - 1000)}`])
    const kept = s.fake.instances("gmaster", FAR)
    expect(kept.at(-1)!.id).toBe(s.fake.instanceId("gmaster", straddling))
    expect(kept.at(-1)!.status).toBe("cancelled")
  })

  it("computes the end in UTC for a series kept in a DST zone", async () => {
    // Mondays 10:00 in Los Angeles; DST begins 2027-03-14, between two occurrences.
    const s = retiredSeries({ covering: true, gate: true, timeZone: "America/Los_Angeles", start: Date.parse("2026-11-02T10:00:00-08:00"), windowEnd: "2027-03-17" })
    const anchors = s.fake.anchors(s.master, Date.parse("2027-03-23T00:00:00Z"))
    expect(anchors).toContain(Date.parse("2027-03-08T18:00:00Z"))
    expect(anchors).toContain(Date.parse("2027-03-15T17:00:00Z"))
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(recurrenceOf(patches(s.fake)[0])).toEqual(["RRULE:FREQ=WEEKLY;UNTIL=20270316T145959Z"])
    expect(s.fake.instances("gmaster", FAR).at(-1)!.id).toBe(s.fake.instanceId("gmaster", Date.parse("2027-03-15T17:00:00Z")))
  })

  it("finishes after a lost reply to the trim without writing the master again", async () => {
    const s = retiredSeries({ covering: true, gate: true })
    let lost = false
    s.fake.hooks.afterWrite = request => { if (request.method === "PATCH" && !lost) { lost = true; throw new Error("socket hang up") } }
    await expect(stopRetiredSeries(s.io, "gmaster")).rejects.toThrow("socket hang up")
    expect(s.state.retired).toBe(true)
    s.fake.hooks.afterWrite = undefined
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "stopped" })
    expect(patches(s.fake)).toHaveLength(1)
    expect(s.state.stopped).toMatchObject({ etag: s.fake.events.get("gmaster")!.etag })
  })

  it("never records a stop when the trim is refused or fails", async () => {
    for (const status of [401, 403, 500]) {
      const s = retiredSeries({ covering: true, gate: true })
      s.fake.hooks.before = request => request.method === "PATCH" ? new Response(null, { status }) : undefined
      await expect(stopRetiredSeries(s.io, "gmaster")).rejects.toThrow("master trim failed")
      expect(s.state.retired).toBe(true)
      expect(s.state.stopped).toBeNull()
      expect(s.fake.events.get("gmaster")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY"])
    }
  })

  it("still does nothing for legacy copies or unsettled children, and rolls where one rule change cannot end the series", async () => {
    for (const ready of ["children_unsettled", "master_unresolved", "legacy"]) {
      const fake = new FakeGoogle("dedicated")
      const master = fake.addMaster("gmaster", { summary: "x", start: NOW, recurrence: ["RRULE:FREQ=WEEKLY"] })
      const { db } = stopDb(fake, { etag: master.etag, children: [], ready })
      expect(await stopRetiredSeries({ calendar: "dedicated", lease: "lease", marker: "owner", api: fake.api, db, now: () => NOW, trimVerified: true }, "gmaster"))
        .toEqual({ state: "waiting", reason: ready })
      expect(fake.requests).toEqual([])
    }
    const dates = retiredSeries({ covering: true, gate: true, allDay: true, start: "2026-11-10", recurrence: ["RDATE;VALUE=DATE:20261117,20270105,20280110,20290115"] })
    expect(await stopRetiredSeries(dates.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
    expect(masterWrites(dates.fake)).toEqual([])
  })
})

describe("the open-ended master (reproduced) and today's risk where Google versions the master", () => {
  it("reproduces the master that rolling leaves generating, and the gated trim that ends it", async () => {
    const closed = retiredSeries()
    for (let week = 1; week <= 10; week++) {
      expect(await stopRetiredSeries(closed.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
      closed.state.windowEnd = shiftYmd(WINDOW.end, 7 * week)
    }
    expect(closed.state.retired).toBe(true)
    expect(live(closed.fake, FAR).length).toBeGreaterThan(0)
    const open = retiredSeries({ covering: true, gate: true })
    expect(await stopRetiredSeries(open.io, "gmaster")).toEqual({ state: "stopped" })
    expect(live(open.fake, FAR)).toEqual([])
  })

  it("records a risk of the current code: if point 1 holds, the pass after rolling sees its own cancellations as master_changed", async () => {
    // Characterisation, not a desired behaviour. Whether the exchange then takes
    // the master's new version without a conflict is inferred from the SQL only.
    const s = retiredSeries({ covering: true })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "rolling" })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "master_changed" })
    expect(s.state.inbox).toEqual(["gmaster"])
  })
})
