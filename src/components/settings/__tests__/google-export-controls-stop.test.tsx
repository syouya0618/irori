import { render, screen, fireEvent } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { GoogleExportControls } from "../google-export-controls"
import type { GoogleExportStatus } from "@/lib/google/export-sync"

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }) }))

const base: GoogleExportStatus = { enabled: true, configured: true, permission: true, provisioning: false, busy: false, lastSyncedAt: null, lastError: null, conflicts: [] }

async function open(status: GoogleExportStatus) {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ status })))
  render(<GoogleExportControls connectionId="00000000-0000-4000-8000-000000000001" />)
  fireEvent.click(screen.getByRole("button", { name: /Google と家族予定を同期/ }))
  await screen.findByText(/同期/, { selector: "p" })
}

afterEach(() => vi.unstubAllGlobals())

describe("stop of a deleted recurring series", () => {
  it("says why future occurrences were not stopped, per series", async () => {
    await open({ ...base, retiring: true, pending: true, stops: [{ title: "習い事", retiring: true, reason: "unconfirmed_exception", count: 2 }] })
    expect(await screen.findByText("「習い事」: Google 側で個別に変更された回が 2 件あります。内容を確かめるまで、将来の回は止めていません。競合の欄から選んでください。")).toBeInTheDocument()
    // The generic message is replaced, not repeated.
    expect(screen.queryByText(/繰り返しの個別回を確認中です/)).toBeNull()
  })
  it("keeps a warning after the stop and reports another account's unfinished calendar", async () => {
    await open({ ...base, retiring: false, stops: [{ title: null, retiring: false, reason: "possible_loss", count: 1 }], retiringElsewhere: true })
    expect(await screen.findByText(/削除した繰り返し予定: 将来の回は止めました。ただし停止と同時に Google 側で変更された回 1 件が失われた可能性があります/)).toBeInTheDocument()
    expect(screen.getByText(/以前に接続していた Google アカウントの専用カレンダー/)).toBeInTheDocument()
  })
  it("never says a stopped series was not stopped", async () => {
    await open({ ...base, retiring: false, stops: [
      { title: "A", retiring: false, reason: "listing_incomplete", count: 0 },
      { title: "B", retiring: false, reason: "unconfirmed_exception", count: 3 },
    ] })
    expect(await screen.findByText(/「A」: 将来の回は止めました。停止後の確認で Google の予定を読み切れず/)).toBeInTheDocument()
    expect(screen.getByText("「B」: 将来の回は止めました。Google 側で個別に変更された回が 3 件残っています。競合の欄から選んでください。")).toBeInTheDocument()
    expect(screen.queryByText(/止めていません/)).toBeNull()
  })
  it("shows nothing for a series that stopped cleanly, and the generic text while no reason is known", async () => {
    await open({ ...base, retiring: true, pending: true, stops: [{ title: "旧", retiring: false, reason: null, count: 0 }] })
    expect(await screen.findByText(/繰り返しの個別回を確認中です/)).toBeInTheDocument()
    expect(screen.queryByText(/「旧」/)).toBeNull()
  })
})
