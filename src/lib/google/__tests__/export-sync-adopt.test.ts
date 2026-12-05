import { beforeEach, describe, expect, it, vi } from "vitest"
import type { SupabaseClient } from "@supabase/supabase-js"
import type { Database } from "@/lib/types/database"
import { exportDescription } from "@/lib/domain/google-calendar-export"
import { fetchWithTimeout } from "@/lib/google/fetch-with-timeout"
import { getGoogleExportStatus, manageGoogleExport } from "../export-sync"

/**
 * Turning on two-way sharing for a calendar irori did not create in that flow.
 *
 * #278 code keeps running against the #279 schema between `supabase db push` and
 * the merge, and again after a code rollback. If a member turns on #278 sharing
 * then, #278 creates the dedicated calendar and writes every occurrence of a
 * series as a single copy ('irori' + event id). No managed binding exists for it.
 * When that member later turns on two-way sharing, the calendar must be bound as
 * legacy: otherwise series masters are queued next to the single copies and
 * Google shows every occurrence twice.
 */
vi.mock("@/lib/google/token-store", () => ({
  loadGoogleTokens: vi.fn(async () => ({ refreshToken: "refresh", scope: "https://www.googleapis.com/auth/calendar.app.created" })),
  updateGoogleAccessToken: vi.fn(async () => {}),
}))
vi.mock("@/lib/google/oauth", async (original) => ({
  ...(await original<typeof import("@/lib/google/oauth")>()),
  refreshAccessToken: vi.fn(async () => ({ accessToken: "access", accessTokenExpiresAt: "2099-01-01T00:00:00.000Z", scope: null })),
}))
vi.mock("@/lib/google/calendar-client", async (original) => ({
  ...(await original<typeof import("@/lib/google/calendar-client")>()),
  fetchCalendarList: vi.fn(async () => []),
}))
vi.mock("@/lib/google/fetch-with-timeout", async (original) => ({
  ...(await original<typeof import("@/lib/google/fetch-with-timeout")>()),
  fetchWithTimeout: vi.fn(),
}))

const OWNER = { connectionId: "c0000000-0000-4000-8000-000000000001", householdId: "h0000000-0000-4000-8000-000000000001", userId: "u0000000-0000-4000-8000-000000000001" }
type Row = Record<string, unknown>

/** Just the rows the enable flow reads and writes, with the filters it relies on evaluated. */
function fakeDb(init: { exportCalendar: string | null; attempted: boolean | null }) {
  const state = {
    exportRow: { connection_id: OWNER.connectionId, household_id: OWNER.householdId, enabled: false, calendar_id: init.exportCalendar,
      provisioning: false, lease_until: null as string | null, last_synced_at: null, last_error: null, bidirectional: false, worker_nonce: null } as Row,
    provisioning: init.attempted === null ? null : { marker: OWNER.connectionId, attempted: init.attempted } as Row | null,
    managed: null as Row | null,
    bound: [] as Row[],
  }
  function handle(table: string, op: string, payload: Row | null, filters: Row): { data: unknown; error: null } {
    if (table === "profiles") return { data: { household_id: OWNER.householdId, is_approved: true, role: "owner" }, error: null }
    if (table === "google_connections") return { data: { google_account_id: "subject" }, error: null }
    if (table === "google_calendar_exports") {
      if (op === "upsert") return { data: null, error: null }
      if (op === "update") {
        if ("lease_until" in filters && filters.lease_until !== state.exportRow.lease_until) return { data: null, error: null }
        Object.assign(state.exportRow, payload)
      }
      return { data: { ...state.exportRow }, error: null }
    }
    if (table === "google_calendar_provisioning") {
      if (op === "upsert") {
        state.provisioning ??= { marker: payload!.marker, attempted: false }
        return { data: null, error: null }
      }
      if (op === "update") {
        if ("attempted" in filters && filters.attempted !== state.provisioning!.attempted) return { data: null, error: null }
        Object.assign(state.provisioning!, payload)
      }
      return { data: { ...state.provisioning! }, error: null }
    }
    if (table === "google_managed_calendars") {
      if (op === "upsert") {
        state.bound.push(payload!)
        state.managed ??= { ...payload, sync_token: null, page_token: null, window_start: null, window_end: null, scanned_on: null }
        return { data: null, error: null }
      }
      return { data: state.managed ? { ...state.managed } : null, error: null }
    }
    throw new Error("unexpected table " + table)
  }
  const from = (table: string) => {
    let op = "select"
    let payload: Row | null = null
    const filters: Row = {}
    const result = () => Promise.resolve(handle(table, op, payload, filters))
    const builder = {
      select: () => builder, or: () => builder,
      eq: (key: string, value: unknown) => { filters[key] = value; return builder },
      match: (values: Row) => { Object.assign(filters, values); return builder },
      upsert: (value: Row) => { op = "upsert"; payload = value; return builder },
      update: (value: Row) => { op = "update"; payload = value; return builder },
      maybeSingle: result, single: result,
      then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => result().then(resolve, reject),
    }
    return builder
  }
  return { state, db: { from } as unknown as SupabaseClient<Database> }
}

/** Google: creating a calendar returns `created`; reading one returns the description the owner's marker gives. */
function google(created = "fresh-calendar") {
  const calls: string[] = []
  vi.mocked(fetchWithTimeout).mockImplementation(async (url, init) => {
    const path = new URL(String(url)).pathname
    calls.push((init?.method ?? "GET") + " " + path)
    if (init?.method === "POST" && path.endsWith("/calendars")) return { ok: true, response: Response.json({ id: created }) }
    const id = decodeURIComponent(path.split("/").pop()!)
    return { ok: true, response: Response.json({ id, description: exportDescription(OWNER.connectionId) }) }
  })
  return calls
}

describe("turning on two-way sharing for a calendar #278 may have filled", () => {
  // A block body: a function returned from beforeEach would run as its cleanup.
  beforeEach(() => { vi.mocked(fetchWithTimeout).mockReset() })

  it("binds a calendar #278 set up after the migration as legacy, and creates nothing", async () => {
    const calls = google()
    const { db, state } = fakeDb({ exportCalendar: "set-up-by-278", attempted: null })
    const status = await manageGoogleExport(db, OWNER, "enable")
    expect(status.enabled).toBe(true)
    expect(state.bound).toEqual([expect.objectContaining({ calendar_id: "set-up-by-278", legacy: true, marker: OWNER.connectionId })])
    expect(calls.filter(call => call.startsWith("POST"))).toEqual([])
  })

  it("binds the calendar it creates itself as a fresh calendar", async () => {
    const calls = google("fresh-calendar")
    const { db, state } = fakeDb({ exportCalendar: null, attempted: null })
    const status = await manageGoogleExport(db, OWNER, "enable")
    expect(status.enabled).toBe(true)
    expect(calls).toContain("POST /calendar/v3/calendars")
    expect(state.bound).toEqual([expect.objectContaining({ calendar_id: "fresh-calendar", legacy: false })])
  })

  it("resumes a #278 share bound by the migration in one press: stopped until then, same calendar, nothing created or rebound", async () => {
    const calls = google()
    const { db, state } = fakeDb({ exportCalendar: "migrated-278", attempted: true })
    // What 20261126110001 leaves for a #278 export: the export still on and one way, its calendar bound as legacy.
    state.exportRow.enabled = true
    state.managed = { calendar_id: "migrated-278", household_id: OWNER.householdId, user_id: OWNER.userId, google_account_id: "subject",
      marker: OWNER.connectionId, legacy: true, sync_token: null, page_token: null, window_start: null, window_end: null, scanned_on: null }
    const before = await getGoogleExportStatus(db, OWNER)
    expect(before).toMatchObject({ enabled: false, configured: true, permission: true, provisioning: false })
    expect(calls).toEqual([])

    const after = await manageGoogleExport(db, OWNER, "enable")
    expect(after.enabled).toBe(true)
    expect(state.exportRow).toMatchObject({ calendar_id: "migrated-278", enabled: true, bidirectional: true })
    expect(state.bound).toEqual([])
    // Only the identity of the existing calendar is read; no calendar is created and no event is written here.
    expect(calls).toEqual(["GET /calendar/v3/calendars/migrated-278"])
  })

  it("keeps a calendar irori recorded creating as fresh, even when an earlier pass stopped before binding it", async () => {
    google()
    const { db, state } = fakeDb({ exportCalendar: "created-by-279", attempted: true })
    await manageGoogleExport(db, OWNER, "enable")
    expect(state.bound).toEqual([expect.objectContaining({ calendar_id: "created-by-279", legacy: false })])
  })
})
