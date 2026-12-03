import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database, Json } from "@/lib/types/database"
import { daysBetweenYmd, isValidYmd, jstDayStartIso, shiftYmd } from "@/lib/utils/date-jst"
import { googleEventObservation } from "./managed-events"

/**
 * Finishing the deletion of a retired recurring series on one dedicated Google calendar.
 *
 * irori writes to Google only where the write is a compare-and-swap on exactly
 * the data it could destroy: one occurrence at a time, conditional on that
 * occurrence's own ETag. The master is never written. Neither a DELETE nor a
 * trim (RRULE UNTIL) of the master can be made conditional on its exceptions:
 * Google offers no compare-and-swap that covers them, so a spouse's edit to an
 * individual occurrence made just before the write could be lost (re-audited
 * 2026-12-02, docs/runbooks/google-series-stop.md). A warning afterwards is
 * not protection, so that path does not exist.
 *
 * Consequently a series that still generates occurrences is never ended by
 * irori. Instead each pass cancels, one by one with their own ETags, the plain
 * generated occurrences from the end of the sync window to ROLL_DAYS beyond it
 * (`rolling`). The window advances weekly into occurrences that are already
 * cancelled, which the worker drops as carrying no data, so no never-observed
 * occurrence becomes a conflict while the stop keeps ahead. Occurrences further
 * out stay in Google; the owner is told so and how to end the series there.
 * Once the series no longer generates past the reach, the remaining plain
 * occurrences are cancelled and the stop is recorded. Before any of that, a
 * complete, positively-controlled enumeration must show that every live
 * exception the deletion could touch is one the owner confirmed at that exact
 * version; otherwise it goes back to the queue, where it becomes an owner decision.
 */

type Db = SupabaseClient<Database>
type Api = (path: string, init?: RequestInit) => Promise<Response>
type When = { date?: string; dateTime?: string; timeZone?: string }
export type SeriesWire = {
  id?: string; etag?: string; status?: string; summary?: string; recurringEventId?: string; recurrence?: string[]
  start?: When; end?: When; originalStartTime?: When
  extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> }
}
/**
 * `deadline` (epoch ms of the wall clock) bounds the cancellations of one pass:
 * after the first one, no further DELETE starts past it, and the rest waits for
 * the next pass. `now` is the logical date used for the cut (tests fix it).
 */
export type StopIo = { calendar: string; lease: string; marker: string; api: Api; db: Db; now?: () => number; deadline?: number }
export type StopReason =
  | "unconfirmed_exception" | "unsettled_occurrence" | "listing_incomplete" | "listing_unverified"
  | "master_changed" | "changed_during_check" | "unsupported_rule" | "rolling"
export type StopOutcome = { state: "stopped" | "withheld" | "waiting"; reason?: StopReason | string }

/** First occurrence start not covered. All-day series compare JST dates, timed series compare instants. */
type Cut = { allDay: true; date: string } | { allDay: false; at: number }
type Point = string | number

const DAY_MS = 86_400_000
const MAX_PAGES = 20
/**
 * How far past the sync window the plain occurrences of a still-generating
 * series are cancelled ahead. The window moves about 7 days per week, so this
 * keeps ahead while the stop is held up (by conflicts or failures) for up to
 * about 7 weeks; only after that do never-observed occurrences reach the window
 * and become conflicts again. The settings copy says "約 2 か月先".
 */
export const ROLL_DAYS = 56
/** Upper bound of cancellations in one pass; the rest continues next pass. */
export const MAX_CANCEL_PER_PASS = 60

function before(point: Point, cut: Cut): boolean {
  return cut.allDay ? typeof point === "string" && point < cut.date : typeof point === "number" && point < cut.at
}
function pointOf(when: When | undefined, allDay: boolean): Point | null {
  if (allDay) return isValidYmd(when?.date) ? when!.date! : null
  const ms = Date.parse(when?.dateTime ?? "")
  return Number.isFinite(ms) ? ms : null
}
function after(point: Point, cut: Cut): Cut {
  if (cut.allDay) {
    const next = shiftYmd(point as string, 1)
    return next > cut.date ? { allDay: true, date: next } : cut
  }
  const next = (point as number) + 1000
  return next > cut.at ? { allDay: false, at: next } : cut
}
function later(a: Cut, b: Cut): Cut {
  return cutInstant(a) >= cutInstant(b) ? a : b
}
function cutInstant(cut: Cut): number {
  return cut.allDay ? Date.parse(jstDayStartIso(cut.date)) : cut.at
}
function cutText(cut: Cut): string {
  return cut.allDay ? cut.date : new Date(cut.at).toISOString()
}
function windowCut(ymd: string, allDay: boolean): Cut {
  return allDay ? { allDay: true, date: ymd } : { allDay: false, at: Date.parse(jstDayStartIso(ymd)) }
}

function pathFor(calendar: string, id?: string) {
  return "/calendars/" + encodeURIComponent(calendar) + "/events" + (id ? "/" + encodeURIComponent(id) : "")
}

type Listing = { items: SeriesWire[]; syncToken: string | null }
/** Read every page or report why not. A page cap or a missing final token means the listing is not complete. */
async function listAll(io: StopIo, path: string, base: Record<string, string>, needSyncToken: boolean): Promise<Listing | null> {
  const items: SeriesWire[] = []
  let page: string | null = null
  for (let n = 0; n < MAX_PAGES; n++) {
    const query = new URLSearchParams(base)
    if (page) query.set("pageToken", page)
    const response = await io.api(path + "?" + query.toString())
    if (response.status === 410) return null
    if (!response.ok) throw new Error("series listing failed")
    const body = await response.json()
    if (!Array.isArray(body?.items)) throw new Error("invalid series listing")
    for (const item of body.items) {
      if (typeof item?.id !== "string" || !item.id) throw new Error("invalid event on series listing")
      items.push(item)
    }
    const next = body.nextPageToken
    if (next !== undefined) {
      if (typeof next !== "string" || !next || next === page) throw new Error("invalid series page token")
      page = next
      continue
    }
    const syncToken = typeof body.nextSyncToken === "string" && body.nextSyncToken ? body.nextSyncToken : null
    if (needSyncToken && !syncToken) return null
    return { items, syncToken }
  }
  return null
}

type Child = { remote: string; bound: boolean; anchor: string; cancelled: boolean; kept: boolean; etag: string | null }
type Plan = { ready: true; etag: string; windowStart: string; windowEnd: string; children: Child[] }

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}
function readPlan(data: unknown): Plan | { ready: false; reason: string } {
  if (!isRecord(data) || typeof data.ready !== "boolean") throw new Error("stop plan unavailable")
  if (!data.ready) return { ready: false, reason: typeof data.reason === "string" ? data.reason : "unknown" }
  if (typeof data.etag !== "string" || !isValidYmd(data.windowStart as string) || !isValidYmd(data.windowEnd as string) ||
      !Array.isArray(data.children)) throw new Error("incomplete stop plan")
  const children = data.children.map(raw => {
    if (!isRecord(raw) || typeof raw.remote !== "string" || typeof raw.anchor !== "string") throw new Error("incomplete stop plan")
    return { remote: raw.remote, bound: raw.bound === true, anchor: raw.anchor, cancelled: raw.cancelled === true,
      kept: raw.kept === true, etag: typeof raw.etag === "string" ? raw.etag : null }
  })
  return { ready: true, etag: data.etag, windowStart: data.windowStart as string, windowEnd: data.windowEnd as string, children }
}

async function record(io: StopIo, remote: string, step: "plan" | "withhold" | "stopped", payload: Record<string, Json>) {
  const { data, error } = await io.db.rpc("google_managed_stop_record", { p_calendar: io.calendar, p_lease: io.lease, p_remote: remote, p_step: step, p_payload: payload })
  if (error) throw new Error("stop record failed")
  return data === true
}

async function withhold(io: StopIo, remote: string, reason: StopReason, extra: { count?: number; enqueue?: string[]; abandon?: boolean } = {}): Promise<StopOutcome> {
  await record(io, remote, "withhold", { reason, count: extra.count ?? 0, enqueue: (extra.enqueue ?? []).slice(0, 250), abandon: extra.abandon === true })
  return { state: "withheld", reason }
}

function anchorPoint(item: SeriesWire, allDay: boolean): Point | null {
  return pointOf(item.originalStartTime, allDay)
}

/** A plain generated instance: not moved and with the master's title and length. */
function matchesPattern(instance: SeriesWire, master: SeriesWire, allDay: boolean): boolean {
  const start = pointOf(instance.start, allDay)
  const original = anchorPoint(instance, allDay)
  if (start === null || original === null || start !== original) return false
  if ((instance.summary ?? "") !== (master.summary ?? "")) return false
  const length = (w: SeriesWire) => allDay
    ? (isValidYmd(w.start?.date) && isValidYmd(w.end?.date) ? daysBetweenYmd(w.start!.date!, w.end!.date!) ?? NaN : NaN)
    : Date.parse(w.end?.dateTime ?? "") - Date.parse(w.start?.dateTime ?? "")
  const a = length(instance)
  return Number.isFinite(a) && a === length(master)
}

/**
 * Advance the deletion of one retired master. Safe to repeat: the only Google
 * writes are occurrence cancellations conditional on that occurrence's ETag.
 */
export async function stopRetiredSeries(io: StopIo, remote: string): Promise<StopOutcome> {
  const now = io.now ? io.now() : Date.now()
  const { data, error } = await io.db.rpc("google_managed_stop_plan", { p_calendar: io.calendar, p_lease: io.lease, p_remote: remote })
  if (error) throw new Error("stop plan unavailable")
  const plan = readPlan(data)
  if (!plan.ready) return { state: "waiting", reason: plan.reason }

  const response = await io.api(pathFor(io.calendar, remote))
  if ([404, 410].includes(response.status)) return withhold(io, remote, "master_changed", { enqueue: [remote], abandon: true })
  if (!response.ok) throw new Error("master lookup failed")
  const master = await response.json() as SeriesWire
  if (master?.id !== remote) throw new Error("invalid master identity")
  if (master.status === "cancelled" || typeof master.etag !== "string") return withhold(io, remote, "master_changed", { enqueue: [remote], abandon: true })
  // A Google-side change to the series (including an end date the owner set)
  // is an ordinary observation first: the exchange decides whether it conflicts.
  if (master.etag !== plan.etag) return withhold(io, remote, "master_changed", { enqueue: [remote], abandon: true })
  const allDay = typeof master.start?.date === "string"
  const observed = googleEventObservation(master as Parameters<typeof googleEventObservation>[0], io.marker)
  if (observed.state !== "present" || !Array.isArray(master.recurrence)) return withhold(io, remote, "unsupported_rule")

  // 1. Complete enumeration of masters and exceptions (singleEvents=false), the
  //    only listing that covers exceptions outside the sync window.
  const scan = await listAll(io, pathFor(io.calendar), { showDeleted: "true", maxResults: "2500" }, true)
  if (scan === null) return withhold(io, remote, "listing_incomplete")
  const listedMaster = scan.items.find(item => item.id === remote)
  if (!listedMaster || listedMaster.status === "cancelled" || listedMaster.etag !== master.etag) return withhold(io, remote, "listing_unverified")
  const exceptions = scan.items.filter(item => item.recurringEventId === remote)
  const byId = new Map(exceptions.map(item => [item.id!, item]))
  // Positive control: occurrences irori itself cancelled must appear as cancelled
  // exceptions. Without one, an empty exception list proves nothing.
  const cancelledChildren = plan.children.filter(child => child.bound && child.cancelled)
  if (!cancelledChildren.length || cancelledChildren.some(child => byId.get(child.remote)?.status !== "cancelled")) {
    return withhold(io, remote, "listing_unverified")
  }
  if (exceptions.some(item => anchorPoint(item, allDay) === null)) return withhold(io, remote, "listing_unverified")

  // 2. Every live exception the deletion could touch must be one the owner
  //    confirmed keeping, at that exact version. History wholly before the
  //    window (original and actual start) is never touched.
  const windowStartCut = windowCut(plan.windowStart, allDay)
  const history = (item: SeriesWire) => {
    const original = anchorPoint(item, allDay)
    const actual = pointOf(item.start, allDay)
    return original !== null && actual !== null && before(original, windowStartCut) && before(actual, windowStartCut)
  }
  const kept = new Map(plan.children.filter(child => child.kept).map(child => [child.remote, child]))
  const unconfirmed = exceptions.filter(item => item.status !== "cancelled" && !history(item) && kept.get(item.id!)?.etag !== item.etag)
  if (unconfirmed.length) {
    return withhold(io, remote, "unconfirmed_exception", { count: unconfirmed.length, enqueue: unconfirmed.map(item => item.id!) })
  }

  // 3. The cut: the end of the materialized window, moved past every kept occurrence.
  const windowEndCut = windowCut(plan.windowEnd, allDay)
  let cut = windowEndCut
  for (const item of exceptions) if (item.status !== "cancelled") cut = after(anchorPoint(item, allDay)!, cut)
  for (const child of plan.children) {
    if (!child.kept) continue
    const point = allDay ? (isValidYmd(child.anchor) ? child.anchor : null) : Date.parse(child.anchor)
    if (point === null || (typeof point === "number" && !Number.isFinite(point))) return withhold(io, remote, "listing_unverified")
    cut = after(point, cut)
  }
  const first = pointOf(master.start, allDay)
  if (cutInstant(cut) <= now + DAY_MS || first === null || !before(first, cut)) return withhold(io, remote, "unsupported_rule")
  // The reach: plain occurrences are cancelled up to here in this pass, so the
  // window never advances into one irori has not already cancelled.
  const reach = later(cut, windowCut(shiftYmd(plan.windowEnd, ROLL_DAYS), allDay))

  // 4. Every occurrence before the reach must already be cancelled, confirmed
  //    kept, or plain. Plain generated instances past the window are cancelled
  //    one by one with their own ETag; anything unsettled inside the window goes
  //    back to the queue.
  const range = await listAll(io, pathFor(io.calendar, remote) + "/instances", {
    showDeleted: "true", maxResults: "2500", timeMin: jstDayStartIso(plan.windowStart), timeMax: new Date(cutInstant(reach)).toISOString(),
  }, false)
  if (range === null) return withhold(io, remote, "listing_incomplete")
  const toCancel: SeriesWire[] = []
  const unsettled: string[] = []
  for (const instance of range.items) {
    if (instance.recurringEventId !== remote) return withhold(io, remote, "listing_unverified")
    if (instance.status === "cancelled" || byId.has(instance.id!)) continue
    // Independent observation: a modified instance must have been in the exception list.
    if (!matchesPattern(instance, master, allDay)) return withhold(io, remote, "listing_unverified")
    if (kept.has(instance.id!)) continue
    const point = anchorPoint(instance, allDay)
    if (point === null || typeof instance.etag !== "string" || !instance.etag) return withhold(io, remote, "listing_unverified")
    if (before(point, windowEndCut)) unsettled.push(instance.id!)
    else toCancel.push(instance)
  }
  if (unsettled.length) return withhold(io, remote, "unsettled_occurrence", { count: unsettled.length, enqueue: unsettled })
  // Nearest first: a pass cut short must leave the gap at the far end, never next to the window.
  const at = (item: SeriesWire) => cutInstant(allDay ? { allDay: true, date: anchorPoint(item, true) as string } : { allDay: false, at: anchorPoint(item, false) as number })
  toCancel.sort((a, b) => at(a) - at(b))

  // 5. Does the series still generate at or after the reach? Ending it would
  //    need a write to the master, which cannot be made safe, so irori only
  //    keeps ahead of the window (`rolling`). A kept exception moved past the
  //    reach is not generation; anything else is.
  const probe = await io.api(pathFor(io.calendar, remote) + "/instances?" + new URLSearchParams({ timeMin: new Date(cutInstant(reach)).toISOString(), maxResults: "50" }).toString())
  if (!probe.ok) throw new Error("series probe failed")
  const probed = await probe.json()
  if (!Array.isArray(probed?.items)) throw new Error("invalid series probe")
  const generated = (probed.items as SeriesWire[]).filter(item => !byId.has(item.id ?? "") && !kept.has(item.id ?? ""))
  const generating = generated.length > 0 || probed.items.length >= 50 || typeof probed.nextPageToken === "string"
  if (generating && !toCancel.length) return withhold(io, remote, "rolling")

  // 5b. Nothing in this series may have changed since the enumeration. An edit
  //     that leaves title and time alone (say, only the description) looks
  //     plain on the range listing and carries a fresh ETag there, so its own
  //     If-Match would not save it. After this read, any edit changes the ETag
  //     the cancellation is conditional on (runbook point 3) and fails with 412.
  const since = await listAll(io, pathFor(io.calendar), { syncToken: scan.syncToken!, showDeleted: "true", maxResults: "2500" }, true)
  if (since === null) return withhold(io, remote, "listing_incomplete")
  const touched = since.items.filter(item => item.id === remote || item.recurringEventId === remote)
  if (touched.length) return withhold(io, remote, "changed_during_check", { enqueue: touched.map(item => item.id!) })

  // 6. Only per-occurrence compare-and-swap writes remain, earliest first and
  //    bounded per pass; whatever is left continues next pass.
  const batch = toCancel.slice(0, MAX_CANCEL_PER_PASS)
  if (!(await record(io, remote, "plan", { etag: plan.etag, lines: null, cut: cutText(reach), allDay, knownCancelled: batch.map(item => item.id!) }))) {
    return { state: "waiting", reason: "not_retiring" }
  }
  let done = 0
  for (const instance of batch) {
    if (done > 0 && io.deadline !== undefined && Date.now() > io.deadline) break
    const removed = await io.api(pathFor(io.calendar, instance.id) + "?sendUpdates=none", { method: "DELETE", headers: { "If-Match": instance.etag! } })
    if ([409, 412].includes(removed.status)) return withhold(io, remote, "changed_during_check", { enqueue: [instance.id!] })
    if (!removed.ok && ![404, 410].includes(removed.status)) throw new Error("occurrence cancellation failed")
    done++
  }
  if (generating || done < toCancel.length) return withhold(io, remote, "rolling")
  if (!(await record(io, remote, "stopped", { etag: master.etag, doc: observed.doc as Json }))) return { state: "waiting", reason: "not_retiring" }
  return { state: "stopped" }
}
