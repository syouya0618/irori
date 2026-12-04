import type * as Real from "../../src/app/(main)/chores/cleaning/actions"
import {
  CLEANING_HISTORY_PAGE,
  isCleaningHistoryRequest,
  isCleaningRequest,
  parseCleaningLog,
  parseCleaningRoutine,
  postponeRangeOf,
  type CleaningCloseRequest,
  type CleaningRequest,
  type CleaningSaveSuccess,
} from "@/lib/domain/cleaning"
import { routineStatusFromMarks, type CleaningLog, type CleaningRoutine } from "@/lib/domain/cleaning-schedule"
import { rejectedResult, type ChoreSaveResult } from "@/lib/domain/rpc-outcome"
import { shiftYmd, todayJstString } from "@/lib/utils/date-jst"
import { stampNow } from "../lib/demo-clock"
import { demoCleaningMarks } from "../lib/demo-cleaning"
import { DEMO_HOUSEHOLD_ID, DEMO_USER_ID } from "../lib/demo-ids"
import { readDemoTable, updateDemoTables, type DemoTables, type Row } from "../lib/demo-store"

/**
 * 掃除の Server Action（`src/app/(main)/chores/cleaning/actions.ts`）のデモ版。
 * 型は本物の export と同じ（`typeof Real.…`。本物の署名が変われば、デモの型検査が落ちる）。
 *
 * 規則は DB の関数（`record_cleaning_log`・`save_cleaning_routine`・`set_cleaning_routine_state`・
 * `void_cleaning_log`・`update_cleaning_log`）と本物の Action の判定を、店の行に対して写したもの。
 * 家族の端末との同時の保存は起きぬ（デモは 1 つの browser の中だけ）ゆえ、その分岐は持たぬ。
 */

type Result = ChoreSaveResult<CleaningSaveSuccess>

const INVALID_MESSAGE = "入力内容を確認してください。"
const FUTURE_MESSAGE = "未来の日付は実施日として記録できません。今日までの日付を選んでください。"
const GONE_MESSAGE = "この項目が見つかりません。再読み込みして確認してください。"
const ID_CONFLICT_MESSAGE =
  "同じ操作が別の内容で記録済みでした。上書きはしていません。画面の内容を確認してください。"
const CLOSE_LIMIT_MESSAGE =
  "先の回まで記録済みのため、次の予定日が近づくまで今回の分は記録できません。今日掃除した時は、項目の詳細の「過去にやった日を記録」から記録できます。"
const ARCHIVED_MESSAGE = "アーカイブ済みの項目です。元に戻してから操作してください。"
const PAUSED_MESSAGE = "休止中の項目です。再開してから操作してください。"

function routineOf(tables: DemoTables, id: string): Row | undefined {
  return tables.cleaning_routines.find((row) => row.id === id && row.household_id === DEMO_HOUSEHOLD_ID)
}

function parsedRoutine(row: Row): CleaningRoutine {
  const routine = parseCleaningRoutine(row)
  if (!routine) throw new Error("demo cleaning routine row is unreadable")
  return routine
}

function parsedLog(row: Row): CleaningLog {
  const log = parseCleaningLog(row)
  if (!log) throw new Error("demo cleaning log row is unreadable")
  return log
}

function newLog(request: { id: string; routineId: string }, routine: Row, fields: Partial<Row>): Row {
  const at = stampNow()
  return {
    id: request.id,
    household_id: DEMO_HOUSEHOLD_ID,
    routine_id: request.routineId,
    kind: "done",
    done_on: null,
    occurrence: null,
    scheduled_on: null,
    cadence_epoch: routine.cadence_epoch,
    note: null,
    voided_at: null,
    voided_by: null,
    created_by: DEMO_USER_ID,
    updated_at: at,
    created_at: at,
    ...fields,
  }
}

function close(tables: DemoTables, request: CleaningCloseRequest): Result {
  const existing = tables.cleaning_logs.find((row) => row.id === request.id)
  const routineRow = routineOf(tables, request.routineId)
  if (!routineRow) return rejectedResult(GONE_MESSAGE)
  if (existing) {
    if (existing.routine_id !== request.routineId || existing.kind !== request.kind || existing.occurrence === null) {
      return { error: ID_CONFLICT_MESSAGE, failure: "conflict" }
    }
    const log = parsedLog(existing)
    const routine = parsedRoutine(routineRow)
    return log.voided_at !== null
      ? { status: "conflict", detail: "voided", log, routine }
      : { status: "replayed", log, routine }
  }

  const today = todayJstString()
  const pressedOn = request.kind === "done" ? (request.pressedOn ?? today) : null
  if (pressedOn !== null && pressedOn > today) return rejectedResult(FUTURE_MESSAGE)
  const routine = parsedRoutine(routineRow)
  if (routine.archived) return rejectedResult(ARCHIVED_MESSAGE)
  if (routine.paused_at !== null) return rejectedResult(PAUSED_MESSAGE)
  if (routineRow.updated_at !== request.routineVersion) return { status: "conflict", routine }

  const status = routineStatusFromMarks(routine, demoCleaningMarks(routineRow, tables.cleaning_logs), today)
  if (status.currentOccurrence === null) {
    return rejectedResult("この項目の次の予定日を計算できません。周期を確認してください。")
  }
  if (status.currentOccurrence !== request.seenOccurrence) {
    const closing = tables.cleaning_logs.find(
      (row) =>
        row.routine_id === request.routineId &&
        row.cadence_epoch === routineRow.cadence_epoch &&
        row.occurrence === request.seenOccurrence &&
        row.voided_at === null,
    )
    if (!closing) return { status: "conflict", detail: "occurrence_moved", routine }
    const log = parsedLog(closing)
    return log.kind === request.kind
      ? { status: "replayed", detail: "already_closed", log, routine }
      : { status: "conflict", detail: "closed_differently", log, routine }
  }
  if (status.closeLimitReached) return rejectedResult(CLOSE_LIMIT_MESSAGE)

  const row = newLog(request, routineRow, {
    kind: request.kind,
    done_on: pressedOn,
    occurrence: status.currentOccurrence,
    // スキップは閉じる回の予定日（延期前）を残す（DB の record_cleaning_log と同じ）
    scheduled_on: request.kind === "skip" ? (status.scheduledOn ?? status.currentOccurrence) : null,
  })
  tables.cleaning_logs.push(row)
  return { status: "saved", log: parsedLog(row), routine }
}

function save(tables: DemoTables, request: CleaningRequest): Result {
  const today = todayJstString()
  switch (request.op) {
    case "close":
      return close(tables, request)

    case "backfill": {
      if (request.doneOn > today) return rejectedResult(FUTURE_MESSAGE)
      const routineRow = routineOf(tables, request.routineId)
      if (!routineRow) return rejectedResult(GONE_MESSAGE)
      const existing = tables.cleaning_logs.find((row) => row.id === request.id)
      if (existing) return { status: "replayed", log: parsedLog(existing), routine: parsedRoutine(routineRow) }
      if (routineRow.archived) return rejectedResult(ARCHIVED_MESSAGE)
      if (routineRow.updated_at !== request.routineVersion) return { status: "conflict", routine: parsedRoutine(routineRow) }
      const row = newLog(request, routineRow, {
        done_on: request.doneOn,
        note: request.note === null ? null : request.note.trim(),
      })
      tables.cleaning_logs.push(row)
      return { status: "saved", log: parsedLog(row), routine: parsedRoutine(routineRow) }
    }

    case "log_update": {
      if (request.doneOn !== null && request.doneOn > today) return rejectedResult(FUTURE_MESSAGE)
      const row = tables.cleaning_logs.find((log) => log.id === request.id && log.household_id === DEMO_HOUSEHOLD_ID)
      if (!row) return rejectedResult(GONE_MESSAGE)
      const note = request.note === null ? null : request.note.trim()
      if (row.kind !== "done" && request.doneOn !== null) return rejectedResult(INVALID_MESSAGE)
      if (row.voided_at !== null) return { status: "conflict", log: parsedLog(row) }
      if (row.done_on === request.doneOn && row.note === note) return { status: "replayed", log: parsedLog(row) }
      if (row.updated_at !== request.version) return { status: "conflict", log: parsedLog(row) }
      row.done_on = request.doneOn
      row.note = note
      row.updated_at = stampNow()
      return { status: "saved", log: parsedLog(row) }
    }

    case "log_void": {
      const row = tables.cleaning_logs.find((log) => log.id === request.id && log.household_id === DEMO_HOUSEHOLD_ID)
      if (!row) return rejectedResult(GONE_MESSAGE)
      if (row.voided_at !== null) return { status: "replayed", log: parsedLog(row) }
      if (row.updated_at !== request.version) return { status: "conflict", log: parsedLog(row) }
      const at = stampNow()
      row.voided_at = at
      row.voided_by = DEMO_USER_ID
      row.updated_at = at
      return { status: "saved", log: parsedLog(row) }
    }

    case "routine": {
      const name = request.name.trim()
      const location = request.location === null ? null : request.location.trim()
      const row = routineOf(tables, request.id)
      if (!row) {
        if (request.version !== null || request.archived) return rejectedResult(INVALID_MESSAGE)
        const at = stampNow()
        const created: Row = {
          id: request.id,
          household_id: DEMO_HOUSEHOLD_ID,
          name,
          location,
          cadence_unit: request.cadenceUnit,
          cadence_interval: request.cadenceInterval,
          schedule_mode: request.scheduleMode,
          anchor_date: request.anchorDate,
          postponed_occurrence: null,
          postponed_until: null,
          paused_at: null,
          resume_floor: request.scheduleMode === "fixed" ? today : null,
          archived: false,
          cadence_epoch: 0,
          created_by: DEMO_USER_ID,
          updated_by: DEMO_USER_ID,
          updated_at: at,
          created_at: at,
        }
        tables.cleaning_routines.push(created)
        return { status: "saved", routine: parsedRoutine(created) }
      }
      const same =
        row.name === name &&
        row.location === location &&
        row.cadence_unit === request.cadenceUnit &&
        row.cadence_interval === request.cadenceInterval &&
        row.schedule_mode === request.scheduleMode &&
        row.anchor_date === request.anchorDate &&
        row.archived === request.archived
      if (same) return { status: "replayed", routine: parsedRoutine(row) }
      if (request.version === null || row.updated_at !== request.version) {
        return { status: "conflict", routine: parsedRoutine(row) }
      }
      const unarchive = row.archived === true && !request.archived
      const recadence =
        row.cadence_unit !== request.cadenceUnit ||
        row.cadence_interval !== request.cadenceInterval ||
        row.schedule_mode !== request.scheduleMode ||
        row.anchor_date !== request.anchorDate
      const restart = unarchive || recadence
      const doneToday = tables.cleaning_logs.some(
        (log) => log.routine_id === row.id && log.voided_at === null && log.kind === "done" && log.done_on === today,
      )
      const floor = recadence && doneToday ? shiftYmd(today, 1) : today
      Object.assign(row, {
        name,
        location,
        cadence_unit: request.cadenceUnit,
        cadence_interval: request.cadenceInterval,
        schedule_mode: request.scheduleMode,
        anchor_date: request.anchorDate,
        archived: request.archived,
        resume_floor: restart && (request.scheduleMode === "fixed" || unarchive) ? floor : row.resume_floor,
        cadence_epoch: recadence ? Number(row.cadence_epoch) + 1 : row.cadence_epoch,
        postponed_occurrence: restart ? null : row.postponed_occurrence,
        postponed_until: restart ? null : row.postponed_until,
        updated_by: DEMO_USER_ID,
        updated_at: stampNow(),
      })
      return { status: "saved", routine: parsedRoutine(row) }
    }

    case "state": {
      const row = routineOf(tables, request.id)
      if (!row) return rejectedResult(GONE_MESSAGE)
      const already =
        (request.action === "pause" && row.paused_at !== null) ||
        (request.action === "resume" && row.paused_at === null) ||
        (request.action === "clear_postpone" && row.postponed_occurrence === null)
      if (already) return { status: "replayed", routine: parsedRoutine(row) }
      if (row.updated_at !== request.version) return { status: "conflict", routine: parsedRoutine(row) }
      if (row.archived) return rejectedResult(ARCHIVED_MESSAGE)
      const at = stampNow()
      if (request.action === "pause") Object.assign(row, { paused_at: at })
      else if (request.action === "resume") Object.assign(row, { paused_at: null, resume_floor: today })
      else Object.assign(row, { postponed_occurrence: null, postponed_until: null })
      Object.assign(row, { updated_by: DEMO_USER_ID, updated_at: at })
      return { status: "saved", routine: parsedRoutine(row) }
    }

    case "postpone": {
      const row = routineOf(tables, request.id)
      if (!row) return rejectedResult(GONE_MESSAGE)
      const routine = parsedRoutine(row)
      if (routine.archived) return rejectedResult(ARCHIVED_MESSAGE)
      if (routine.paused_at !== null) return rejectedResult(PAUSED_MESSAGE)
      const status = routineStatusFromMarks(routine, demoCleaningMarks(row, tables.cleaning_logs), today)
      if (status.currentOccurrence === null || status.currentOccurrence !== request.seenOccurrence) {
        return { status: "conflict", routine }
      }
      const range = postponeRangeOf(routine, status, today)
      if (!range || request.until < range.min || request.until > range.max) return rejectedResult(INVALID_MESSAGE)
      if (row.postponed_occurrence === status.currentOccurrence && row.postponed_until === request.until) {
        return { status: "replayed", routine }
      }
      if (row.updated_at !== request.version) return { status: "conflict", routine }
      Object.assign(row, {
        postponed_occurrence: status.currentOccurrence,
        postponed_until: request.until,
        updated_by: DEMO_USER_ID,
        updated_at: stampNow(),
      })
      return { status: "saved", routine: parsedRoutine(row) }
    }
  }
}

export const saveCleaning: typeof Real.saveCleaning = async (request) => {
  if (!isCleaningRequest(request)) return rejectedResult(INVALID_MESSAGE)
  return updateDemoTables((tables) => save(tables, request))
}

export const loadCleaningHistory: typeof Real.loadCleaningHistory = async (request) => {
  if (!isCleaningHistoryRequest(request)) return { error: INVALID_MESSAGE }
  const rows = readDemoTable("cleaning_logs")
    .filter((row) => row.routine_id === request.routineId && row.voided_at === null)
    .map((row) => parsedLog(row))
    .filter((log) =>
      request.before === null
        ? true
        : log.created_at < request.before.createdAt ||
          (log.created_at === request.before.createdAt && log.id !== request.before.id),
    )
    .sort((a, b) => (a.created_at === b.created_at ? (a.id < b.id ? 1 : -1) : a.created_at < b.created_at ? 1 : -1))
  const page = rows.slice(0, CLEANING_HISTORY_PAGE)
  const last = page[page.length - 1]
  return {
    logs: page,
    next: rows.length > CLEANING_HISTORY_PAGE && last ? { createdAt: last.created_at, id: last.id } : null,
  }
}
