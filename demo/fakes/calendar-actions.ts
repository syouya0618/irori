import type * as Real from "../../src/app/(main)/calendar/actions"
import { generateRecurrenceDates } from "@/lib/domain/calendar-recurrence"
import { validateCalendarEventInput } from "@/lib/domain/calendar-validation"
import { isTimestamptzText, STALE_SCREEN_SAVE_ERROR } from "@/lib/domain/timestamptz-text"
import { isClientId, newClientId } from "@/lib/utils/client-id"
import { daysBetweenYmd, formatTimeJst, jstWallClockToIso, shiftYmd } from "@/lib/utils/date-jst"
import { stampNow } from "../lib/demo-clock"
import { DEMO_HOUSEHOLD_ID, DEMO_USER_ID } from "../lib/demo-ids"
import { readDemoTable, updateDemoTables, type Row } from "../lib/demo-store"

/**
 * 予定の Server Action（`src/app/(main)/calendar/actions.ts`）のデモ版。型は本物の export と同じ。
 *
 * 入力の検証と繰り返しの展開は本物の domain の関数（`validateCalendarEventInput`・
 * `generateRecurrenceDates`）をそのまま使う。作成の冪等 id・編集の版（`updated_at`）の照合も写す。
 * 通知（リマインダー）と Google の同期は、デモでは扱わぬ（server と端末の通知に触れるゆえ）。
 */

const CREATE_CLIENT_ID_ERROR = "予定の識別子が不正です。画面を再読み込みしてからもう一度お試しください。"
const CREATE_REPLAY_MISMATCH_ERROR = "この予定は少し前に別の内容で作成済みです。予定の一覧で確かめてください。"
const NOT_DELETABLE = "この予定は削除できません（同期予定か、権限がありません）。"
const REREAD_BEFORE_DELETE = "削除する前に予定を読み直してください。"
const REREAD_BEFORE_SERIES_DELETE = "すべての回を削除する前に予定を読み直してください。"
const SERIES_CHANGED = "ほかの端末が予定を変更しました。全件の削除を中止しました。"
const DEMO_ONLY = "デモでは通知の設定は使えません。"

type Value = Extract<ReturnType<typeof validateCalendarEventInput>, { error: null }>["value"]

function eventRow(value: Value, fields: Partial<Row>): Row {
  const at = stampNow()
  return {
    id: newClientId(),
    household_id: DEMO_HOUSEHOLD_ID,
    title: value.title,
    memo: value.memo,
    is_all_day: value.isAllDay,
    start_date: value.startDate,
    end_date: value.endDate,
    start_at: value.startAt,
    end_at: value.endAt,
    source: "native",
    series_id: null,
    child_id: null,
    medical_record_id: null,
    google_event_id: null,
    google_calendar_id: null,
    recurring_event_id: null,
    created_by: DEMO_USER_ID,
    created_at: at,
    updated_at: at,
    ...fields,
  }
}

function sameContent(row: Row, value: Value): boolean {
  return (
    row.title === value.title &&
    (row.memo ?? null) === (value.memo ?? null) &&
    row.is_all_day === value.isAllDay &&
    row.start_date === value.startDate &&
    row.end_date === value.endDate &&
    Date.parse(String(row.start_at ?? "")) === Date.parse(String(value.startAt ?? "")) &&
    Date.parse(String(row.end_at ?? "")) === Date.parse(String(value.endAt ?? ""))
  )
}

export const createCalendarEvent: typeof Real.createCalendarEvent = async (input) => {
  const v = validateCalendarEventInput(input)
  if (v.error !== null) return { error: v.error, failure: "rejected" }
  const clientId = input.clientId
  if (clientId !== undefined && !isClientId(clientId)) return { error: CREATE_CLIENT_ID_ERROR, failure: "rejected" }
  const value = v.value

  if (value.repeat !== "none" && value.repeatUntil) {
    let dates: string[]
    try {
      dates = generateRecurrenceDates(value.startDate, value.repeat, value.repeatUntil)
    } catch {
      return { error: "繰り返し予定の生成に失敗しました。設定を確認してください。", failure: "rejected" }
    }
    const seriesId = clientId ?? newClientId()
    return updateDemoTables((tables) => {
      const existing = tables.calendar_events.filter((row) => row.series_id === seriesId)
      if (existing.length > 0) return { error: null, seriesId, count: existing.length, replayed: true as const }
      const spanDays = daysBetweenYmd(value.startDate, value.endDate) ?? 0
      const startTime = value.startAt ? formatTimeJst(value.startAt).replace(/^24:/, "00:") : null
      const endTime = value.endAt ? formatTimeJst(value.endAt).replace(/^24:/, "00:") : null
      dates.forEach((date, index) => {
        const endDate = spanDays === 0 ? date : shiftYmd(date, spanDays)
        tables.calendar_events.push(
          eventRow(value, {
            ...(index === 0 && clientId !== undefined ? { id: clientId } : {}),
            start_date: date,
            end_date: endDate,
            start_at: !value.isAllDay && startTime ? jstWallClockToIso(date, startTime) : null,
            end_at: !value.isAllDay && endTime ? jstWallClockToIso(endDate, endTime) : null,
            series_id: seriesId,
          }),
        )
      })
      return { error: null, seriesId, count: dates.length }
    })
  }

  return updateDemoTables((tables) => {
    if (clientId !== undefined) {
      const existing = tables.calendar_events.find((row) => row.id === clientId)
      if (existing) {
        if (existing.household_id !== DEMO_HOUSEHOLD_ID || existing.series_id !== null) {
          return { error: "予定の作成に失敗しました。もう一度お試しください。", failure: "rejected" as const }
        }
        if (!sameContent(existing, value)) return { error: CREATE_REPLAY_MISMATCH_ERROR, failure: "conflict" as const }
        return { error: null, eventId: clientId, updatedAt: String(existing.updated_at), replayed: true as const }
      }
    }
    const row = eventRow(value, clientId !== undefined ? { id: clientId } : {})
    row.event_uid = row.id
    tables.calendar_events.push(row)
    return { error: null, eventId: String(row.id), updatedAt: String(row.updated_at) }
  })
}

export const updateCalendarEvent: typeof Real.updateCalendarEvent = async (input) => {
  const v = validateCalendarEventInput(input)
  if (v.error !== null) return { error: v.error }
  if (!isTimestamptzText(input.expectedUpdatedAt)) return { error: STALE_SCREEN_SAVE_ERROR }
  const value = v.value
  return updateDemoTables((tables) => {
    const row = tables.calendar_events.find((event) => event.id === input.id && event.household_id === DEMO_HOUSEHOLD_ID)
    if (!row) return { error: "この予定は見つかりませんでした（他の端末で削除されたか、権限がありません）。", conflict: true as const }
    if (row.source !== "native") return { error: "この予定は編集できません（同期予定か、権限がありません）。" }
    if (row.updated_at !== input.expectedUpdatedAt) {
      if (sameContent(row, value)) return { error: null, updatedAt: String(row.updated_at) }
      return {
        error: "この予定は別の端末で先に更新されていました（家族またはご自身）。最新の内容を確かめてから、もう一度編集してください。",
        conflict: true as const,
      }
    }
    Object.assign(row, {
      title: value.title,
      memo: value.memo,
      is_all_day: value.isAllDay,
      start_date: value.startDate,
      end_date: value.endDate,
      start_at: value.startAt,
      end_at: value.endAt,
      updated_at: stampNow(),
    })
    return { error: null, updatedAt: String(row.updated_at) }
  })
}

/** 本物と同じく、削除は画面が読んだ版（`updated_at`）に条件を付ける。版が違えば消さぬ。 */
export const deleteCalendarEvent: typeof Real.deleteCalendarEvent = async (id, expectedUpdatedAt) => {
  if (!isTimestamptzText(expectedUpdatedAt)) return { error: REREAD_BEFORE_DELETE }
  return updateDemoTables((tables) => {
    const index = tables.calendar_events.findIndex(
      (row) => row.id === id && row.household_id === DEMO_HOUSEHOLD_ID && row.source === "native" &&
        row.updated_at === expectedUpdatedAt,
    )
    if (index === -1) return { error: NOT_DELETABLE }
    tables.calendar_events.splice(index, 1)
    return { error: null }
  })
}

const seriesRows = (rows: readonly Row[], seriesId: string) =>
  rows.filter((row) => row.series_id === seriesId && row.household_id === DEMO_HOUSEHOLD_ID && row.source === "native")

/**
 * 本物の `calendar_series_revision` の写し：シリーズの全ての回の id と版から作る 32 桁の 16 進。
 * 回が増えても、どれかが変わっても、消えても違う値になる（ハッシュは暗号の強さを要らぬ）。
 */
function seriesRevisionOf(rows: readonly Row[]): string {
  const text = rows.map((row) => `${String(row.id)}@${String(row.updated_at)}`).sort().join("|")
  let revision = ""
  for (const seed of [0x811c9dc5, 0x050c5d1f, 0x9e3779b9, 0x85ebca6b]) {
    let hash = seed >>> 0
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193) >>> 0
    revision += hash.toString(16).padStart(8, "0")
  }
  return revision
}

export const readCalendarSeriesRevision: typeof Real.readCalendarSeriesRevision = async (seriesId) => {
  const rows = seriesRows(readDemoTable("calendar_events"), seriesId)
  return rows.length ? seriesRevisionOf(rows) : null
}

/** 本物と同じく、全ての回の削除は、開いた時に読んだ回の版とシリーズの revision が今も同じ時だけ。 */
export const deleteCalendarEventSeries: typeof Real.deleteCalendarEventSeries = async (seriesId, review) => {
  if (!review || !isTimestamptzText(review.version) || !/^[a-f0-9]{32}$/.test(review.revision)) {
    return { error: REREAD_BEFORE_SERIES_DELETE }
  }
  return updateDemoTables((tables) => {
    const rows = seriesRows(tables.calendar_events, seriesId)
    if (rows.length === 0) return { error: NOT_DELETABLE }
    if (seriesRevisionOf(rows) !== review.revision ||
        !rows.some((row) => row.id === review.id && row.updated_at === review.version)) {
      return { error: SERIES_CHANGED }
    }
    tables.calendar_events = tables.calendar_events.filter((row) => !rows.includes(row))
    return { error: null, count: rows.length }
  })
}

/** 通知はデモの外。「設定なし」を返す（読めなんだ、とは偽らぬ）。 */
export const fetchEventReminder: typeof Real.fetchEventReminder = async () => ({ error: null, row: null })

export const setEventReminder: typeof Real.setEventReminder = async () => ({ error: DEMO_ONLY })

/** Google の同期はデモの外。同期は一度も進まぬ。 */
export const fetchGoogleSyncSignal: typeof Real.fetchGoogleSyncSignal = async () => ({ lastSyncedAt: null })
