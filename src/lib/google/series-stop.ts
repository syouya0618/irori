import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database, Json } from "@/lib/types/database"
import { daysBetweenYmd, isValidYmd, jstDayStartIso, shiftYmd } from "@/lib/utils/date-jst"
import { googleEventObservation } from "./managed-events"

/**
 * Stopping a retired recurring series on one dedicated Google calendar.
 *
 * The master is never deleted: a physical DELETE would discard every exception,
 * including an individual occurrence a spouse edited in Google that irori has
 * never confirmed. Instead the series is trimmed with RRULE UNTIL, and only after
 * a complete, positively-controlled enumeration shows that no unconfirmed
 * exception lies at or after the cut. Google does not document what happens to
 * exceptions past a new UNTIL, so this module assumes the worst (they are
 * cancelled and their content is unrecoverable) and therefore never places the
 * cut before a live exception. When completeness cannot be shown the stop is
 * withheld and the reason is recorded for the owner.
 *
 * Residual risk: Google offers no compare-and-swap that covers exceptions, so an
 * exception created between the final freshness check and the trim cannot be
 * prevented. It is detected afterwards and reported as `possible_loss`.
 */

type Db = SupabaseClient<Database>
type Api = (path: string, init?: RequestInit) => Promise<Response>
type When = { date?: string; dateTime?: string; timeZone?: string }
export type SeriesWire = {
  id?: string; etag?: string; status?: string; summary?: string; recurringEventId?: string; recurrence?: string[]
  start?: When; end?: When; originalStartTime?: When
  extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> }
}
export type StopIo = { calendar: string; lease: string; marker: string; api: Api; db: Db; now?: () => number }
export type StopReason =
  | "unconfirmed_exception" | "unsettled_occurrence" | "listing_incomplete" | "listing_unverified"
  | "master_changed" | "changed_during_check" | "unsupported_rule" | "possible_loss"
export type StopOutcome = { state: "stopped" | "withheld" | "waiting"; reason?: StopReason | string }

/** First excluded occurrence start. All-day series compare JST dates, timed series compare instants. */
export type Cut = { allDay: true; date: string } | { allDay: false; at: number }

const DAY_MS = 86_400_000
const MAX_PAGES = 20
const UTC_BASIC = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/
const LOCAL_BASIC = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/
const DATE_BASIC = /^(\d{4})(\d{2})(\d{2})$/

function ymdOf(basic: string): string | null {
  const m = DATE_BASIC.exec(basic)
  const ymd = m ? `${m[1]}-${m[2]}-${m[3]}` : null
  return ymd && isValidYmd(ymd) ? ymd : null
}
function utcMs(basic: string): number | null {
  const m = UTC_BASIC.exec(basic)
  if (!m) return null
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`)
  return Number.isFinite(ms) ? ms : null
}
/** Wall-clock values with TZID=Asia/Tokyo. JST has no DST, so the offset is fixed. */
function jstMs(basic: string): number | null {
  const m = LOCAL_BASIC.exec(basic)
  if (!m) return null
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}+09:00`)
  return Number.isFinite(ms) ? ms : null
}
function utcBasic(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "")
}
function jstDateOf(ms: number): string {
  return new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10)
}

/** Point in the series the comparison uses: a JST date for all-day, epoch ms for timed. */
type Point = string | number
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
export function cutInstant(cut: Cut): number {
  return cut.allDay ? Date.parse(jstDayStartIso(cut.date)) : cut.at
}
function cutText(cut: Cut): string {
  return cut.allDay ? cut.date : new Date(cut.at).toISOString()
}
function parseCut(text: unknown, allDay: boolean): Cut | null {
  if (typeof text !== "string") return null
  if (allDay) return isValidYmd(text) ? { allDay: true, date: text } : null
  const at = Date.parse(text)
  return Number.isFinite(at) ? { allDay: false, at } : null
}

/** Parse one recurrence value into a comparable point, or null when the form is unsupported. */
function valuePoint(value: string, kind: "date" | "utc" | "jst", allDay: boolean): Point | null {
  if (kind === "date") return allDay ? ymdOf(value) : null
  const ms = kind === "utc" ? utcMs(value) : jstMs(value)
  if (ms === null) return null
  return allDay ? jstDateOf(ms) : ms
}

/**
 * Restrict a recurrence (RFC 5545 lines as Google returns them) so that no
 * occurrence starts at or after `cut`. Returns null for anything this cannot
 * rewrite with certainty (EXRULE, several RRULEs, VALUE=PERIOD, foreign TZID,
 * floating UNTIL). Never extends a series: an earlier UNTIL is kept, and COUNT
 * is replaced only when the caller has observed an occurrence beyond the cut.
 */
export function trimRecurrence(lines: readonly unknown[], cut: Cut, opts: { generatesBeyondCut: boolean }) {
  const out: string[] = []
  let rrules = 0
  let changed = false
  const until = cut.allDay ? shiftYmd(cut.date, -1).replace(/-/g, "") : utcBasic(cut.at - 1000)
  for (const line of lines) {
    if (typeof line !== "string" || /[\r\n]/.test(line)) return null
    const rule = /^RRULE:(.+)$/.exec(line)
    if (rule) {
      if (++rrules > 1) return null
      const kept: string[] = []
      let existing: string | null = null
      let count = false
      for (const part of rule[1].split(";")) {
        const m = /^([A-Z-]+)=([^=;]+)$/.exec(part)
        if (!m) return null
        if (m[1] === "COUNT") { count = true; continue }
        if (m[1] === "UNTIL") { existing = m[2]; continue }
        kept.push(part)
      }
      if (!kept.some(part => part.startsWith("FREQ="))) return null
      if (count && !opts.generatesBeyondCut) return null
      if (existing !== null) {
        const point = /T/.test(existing) ? valuePoint(existing, "utc", cut.allDay) : valuePoint(existing, "date", cut.allDay)
        if (point === null) return null
        // An existing inclusive UNTIL before the cut already ends the series earlier.
        if (before(point, cut)) { out.push(line); continue }
      }
      out.push("RRULE:" + [...kept, "UNTIL=" + until].join(";"))
      changed = true
      continue
    }
    const dated = /^(RDATE|EXDATE)((?:;[A-Z-]+=[^;:]+)*):(.+)$/.exec(line)
    if (dated) {
      const params = dated[2].split(";").filter(Boolean)
      let kind: "date" | "utc" | "jst" = "utc"
      for (const param of params) {
        if (param === "VALUE=DATE") kind = "date"
        else if (param === "TZID=Asia/Tokyo") kind = "jst"
        else if (param !== "VALUE=DATE-TIME") return null
      }
      const values = dated[3].split(",")
      const points = values.map(value => valuePoint(value, kind, cut.allDay))
      if (points.some(point => point === null)) return null
      if (dated[1] === "EXDATE") { out.push(line); continue }
      const keep = values.filter((_, i) => before(points[i]!, cut))
      if (keep.length !== values.length) changed = true
      if (keep.length) out.push(dated[1] + dated[2] + ":" + keep.join(","))
      continue
    }
    return null
  }
  // An emptied recurrence would turn the master into a single event in Google
  // and may drop every exception. Keep the first occurrence as the only one.
  if (!out.some(line => line.startsWith("RRULE:") || line.startsWith("RDATE"))) {
    out.push("RRULE:FREQ=DAILY;COUNT=1")
    changed = true
  }
  return { lines: out, changed }
}

/** Compare recurrences regardless of line, part and value order. */
export function sameRecurrence(a: readonly unknown[] | undefined, b: readonly unknown[] | undefined): boolean {
  const norm = (lines: readonly unknown[] | undefined) => {
    if (!Array.isArray(lines) || !lines.every(line => typeof line === "string")) return null
    return (lines as string[]).map(line => {
      const rule = /^RRULE:(.+)$/.exec(line)
      if (rule) return "RRULE:" + rule[1].split(";").sort().join(";")
      const dated = /^([^:]+):(.+)$/.exec(line)
      return dated ? dated[1] + ":" + dated[2].split(",").sort().join(",") : line
    }).sort().join("\n")
  }
  const left = norm(a)
  return left !== null && left === norm(b)
}

function pathFor(calendar: string, id?: string) {
  return "/calendars/" + encodeURIComponent(calendar) + "/events" + (id ? "/" + encodeURIComponent(id) : "")
}

type Listing = { items: SeriesWire[]; syncToken: string | null }
/** Read every page or report why not. A page cap or a missing final token means the listing is not complete. */
async function listAll(io: StopIo, path: string, base: Record<string, string>, needSyncToken: boolean): Promise<Listing | "expired" | null> {
  const items: SeriesWire[] = []
  let page: string | null = null
  for (let n = 0; n < MAX_PAGES; n++) {
    const query = new URLSearchParams(base)
    if (page) query.set("pageToken", page)
    const response = await io.api(path + "?" + query.toString())
    if (response.status === 410) return "expired"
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
    const sync = typeof body.nextSyncToken === "string" && body.nextSyncToken ? body.nextSyncToken : null
    if (needSyncToken && !sync) return null
    return { items, syncToken: sync }
  }
  return null
}

type Child = { remote: string; bound: boolean; anchor: string; cancelled: boolean; kept: boolean; etag: string | null }
type Plan = { ready: true; etag: string; windowStart: string; windowEnd: string; plan: Json; children: Child[] }
type StoredPlan = { etag: string; lines: string[] | null; cut: string; allDay: boolean; knownCancelled: string[] }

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
  return { ready: true, etag: data.etag, windowStart: data.windowStart as string, windowEnd: data.windowEnd as string, plan: (data.plan ?? null) as Json, children }
}
function storedPlan(value: Json): StoredPlan | null {
  if (!isRecord(value) || typeof value.etag !== "string" || typeof value.cut !== "string" || typeof value.allDay !== "boolean" ||
      !Array.isArray(value.knownCancelled)) return null
  const lines = value.lines === null ? null : Array.isArray(value.lines) && value.lines.every(l => typeof l === "string") ? value.lines as string[] : undefined
  if (lines === undefined) return null
  return { etag: value.etag, lines, cut: value.cut, allDay: value.allDay, knownCancelled: (value.knownCancelled as unknown[]).filter((x): x is string => typeof x === "string") }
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

async function finalize(io: StopIo, remote: string, master: SeriesWire, stored: StoredPlan): Promise<StopOutcome> {
  const cut = parseCut(stored.cut, stored.allDay)
  if (!cut) throw new Error("invalid stored stop plan")
  const observation = googleEventObservation(master as Parameters<typeof googleEventObservation>[0], io.marker)
  if (observation.state !== "present" || !observation.doc) throw new Error("stopped master unreadable")
  // Post-check from a fresh, complete enumeration: anything at or after the cut
  // that was live before and is cancelled now was destroyed by the trim (or by a
  // concurrent edit the trim overtook). It is reported, never hidden.
  const after = await listAll(io, pathFor(io.calendar), { showDeleted: "true", maxResults: "2500" }, false)
  let warning: { reason: StopReason; count: number } | null = null
  let survivors: string[] = []
  if (after === "expired" || after === null) warning = { reason: "listing_incomplete", count: 0 }
  else {
    const known = new Set(stored.knownCancelled)
    const late = after.items.filter(item => item.recurringEventId === remote).filter(item => {
      const point = anchorPoint(item, stored.allDay)
      return point === null || !before(point, cut)
    })
    const lost = late.filter(item => item.status === "cancelled" && !known.has(item.id!))
    survivors = late.filter(item => item.status !== "cancelled").map(item => item.id!)
    if (lost.length) warning = { reason: "possible_loss", count: lost.length }
    else if (survivors.length) warning = { reason: "unconfirmed_exception", count: survivors.length }
  }
  const ok = await record(io, remote, "stopped", {
    etag: master.etag!, doc: observation.doc as Json, enqueue: survivors.slice(0, 250),
    ...(warning ? { reason: warning.reason, count: warning.count } : {}),
  })
  if (!ok) return { state: "waiting", reason: "not_retiring" }
  return { state: "stopped", ...(warning ? { reason: warning.reason } : {}) }
}

/**
 * Advance the stop of one retired master by at most one trim. Safe to repeat:
 * every write is conditional (If-Match) and the plan is durable before it.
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
  const allDay = typeof master.start?.date === "string"
  const stored = storedPlan(plan.plan)
  if (master.etag !== plan.etag) {
    // A trim whose reply was lost may have landed. Recognise our own write by its
    // planned recurrence; never compute a new cut while that is possible.
    if (stored && stored.lines && stored.etag === plan.etag && stored.allDay === allDay && sameRecurrence(master.recurrence, stored.lines)) {
      return finalize(io, remote, master, stored)
    }
    return withhold(io, remote, "master_changed", { enqueue: [remote], abandon: true })
  }
  const observed = googleEventObservation(master as Parameters<typeof googleEventObservation>[0], io.marker)
  if (observed.state !== "present" || !Array.isArray(master.recurrence)) return withhold(io, remote, "unsupported_rule")

  // 1. Complete enumeration of masters and exceptions (singleEvents=false). This
  //    is the only listing that covers exceptions outside the sync window.
  const scan = await listAll(io, pathFor(io.calendar), { showDeleted: "true", maxResults: "2500" }, true)
  if (scan === "expired" || scan === null) return withhold(io, remote, "listing_incomplete")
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

  // 2. Every live exception the trim or the deletion could touch must be one the
  //    owner confirmed keeping, at that exact version. History wholly before the
  //    window (original and actual start) is neither trimmed nor deleted.
  const windowStartCut: Cut = allDay ? { allDay: true, date: plan.windowStart } : { allDay: false, at: Date.parse(jstDayStartIso(plan.windowStart)) }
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
  const windowCut: Cut = allDay ? { allDay: true, date: plan.windowEnd } : { allDay: false, at: Date.parse(jstDayStartIso(plan.windowEnd)) }
  let cut = windowCut
  for (const item of exceptions) if (item.status !== "cancelled") cut = after(anchorPoint(item, allDay)!, cut)
  for (const child of plan.children) {
    if (!child.kept) continue
    const point = allDay ? (isValidYmd(child.anchor) ? child.anchor : null) : Date.parse(child.anchor)
    if (point === null || (typeof point === "number" && !Number.isFinite(point))) return withhold(io, remote, "listing_unverified")
    cut = after(point, cut)
  }
  const first = pointOf(master.start, allDay)
  if (cutInstant(cut) <= now + DAY_MS || first === null || !before(first, cut)) return withhold(io, remote, "unsupported_rule")

  // 4. Every occurrence before the cut must already be cancelled or confirmed kept.
  //    Plain generated instances past the window are cancelled one by one with
  //    their own ETag; anything unsettled inside the window goes back to the queue.
  const range = await listAll(io, pathFor(io.calendar, remote) + "/instances", {
    showDeleted: "true", maxResults: "2500", timeMin: jstDayStartIso(plan.windowStart), timeMax: new Date(cutInstant(cut)).toISOString(),
  }, false)
  if (range === "expired" || range === null) return withhold(io, remote, "listing_incomplete")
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
    if (before(point, windowCut)) unsettled.push(instance.id!)
    else toCancel.push(instance)
  }
  if (unsettled.length) return withhold(io, remote, "unsettled_occurrence", { count: unsettled.length, enqueue: unsettled })

  // 5. Does the series still generate at or after the cut?
  const probe = await io.api(pathFor(io.calendar, remote) + "/instances?" + new URLSearchParams({ timeMin: new Date(cutInstant(cut)).toISOString(), maxResults: "1" }).toString())
  if (!probe.ok) throw new Error("series probe failed")
  const probed = await probe.json()
  if (!Array.isArray(probed?.items)) throw new Error("invalid series probe")
  let lines: string[] | null = null
  if (probed.items.length > 0) {
    const trimmed = trimRecurrence(master.recurrence, cut, { generatesBeyondCut: true })
    if (!trimmed || !trimmed.changed) return withhold(io, remote, "unsupported_rule")
    lines = trimmed.lines
  }

  // 6. Durable intent before any write, keyed to the master version retirement saw.
  const knownCancelled = [...exceptions.filter(item => item.status === "cancelled").map(item => item.id!), ...toCancel.map(item => item.id!)]
  const next: StoredPlan = { etag: plan.etag, lines, cut: cutText(cut), allDay, knownCancelled }
  if (!(await record(io, remote, "plan", next as unknown as Record<string, Json>))) return { state: "waiting", reason: "not_retiring" }

  for (const instance of toCancel) {
    const removed = await io.api(pathFor(io.calendar, instance.id) + "?sendUpdates=none", { method: "DELETE", headers: { "If-Match": instance.etag! } })
    if ([409, 412].includes(removed.status)) return withhold(io, remote, "changed_during_check", { enqueue: [instance.id!] })
    if (!removed.ok && ![404, 410].includes(removed.status)) throw new Error("occurrence cancellation failed")
  }

  // 7. Freshness: nothing about this series may have changed since the enumeration,
  //    except the cancellations just made. This shrinks, but cannot close, the gap.
  const fresh = await listAll(io, pathFor(io.calendar), { syncToken: scan.syncToken!, showDeleted: "true" }, false)
  if (fresh === "expired" || fresh === null) return withhold(io, remote, "changed_during_check")
  const ours = new Set(toCancel.map(item => item.id!))
  if (fresh.items.some(item => item.id === remote || (item.recurringEventId === remote && !(ours.has(item.id!) && item.status === "cancelled")))) {
    return withhold(io, remote, "changed_during_check")
  }

  if (!lines) return finalize(io, remote, master, next)
  // 8. The trim itself, conditional on the master version retirement recorded.
  const saved = await io.api(pathFor(io.calendar, remote) + "?sendUpdates=none", {
    method: "PATCH", headers: { "If-Match": plan.etag }, body: JSON.stringify({ recurrence: lines }),
  })
  if ([409, 412].includes(saved.status)) return withhold(io, remote, "master_changed", { enqueue: [remote], abandon: true })
  if (!saved.ok) throw new Error("series trim failed")
  const trimmed = await saved.json() as SeriesWire
  if (trimmed?.id !== remote || typeof trimmed.etag !== "string" || !sameRecurrence(trimmed.recurrence, lines)) throw new Error("unexpected trim result")
  return finalize(io, remote, trimmed, next)
}
