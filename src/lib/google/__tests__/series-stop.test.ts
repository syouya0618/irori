import { describe, expect, it } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/types/database"
import { shiftYmd } from "@/lib/utils/date-jst"
import { stopRetiredSeries, type StopIo } from "../series-stop"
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
const masterWrites = (fake: FakeGoogle) => fake.writes().filter(w => w.path.endsWith("/gmaster"))

describe("stopRetiredSeries", () => {
  it("never writes the master of an endless series and leaves it unresolved", async () => {
    const s = retiredSeries()
    const before = JSON.stringify(s.fake.events.get("gmaster"))
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unsafe_to_trim" })
    expect(s.fake.writes()).toEqual([])
    expect(JSON.stringify(s.fake.events.get("gmaster"))).toBe(before)
    expect(s.state.note).toEqual({ reason: "unsafe_to_trim", count: 0 })
    expect(s.state.retired).toBe(true)
    // Unresolved is visible, not hidden: the series still generates in Google.
    expect(live(s.fake, FAR).some(event => Date.parse(event.start!.dateTime!) >= CUT_AT)).toBe(true)
  })

  it("cannot lose a spouse's edit made at any moment during the stop, because the master is not written", async () => {
    // With the pessimistic fake, any trim would cancel this exception and drop its content.
    const s = retiredSeries()
    const far = s.fake.anchors(s.master, Date.parse("2029-06-01T00:00:00Z")).at(-1)!
    s.fake.hooks.before = request => {
      if (request.path.endsWith("/instances") && request.query.get("maxResults") === "50") s.fake.editOccurrence("gmaster", far, { summary: "直前の編集" })
    }
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unsafe_to_trim" })
    expect(masterWrites(s.fake)).toEqual([])
    expect(s.fake.events.get(s.fake.instanceId("gmaster", far))).toMatchObject({ status: "confirmed", summary: "直前の編集" })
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
    expect(await stopRetiredSeries(history.io, "gmaster")).toEqual({ state: "withheld", reason: "unsafe_to_trim" })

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

  it("leaves a finite series with dates past the window unresolved rather than rewriting its dates", async () => {
    const s = retiredSeries({ allDay: true, start: "2026-11-10", recurrence: ["RDATE;VALUE=DATE:20261117,20270105,20280110,20290115"] })
    expect(await stopRetiredSeries(s.io, "gmaster")).toEqual({ state: "withheld", reason: "unsafe_to_trim" })
    expect(s.fake.writes()).toEqual([])
    expect(s.fake.events.get("gmaster")!.recurrence).toEqual(["RDATE;VALUE=DATE:20261117,20270105,20280110,20290115"])
  })
})
