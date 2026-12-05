// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest"
import { parseCleaningRoutine } from "@/lib/domain/cleaning"
import { routineStatusFromMarks } from "@/lib/domain/cleaning-schedule"
import { shiftYmd, todayJstString } from "@/lib/utils/date-jst"
import { newClientId } from "@/lib/utils/client-id"
import { deleteLog, recordFeeding, updateLog } from "../fakes/baby-actions"
import { createCalendarEvent, deleteCalendarEvent, deleteCalendarEventSeries, readCalendarSeriesRevision, updateCalendarEvent } from "../fakes/calendar-actions"
import { saveCleaning } from "../fakes/cleaning-actions"
import { submitGarbageRequest } from "../fakes/garbage-actions"
import { demoCleaningMarks } from "../lib/demo-cleaning"
import { forgetDemoState, getDemoState, readDemoTable } from "../lib/demo-store"

beforeEach(() => {
  localStorage.clear()
  forgetDemoState()
  getDemoState()
})

function bathRoutine() {
  const row = readDemoTable("cleaning_routines").find((r) => r.name === "お風呂の排水口")!
  const routine = parseCleaningRoutine(row)!
  const status = routineStatusFromMarks(routine, demoCleaningMarks(row, readDemoTable("cleaning_logs")), todayJstString())
  return { row, status }
}

describe("掃除の偽の action", () => {
  it("1 タップの完了は今の回を閉じ、同じ操作の再送は二重にせぬ", async () => {
    const { row, status } = bathRoutine()
    const request = {
      op: "close" as const,
      id: newClientId(),
      routineId: String(row.id),
      routineVersion: String(row.updated_at),
      kind: "done" as const,
      seenOccurrence: status.currentOccurrence!,
      pressedOn: todayJstString(),
    }
    const first = await saveCleaning(request)
    expect(first).toMatchObject({ status: "saved", log: { done_on: todayJstString(), occurrence: status.currentOccurrence } })
    const again = await saveCleaning(request)
    expect(again).toMatchObject({ status: "replayed" })
    expect(readDemoTable("cleaning_logs").filter((log) => log.id === request.id)).toHaveLength(1)

    const after = bathRoutine()
    expect(after.status.lastDoneOn).toBe(todayJstString())
    expect(after.status.currentOccurrence).not.toBe(status.currentOccurrence)
  })

  it("取り消すと回は再び閉じられる。古い版の取り消しは上書きせぬ", async () => {
    const { row, status } = bathRoutine()
    const saved = await saveCleaning({
      op: "close",
      id: newClientId(),
      routineId: String(row.id),
      routineVersion: String(row.updated_at),
      kind: "done",
      seenOccurrence: status.currentOccurrence!,
      pressedOn: null,
    })
    if (!("status" in saved) || !saved.log) throw new Error("expected a saved log")
    expect(await saveCleaning({ op: "log_void", id: saved.log.id, version: "2000-01-01T00:00:00+00:00" })).toMatchObject({
      status: "conflict",
    })
    expect(await saveCleaning({ op: "log_void", id: saved.log.id, version: saved.log.updated_at })).toMatchObject({
      status: "saved",
    })
    expect(bathRoutine().status.currentOccurrence).toBe(status.currentOccurrence)
  })

  it("見ておった回が動いておれば書かぬ（occurrence_moved）", async () => {
    const { row } = bathRoutine()
    const result = await saveCleaning({
      op: "close",
      id: newClientId(),
      routineId: String(row.id),
      routineVersion: String(row.updated_at),
      kind: "done",
      seenOccurrence: "2001-01-01",
      pressedOn: null,
    })
    expect(result).toMatchObject({ status: "conflict", detail: "occurrence_moved" })
  })

  it("形の合わぬ要求は拒む", async () => {
    expect(await saveCleaning({ op: "close" } as never)).toMatchObject({ failure: "rejected" })
  })
})

describe("育児の偽の action", () => {
  it("母乳の左右の秒から合計を導き、同じ id の同じ内容は replayed・別の内容は conflict", async () => {
    const clientId = newClientId()
    const input = {
      feedingType: "breast" as const,
      breastLeftCount: 1,
      breastRightCount: 1,
      breastLeftSec: 300,
      breastRightSec: 240,
      breastStartSide: "left" as const,
      clientId,
    }
    const first = await recordFeeding(input)
    expect(first).toMatchObject({ error: null, id: clientId, log: { duration_sec: 540, duration_min: 9 } })
    expect(await recordFeeding(input)).toMatchObject({ error: null, replayed: true })
    expect(await recordFeeding({ ...input, breastRightSec: 10 })).toMatchObject({ failure: "conflict" })
    expect(readDemoTable("baby_logs").filter((row) => row.id === clientId)).toHaveLength(1)
  })

  it("左右の秒と合計を同時に送ると拒む（二重の真値を作らぬ）", async () => {
    const result = await recordFeeding({
      feedingType: "breast",
      breastLeftCount: 1,
      breastRightCount: 0,
      breastLeftSec: 60,
      breastRightSec: 0,
      durationSec: 60,
    })
    expect(result).toMatchObject({ failure: "rejected" })
  })

  it("編集と削除は開いた時点の版でだけ通る", async () => {
    const created = await recordFeeding({ feedingType: "bottle", amountMl: 100 })
    if (created.error !== null) throw new Error(created.error)
    const version = created.updatedAt!
    expect(await updateLog(created.id, { amountMl: 140 }, "2000-01-01T00:00:00+00:00")).toMatchObject({
      conflict: { current: { amount_ml: 100 } },
    })
    const updated = await updateLog(created.id, { amountMl: 140 }, version)
    expect(updated).toMatchObject({ error: null, log: { amount_ml: 140 } })
    expect(await deleteLog(created.id, version)).toMatchObject({ conflict: { current: { amount_ml: 140 } } })
    expect(await deleteLog(created.id, String(updated.log!.updated_at))).toEqual({ error: null })
  })
})

describe("予定の偽の action", () => {
  it("作成は本物の検証を通し、版の合わぬ編集は上書きせぬ", async () => {
    const today = todayJstString()
    expect(await createCalendarEvent({ title: "", isAllDay: true, startDate: today, endDate: today })).toMatchObject({
      failure: "rejected",
    })
    const created = await createCalendarEvent({ title: "試験の予定", isAllDay: true, startDate: today, endDate: today })
    if (created.error !== null || !created.eventId) throw new Error("expected an event")
    const stale = await updateCalendarEvent({
      id: created.eventId,
      expectedUpdatedAt: "2000-01-01T00:00:00+00:00",
      title: "直した題",
      isAllDay: true,
      startDate: today,
      endDate: today,
    })
    expect(stale).toMatchObject({ conflict: true })
    expect(readDemoTable("calendar_events").find((row) => row.id === created.eventId)?.title).toBe("試験の予定")
  })

  it("削除は本物と同じく、開いた時の版でだけ通り、全ての回の削除は開いた時の revision でだけ通る", async () => {
    const today = todayJstString()
    const single = await createCalendarEvent({ title: "消す予定", isAllDay: true, startDate: today, endDate: today })
    if (single.error !== null || !single.eventId) throw new Error("expected an event")
    expect(await deleteCalendarEvent(single.eventId)).toMatchObject({ error: expect.any(String) })
    expect(await deleteCalendarEvent(single.eventId, "2000-01-01T00:00:00+00:00")).toMatchObject({ error: expect.any(String) })
    const read = readDemoTable("calendar_events").find((row) => row.id === single.eventId)!
    expect(await deleteCalendarEvent(single.eventId, String(read.updated_at))).toEqual({ error: null })

    const until = shiftYmd(today, 14)
    const series = await createCalendarEvent({ title: "週の習い事", isAllDay: true, startDate: today, endDate: today, repeat: "weekly", repeatUntil: until })
    if (series.error !== null) throw new Error("expected a series")
    const rows = () => readDemoTable("calendar_events").filter((row) => row.title === "週の習い事")
    const seriesId = String(rows()[0].series_id)
    const anchor = rows()[0]
    const revision = await readCalendarSeriesRevision(seriesId)
    expect(revision).toMatch(/^[a-f0-9]{32}$/)
    expect(await deleteCalendarEventSeries(seriesId)).toMatchObject({ error: expect.any(String) })
    // Another device edits one occurrence after this screen read the series: the whole-series delete is refused.
    const other = rows()[1]
    const edited = await updateCalendarEvent({ id: String(other.id), expectedUpdatedAt: String(other.updated_at), title: "週の習い事",
      memo: "別の端末のメモ", isAllDay: true, startDate: String(other.start_date), endDate: String(other.end_date) })
    expect(edited.error).toBeNull()
    expect(await readCalendarSeriesRevision(seriesId)).not.toBe(revision)
    expect(await deleteCalendarEventSeries(seriesId, { id: String(anchor.id), version: String(anchor.updated_at), revision: revision! }))
      .toMatchObject({ error: expect.any(String) })
    expect(rows().length).toBe(3)
    const fresh = await readCalendarSeriesRevision(seriesId)
    expect(await deleteCalendarEventSeries(seriesId, { id: String(anchor.id), version: String(anchor.updated_at), revision: fresh! }))
      .toEqual({ error: null, count: 3 })
    expect(rows()).toEqual([])
  })

  it("ごみの日の分類はデモの外（書いたと偽らぬ）", async () => {
    expect(await submitGarbageRequest({})).toMatchObject({ failure: "rejected" })
  })
})
