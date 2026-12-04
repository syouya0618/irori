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

describe("deletion of a recurring series", () => {
  it("says why future occurrences were not stopped, per series", async () => {
    await open({ ...base, retiring: true, pending: true, stops: [{ title: "習い事", retiring: true, reason: "unconfirmed_exception", count: 2 }] })
    expect(await screen.findByText("「習い事」: Google 側で個別に変更された回が 2 件あります。内容を確かめるまで、将来の回は止めていません。競合の欄から選んでください。")).toBeInTheDocument()
    // The generic message is replaced, not repeated.
    expect(screen.queryByText(/繰り返しの個別回を確認中です/)).toBeNull()
  })
  it("says an endless series is only cancelled ahead, that later occurrences remain, and how to end it in Google", async () => {
    await open({ ...base, retiring: true, pending: true, stops: [{ title: "習い事", retiring: true, reason: "rolling", count: 0 }], retiringElsewhere: true })
    const text = await screen.findByText(/「習い事」: Google 側では、このシリーズに終了日が無く/)
    expect(text.textContent).toMatch(/家族が変えていない回だけを、約 2 か月先まで一つずつ取り消し続けています/)
    expect(text.textContent).toMatch(/それより先の回は Google に残っています。/)
    expect(text.textContent).toMatch(/Google カレンダーでシリーズに今日から 1 年以内の終了日を設定し/)
    // Never reads as finished.
    expect(text.textContent).not.toMatch(/止めました|停止しました/)
    expect(screen.getByText(/以前に接続していた Google アカウントの専用カレンダー/)).toBeInTheDocument()
  })
  it("says, where an end date could not be set safely, that none was set and how to end the series in Google", async () => {
    await open({ ...base, retiring: true, pending: true, stops: [{ title: "習い事", retiring: true, reason: "trim_unprotected", count: 0 }] })
    const text = await screen.findByText(/「習い事」: この Google カレンダーでは、家族が個別に変えた回を守りながら/)
    expect(text.textContent).toMatch(/終了日は付けていません。/)
    expect(text.textContent).toMatch(/Google カレンダーでシリーズに今日から 1 年以内の終了日を設定し/)
    expect(text.textContent).not.toMatch(/止めました|停止しました/)
  })
  it("shows nothing for a stopped series, and the generic text while no reason is known", async () => {
    await open({ ...base, retiring: true, pending: true, stops: [{ title: "旧", retiring: false, reason: "listing_incomplete", count: 0 }] })
    expect(await screen.findByText(/繰り返しの個別回を確認中です/)).toBeInTheDocument()
    expect(screen.queryByText(/「旧」/)).toBeNull()
  })
})
