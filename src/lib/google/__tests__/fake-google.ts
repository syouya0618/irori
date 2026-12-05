/**
 * Stateful in-memory model of the parts of Google Calendar v3 the series stop
 * relies on. No such fake existed in the repository before; earlier tests stub
 * single responses. Where Google's behaviour is undocumented this model takes the
 * pessimistic reading, so a test that passes here passes for the worst case:
 *   - trimming a master (RRULE UNTIL) cancels every exception past the new end
 *     and drops its content;
 *   - editing an exception does not change the master's ETag (unless a test sets
 *     `masterEtagCoversExceptions`, the reading under which the gated trim is safe);
 *   - a recurrence that would start no occurrence is rejected.
 * Timed series are expanded on the wall clock of the master's time zone (so DST
 * moves the UTC instant), as Google documents for `start.timeZone`.
 */
type When = { date?: string; dateTime?: string; timeZone?: string }
export type FakeEvent = {
  id: string; etag: string; status: "confirmed" | "cancelled"; summary?: string; start?: When; end?: When
  recurrence?: string[]; recurringEventId?: string; originalStartTime?: When; htmlLink?: string
  extendedProperties?: { private?: Record<string, string>; shared?: Record<string, string> }
}

const formats = new Map<string, Intl.DateTimeFormat>()
/** Offset (ms) of `zone` from UTC at the instant `ms`. */
function zoneOffset(ms: number, zone: string): number {
  if (zone === "Asia/Tokyo") return 9 * 3_600_000
  let format = formats.get(zone)
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit",
      day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    formats.set(zone, format)
  }
  const parts = Object.fromEntries(format.formatToParts(new Date(ms)).map(part => [part.type, part.value]))
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)) - Math.floor(ms / 1000) * 1000
}
/** The same wall-clock time `days` later in `zone`. */
function addZonedDays(ms: number, days: number, zone: string): number {
  if (zone === "Asia/Tokyo") return ms + days * DAY
  const wall = ms + zoneOffset(ms, zone) + days * DAY
  let guess = wall - zoneOffset(wall, zone)
  guess = wall - zoneOffset(guess, zone)
  return guess
}
type Point = string | number
export type FakeRequest = { method: string; path: string; query: URLSearchParams; ifMatch: string | null; body: unknown }
type Hook = (request: FakeRequest) => Response | void | Promise<Response | void>

const DAY = 86_400_000
function basic(point: Point) {
  return typeof point === "string" ? point.replace(/-/g, "") : new Date(point).toISOString().replace(/\.\d{3}Z$/, "Z").replace(/[-:]/g, "")
}
function shift(ymd: string, days: number) {
  const [y, m, d] = ymd.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}
function parseBasic(value: string, allDay: boolean): Point {
  if (/^\d{8}$/.test(value)) return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
  const ms = Date.parse(`${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(9, 11)}:${value.slice(11, 13)}:${value.slice(13, 15)}Z`)
  return allDay ? new Date(ms + 9 * 3_600_000).toISOString().slice(0, 10) : ms
}
function when(point: Point): When {
  return typeof point === "string" ? { date: point } : { dateTime: new Date(point).toISOString() }
}

export class FakeGoogle {
  readonly events = new Map<string, FakeEvent>()
  readonly requests: FakeRequest[] = []
  private seq = 1
  private etags = 1
  private log: { seq: number; id: string }[] = []
  expiredBefore = 0
  hideExceptionsInListing = false
  /** Point 1 holds: creating, changing or cancelling an occurrence gives its master a new ETag. */
  masterEtagCoversExceptions = false
  hooks: { before?: Hook; afterWrite?: Hook } = {}
  /** The version generated occurrences derive their ETags from; changes only with a write to the master itself. */
  private readonly seriesVersion = new Map<string, string>()

  constructor(readonly calendar: string) {}

  private nextEtag() { return `"e${this.etags++}"` }
  private touch(id: string) { this.log.push({ seq: ++this.seq, id }) }
  private occurrenceChanged(masterId: string | undefined) {
    const master = masterId ? this.events.get(masterId) : undefined
    if (!this.masterEtagCoversExceptions || !master) return
    this.events.set(master.id, { ...master, etag: this.nextEtag() })
    this.touch(master.id)
  }
  htmlLink(id: string) { return "https://calendar.google.com/calendar/event?eid=" + Buffer.from(id + " " + this.calendar).toString("base64url") }

  addMaster(id: string, input: { summary: string; start: Point; minutes?: number; days?: number; recurrence: string[]; marker?: string; timeZone?: string }) {
    const allDay = typeof input.start === "string"
    const zone = input.timeZone ?? "Asia/Tokyo"
    const end = allDay ? shift(input.start as string, input.days ?? 1) : (input.start as number) + (input.minutes ?? 60) * 60_000
    const event: FakeEvent = { id, etag: this.nextEtag(), status: "confirmed", summary: input.summary,
      start: { ...when(input.start), ...(allDay ? {} : { timeZone: zone }) }, end: { ...when(end), ...(allDay ? {} : { timeZone: zone }) },
      recurrence: [...input.recurrence], htmlLink: this.htmlLink(id), ...(input.marker ? { extendedProperties: { private: { iroriMirror: input.marker } } } : {}) }
    this.events.set(id, event)
    this.seriesVersion.set(id, event.etag)
    this.touch(id)
    return event
  }

  private allDay(master: FakeEvent) { return typeof master.start?.date === "string" }
  private duration(master: FakeEvent): number {
    return this.allDay(master) ? (Date.parse(master.end!.date!) - Date.parse(master.start!.date!)) / DAY : Date.parse(master.end!.dateTime!) - Date.parse(master.start!.dateTime!)
  }

  /** Occurrence anchors of a master in order, up to `limit` or past `until`. */
  anchors(master: FakeEvent, until?: Point, limit = 3000): Point[] {
    const allDay = this.allDay(master)
    const first: Point = allDay ? master.start!.date! : Date.parse(master.start!.dateTime!)
    const out: Point[] = [first]
    const lines = master.recurrence ?? []
    for (const line of lines) {
      const rdate = /^RDATE[^:]*:(.+)$/.exec(line)
      if (rdate) out.push(...rdate[1].split(",").map(value => parseBasic(value, allDay)))
    }
    const rule = lines.map(line => /^RRULE:(.+)$/.exec(line)).find(Boolean)
    if (rule) {
      const parts = new Map(rule[1].split(";").map(part => part.split("=") as [string, string]))
      const step = (parts.get("FREQ") === "WEEKLY" ? 7 : parts.get("FREQ") === "DAILY" ? 1 : NaN) * Number(parts.get("INTERVAL") ?? 1)
      if (!Number.isFinite(step)) throw new Error("fake supports DAILY/WEEKLY only")
      const count = parts.has("COUNT") ? Number(parts.get("COUNT")) : Infinity
      const end = parts.has("UNTIL") ? parseBasic(parts.get("UNTIL")!, allDay) : null
      let current = first
      for (let n = 1; n < count && out.length < limit; n++) {
        current = typeof current === "string" ? shift(current, step) : addZonedDays(first as number, n * step, master.start!.timeZone ?? "Asia/Tokyo")
        if (end !== null && current > end) break
        if (until !== undefined && current > until) break
        out.push(current)
      }
    }
    const sorted = [...new Set(out)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    return until === undefined ? sorted : sorted.filter(point => point <= until)
  }

  instanceId(masterId: string, point: Point) { return masterId + "_" + basic(point) }

  private generated(master: FakeEvent, point: Point): FakeEvent {
    const allDay = this.allDay(master)
    const end: Point = allDay ? shift(point as string, this.duration(master)) : (point as number) + this.duration(master)
    const id = this.instanceId(master.id, point)
    return { id, etag: `"g-${this.seriesVersion.get(master.id) ?? master.etag}-${basic(point)}"`, status: "confirmed", summary: master.summary,
      start: when(point), end: when(end), recurringEventId: master.id, originalStartTime: when(point), htmlLink: this.htmlLink(id) }
  }

  private exceptionsOf(masterId: string) {
    return [...this.events.values()].filter(event => event.recurringEventId === masterId)
  }

  /** Expanded instances (exceptions override generated ones), ordered by anchor. */
  instances(masterId: string, until: Point): FakeEvent[] {
    const master = this.events.get(masterId)!
    const allDay = this.allDay(master)
    const byAnchor = new Map<Point, FakeEvent>()
    for (const point of this.anchors(master, until)) byAnchor.set(point, this.generated(master, point))
    for (const exception of this.exceptionsOf(masterId)) {
      const point: Point = allDay ? exception.originalStartTime!.date! : Date.parse(exception.originalStartTime!.dateTime!)
      if (byAnchor.has(point)) byAnchor.set(point, exception)
    }
    return [...byAnchor.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(entry => entry[1])
  }

  private resolveInstance(id: string): { master: FakeEvent; point: Point } | null {
    const at = id.lastIndexOf("_")
    if (at < 0) return null
    const master = this.events.get(id.slice(0, at))
    if (!master || master.status === "cancelled" || !master.recurrence) return null
    const point = parseBasic(id.slice(at + 1), this.allDay(master))
    return this.anchors(master, point).includes(point) ? { master, point } : null
  }

  /** A Google-side edit of one occurrence (e.g. by a spouse). Touches the master ETag only under `masterEtagCoversExceptions`. */
  editOccurrence(masterId: string, point: Point, patch: Partial<Pick<FakeEvent, "summary" | "start" | "end">>) {
    const id = this.instanceId(masterId, point)
    const base = this.events.get(id) ?? this.generated(this.events.get(masterId)!, point)
    const next = { ...base, ...patch, etag: this.nextEtag(), status: "confirmed" as const }
    this.events.set(id, next)
    this.touch(id)
    this.occurrenceChanged(masterId)
    return next
  }
  cancelOccurrence(masterId: string, point: Point) {
    const id = this.instanceId(masterId, point)
    const base = this.events.get(id) ?? this.generated(this.events.get(masterId)!, point)
    const next: FakeEvent = { id, etag: this.nextEtag(), status: "cancelled", recurringEventId: masterId, originalStartTime: base.originalStartTime }
    this.events.set(id, next)
    this.touch(id)
    this.occurrenceChanged(masterId)
    return next
  }

  private list(query: URLSearchParams): Response {
    if (query.get("singleEvents") === "true") throw new Error("fake lists only singleEvents=false")
    const showDeleted = query.get("showDeleted") === "true"
    const visible = (event: FakeEvent) => showDeleted || event.status !== "cancelled"
    let items: FakeEvent[]
    const token = query.get("syncToken")
    if (token !== null) {
      if (Number(token) < this.expiredBefore) return new Response(null, { status: 410 })
      const ids = new Set(this.log.filter(change => change.seq > Number(token)).map(change => change.id))
      items = [...ids].map(id => this.events.get(id)).filter((event): event is FakeEvent => Boolean(event))
    } else {
      items = [...this.events.values()].filter(visible).filter(event => !(this.hideExceptionsInListing && event.recurringEventId))
    }
    const size = Number(query.get("maxResults") ?? 250)
    const offset = Number(query.get("pageToken") ?? 0)
    const page = items.slice(offset, offset + size)
    const more = offset + size < items.length
    return Response.json({ items: page, ...(more ? { nextPageToken: String(offset + size) } : { nextSyncToken: String(this.seq) }) })
  }

  private listInstances(masterId: string, query: URLSearchParams): Response {
    const master = this.events.get(masterId)
    if (!master || !master.recurrence) return new Response(null, { status: 404 })
    const allDay = this.allDay(master)
    const minMs = query.has("timeMin") ? Date.parse(query.get("timeMin")!) : -Infinity
    const maxMs = query.has("timeMax") ? Date.parse(query.get("timeMax")!) : Infinity
    const size = Number(query.get("maxResults") ?? 250)
    const showDeleted = query.get("showDeleted") === "true"
    const bound: Point | undefined = Number.isFinite(maxMs) ? (allDay ? new Date(maxMs + 9 * 3_600_000).toISOString().slice(0, 10) : maxMs) : undefined
    const instants = (w: When | undefined) => w?.date ? Date.parse(w.date + "T00:00:00+09:00") : Date.parse(w?.dateTime ?? "")
    const all = this.instances(masterId, bound ?? (allDay ? "9999-12-31" : 253_402_300_799_000)).filter(event => {
      if (!showDeleted && event.status === "cancelled") return false
      const start = instants(event.start ?? event.originalStartTime)
      const end = event.end ? instants(event.end) : start
      return end > minMs && start < maxMs
    })
    const offset = Number(query.get("pageToken") ?? 0)
    const page = all.slice(offset, offset + size)
    return Response.json({ items: page, ...(offset + size < all.length ? { nextPageToken: String(offset + size) } : {}) })
  }

  private get(id: string): FakeEvent | null {
    const stored = this.events.get(id)
    if (stored) return stored
    const instance = this.resolveInstance(id)
    return instance ? this.generated(instance.master, instance.point) : null
  }

  private write(request: FakeRequest, id: string): Response {
    const current = this.get(id)
    if (!current) return new Response(null, { status: 404 })
    if (request.ifMatch !== null && request.ifMatch !== current.etag) return new Response(null, { status: 412 })
    if (request.method === "DELETE") {
      if (current.recurrence) throw new Error("the stop must never DELETE a master")
      this.events.set(id, { id, etag: this.nextEtag(), status: "cancelled", recurringEventId: current.recurringEventId, originalStartTime: current.originalStartTime })
      this.touch(id)
      this.occurrenceChanged(current.recurringEventId)
      return new Response(null, { status: 204 })
    }
    const body = (request.body ?? {}) as Partial<FakeEvent>
    const next: FakeEvent = { ...current, ...body, etag: this.nextEtag() }
    if (current.recurrence && body.recurrence) {
      if (!this.anchors(next, undefined, 1).length) return new Response(null, { status: 400 })
      // Pessimistic: exceptions no longer part of the series are cancelled and their content dropped.
      const allDay = this.allDay(next)
      for (const exception of this.exceptionsOf(id)) {
        const point: Point = allDay ? exception.originalStartTime!.date! : Date.parse(exception.originalStartTime!.dateTime!)
        if (!this.anchors(next, point).includes(point) && exception.status !== "cancelled") {
          this.events.set(exception.id, { id: exception.id, etag: this.nextEtag(), status: "cancelled", recurringEventId: id, originalStartTime: exception.originalStartTime })
          this.touch(exception.id)
        }
      }
    }
    this.events.set(id, next)
    this.touch(id)
    if (current.recurrence) this.seriesVersion.set(id, next.etag)
    else this.occurrenceChanged(current.recurringEventId)
    return Response.json(next)
  }

  readonly api = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(path, "https://fake.test")
    const headers = new Headers(init.headers)
    const request: FakeRequest = { method: init.method ?? "GET", path: url.pathname, query: url.searchParams,
      ifMatch: headers.get("If-Match"), body: typeof init.body === "string" ? JSON.parse(init.body) : null }
    this.requests.push(request)
    const early = await this.hooks.before?.(request)
    if (early) return early
    const prefix = "/calendars/" + encodeURIComponent(this.calendar) + "/events"
    if (!url.pathname.startsWith(prefix)) throw new Error("request outside the dedicated calendar: " + url.pathname)
    const rest = url.pathname.slice(prefix.length)
    if (rest === "" && request.method === "GET") return this.list(url.searchParams)
    const instances = /^\/([^/]+)\/instances$/.exec(rest)
    if (instances && request.method === "GET") return this.listInstances(decodeURIComponent(instances[1]), url.searchParams)
    const single = /^\/([^/]+)$/.exec(rest)
    if (!single) return new Response(null, { status: 404 })
    const id = decodeURIComponent(single[1])
    if (request.method === "GET") {
      const event = this.get(id)
      return event ? Response.json(event) : new Response(null, { status: 404 })
    }
    const response = this.write(request, id)
    const after = await this.hooks.afterWrite?.(request)
    return after ?? response
  }

  writes() { return this.requests.filter(request => request.method !== "GET") }
}
