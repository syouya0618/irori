import type * as Real from "../../src/app/(main)/baby/actions"
import { validateLogTime } from "@/lib/domain/baby-log-time"
import { BOTTLE_DEFAULT_MAX_ML, BOTTLE_DEFAULT_MIN_ML, BOTTLE_DEFAULT_RANGE_ERROR } from "@/lib/domain/bottle-default"
import { BREAST_COUNT_MAX, deriveDurationMinFromSec } from "@/lib/domain/feeding"
import { STALE_SCREEN_SAVE_ERROR } from "@/lib/domain/timestamptz-text"
import type { BabyDiaryData, BabyLogData } from "@/lib/types/baby"
import { isClientId, newClientId } from "@/lib/utils/client-id"
import { todayJstString } from "@/lib/utils/date-jst"
import { stampNow } from "../lib/demo-clock"
import { DEMO_CHILD_ID, DEMO_HOUSEHOLD_ID, DEMO_USER_ID } from "../lib/demo-ids"
import { readDemoTable, updateDemoTables, type Row } from "../lib/demo-store"

/**
 * 育児の Server Action（`src/app/(main)/baby/actions.ts`）のデモ版。型は本物の export と同じ。
 *
 * 写した規則（本物の Action と DB の制約）:
 * - 冪等 id: 同じ id・同じ内容の再送は `replayed`、別の内容は `conflict`（二重に記録せぬ）
 * - 記録時刻を送らぬ記録は、店へ書いた時刻（本物は DB の `now()`）。応答に `loggedAt` と確定行を返す
 * - 母乳の左右の秒は両方そろえ、合計（`duration_sec`）は左右の和から導く
 * - 編集・削除は開いた時点の版（`updated_at`）を条件にする
 * 家族の別の端末との同時の保存は起きぬゆえ、その分岐は持たぬ。
 */

const MAX_MEMO_LENGTH = 1000
const CLIENT_ID_ERROR = "記録の識別子が不正です。画面を再読み込みしてからもう一度お試しください。"
const REPLAY_MISMATCH_ERROR = "この操作は少し前に別の内容で記録済みです。画面を更新して記録を確かめてください。"
const LOG_DELETED_ERROR = "この記録は他の端末で削除されていました。"
const MAX_DIARY_LENGTH = 5000

type Fields = Partial<Record<keyof BabyLogData, unknown>>

function rejected(error: string) {
  return { error, id: null, failure: "rejected" as const }
}

function baseValidation(input: { memo?: string | null; loggedAt?: string | null; clientId?: string }): string | null {
  if (input.memo && input.memo.length > MAX_MEMO_LENGTH) return `メモは${MAX_MEMO_LENGTH}文字以内で入力してください`
  if (input.loggedAt != null) {
    const timeError = validateLogTime(input.loggedAt)
    if (timeError) return timeError
  }
  if (input.clientId !== undefined && !isClientId(input.clientId)) return CLIENT_ID_ERROR
  return null
}

function asLog(row: Row): BabyLogData {
  return { ...row } as unknown as BabyLogData
}

function sameContent(existing: Row, body: Fields): boolean {
  for (const [key, sent] of Object.entries(body)) {
    if (sent === undefined) continue
    if (key === "logged_at") {
      if (Date.parse(String(sent)) !== Date.parse(String(existing[key]))) return false
      continue
    }
    if ((sent ?? null) !== (existing[key] ?? null)) return false
  }
  return true
}

const EMPTY_LOG: Fields = {
  feeding_type: null,
  amount_ml: null,
  breast_left_count: null,
  breast_right_count: null,
  breast_left_sec: null,
  breast_right_sec: null,
  breast_start_side: null,
  diaper_type: null,
  poop_amount: null,
  temperature: null,
  weight_g: null,
  height_cm: null,
  duration_min: null,
  duration_sec: null,
  memo: null,
}

/** 本物の `insertBabyLog` と同じ応答の形で、店へ 1 行書く。 */
function insertLog(body: Fields, clientId: string | undefined) {
  return updateDemoTables((tables) => {
    if (clientId !== undefined) {
      const existing = tables.baby_logs.find((row) => row.id === clientId)
      if (existing) {
        if (existing.household_id !== DEMO_HOUSEHOLD_ID) return rejected("授乳の記録に失敗しました。")
        if (!sameContent(existing, body)) {
          return { error: REPLAY_MISMATCH_ERROR, id: null, failure: "conflict" as const, conflict: { current: asLog(existing) } }
        }
        const log = asLog(existing)
        return { error: null, id: log.id, updatedAt: String(log.updated_at), loggedAt: log.logged_at, log, replayed: true as const }
      }
    }
    const at = stampNow()
    const row: Row = {
      id: clientId ?? newClientId(),
      household_id: DEMO_HOUSEHOLD_ID,
      child_id: DEMO_CHILD_ID,
      logged_by: DEMO_USER_ID,
      ...EMPTY_LOG,
      ...body,
      logged_at: body.logged_at ?? at,
      created_at: at,
      updated_at: at,
    }
    tables.baby_logs.push(row)
    const log = asLog(row)
    return { error: null, id: log.id, updatedAt: at, loggedAt: log.logged_at, log }
  })
}

function breastCountsError(left: unknown, right: unknown): string | null {
  const ok = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= BREAST_COUNT_MAX
  if (!ok(left) || !ok(right) || (left as number) + (right as number) < 1) {
    return `左右の回数は0〜${BREAST_COUNT_MAX}回・合計1回以上で指定してください`
  }
  return null
}

function breastSidesError(left: unknown, right: unknown): string | null {
  const ok = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= 10800
  if (!ok(left) || !ok(right) || (left as number) + (right as number) < 1) {
    return "左右の授乳時間は両方・各0〜180分・合計1秒以上で指定してください"
  }
  return null
}

export const recordFeeding: typeof Real.recordFeeding = async (input) => {
  const error = baseValidation(input)
  if (error) return rejected(error)
  const breast = input.feedingType === "breast"
  if (breast) {
    const countsError = breastCountsError(input.breastLeftCount, input.breastRightCount)
    if (countsError) return rejected(countsError)
  } else if (input.breastLeftCount != null || input.breastRightCount != null) {
    return rejected("この授乳タイプには左右の回数を指定できません")
  }
  const hasSides = input.breastLeftSec != null || input.breastRightSec != null
  if (hasSides) {
    if (!breast) return rejected("この授乳タイプには左右の時間を指定できません")
    if (input.durationSec != null) return rejected("左右の時間があるときは合計時間は指定できません（合計は自動計算されます）")
    const sidesError = breastSidesError(input.breastLeftSec, input.breastRightSec)
    if (sidesError) return rejected(sidesError)
  }
  if (input.breastStartSide != null && !breast) return rejected("開始側は母乳の記録にのみ指定できます")
  const durationSec = hasSides ? input.breastLeftSec! + input.breastRightSec! : (input.durationSec ?? null)
  return insertLog(
    {
      log_type: "feeding",
      feeding_type: input.feedingType,
      amount_ml: input.amountMl ?? null,
      duration_sec: durationSec,
      duration_min: deriveDurationMinFromSec(durationSec),
      breast_left_count: breast ? (input.breastLeftCount ?? null) : null,
      breast_right_count: breast ? (input.breastRightCount ?? null) : null,
      breast_left_sec: hasSides ? (input.breastLeftSec ?? null) : null,
      breast_right_sec: hasSides ? (input.breastRightSec ?? null) : null,
      breast_start_side: breast ? (input.breastStartSide ?? null) : null,
      ...(input.loggedAt != null && { logged_at: input.loggedAt }),
      memo: input.memo || null,
    },
    input.clientId,
  )
}

export const recordDiaper: typeof Real.recordDiaper = async (input) => {
  const error = baseValidation(input)
  if (error) return rejected(error)
  const allowsAmount = input.diaperType === "poop" || input.diaperType === "both"
  if (input.poopAmount != null && !allowsAmount) return rejected("うんちの量はうんちを含む記録にのみ指定できます")
  return insertLog(
    {
      log_type: "diaper",
      diaper_type: input.diaperType,
      poop_amount: allowsAmount ? (input.poopAmount ?? null) : null,
      ...(input.loggedAt != null && { logged_at: input.loggedAt }),
      memo: input.memo || null,
    },
    input.clientId,
  )
}

export const recordTemperature: typeof Real.recordTemperature = async (input) => {
  const error = baseValidation(input)
  if (error) return rejected(error)
  if (!Number.isFinite(input.temperature) || input.temperature < 34 || input.temperature > 42) {
    return rejected("体温は34.0〜42.0℃で入力してください")
  }
  return insertLog(
    {
      log_type: "temperature",
      temperature: input.temperature,
      ...(input.loggedAt != null && { logged_at: input.loggedAt }),
      memo: input.memo || null,
    },
    input.clientId,
  )
}

export const recordGrowth: typeof Real.recordGrowth = async (input) => {
  const error = baseValidation(input)
  if (error) return rejected(error)
  if (input.weightG == null && input.heightCm == null) return rejected("体重か身長を入力してください")
  return insertLog(
    {
      log_type: "growth",
      weight_g: input.weightG ?? null,
      height_cm: input.heightCm ?? null,
      ...(input.loggedAt != null && { logged_at: input.loggedAt }),
      memo: input.memo || null,
    },
    input.clientId,
  )
}

export const recordMemo: typeof Real.recordMemo = async (input) => {
  const error = baseValidation(input)
  if (error) return rejected(error)
  if (!input.memo.trim()) return rejected("メモを入力してください")
  return insertLog(
    { log_type: "memo", ...(input.loggedAt != null && { logged_at: input.loggedAt }), memo: input.memo },
    input.clientId,
  )
}

export const findBabyLogsByIds: typeof Real.findBabyLogsByIds = async (ids) => {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 20 || !ids.every(isClientId)) {
    return { error: CLIENT_ID_ERROR, logs: null }
  }
  const wanted = new Set(ids)
  const logs = readDemoTable("baby_logs")
    .filter((row) => row.household_id === DEMO_HOUSEHOLD_ID && wanted.has(String(row.id)))
    .map(asLog)
  return { error: null, logs }
}

/** 編集の項目（camelCase）を列へ写す。送っておらぬ項目は変えぬ。 */
function updatePayload(updates: Parameters<typeof Real.updateLog>[1]): Fields | string {
  const payload: Fields = {}
  if (updates.memo !== undefined) {
    if (updates.memo && updates.memo.length > MAX_MEMO_LENGTH) return `メモは${MAX_MEMO_LENGTH}文字以内で入力してください`
    payload.memo = updates.memo || null
  }
  if (updates.loggedAt !== undefined) {
    const timeError = validateLogTime(updates.loggedAt)
    if (timeError) return timeError
    payload.logged_at = updates.loggedAt
  }
  if (updates.feedingType !== undefined) {
    const breast = updates.feedingType === "breast"
    payload.feeding_type = updates.feedingType
    if (!breast) {
      Object.assign(payload, {
        breast_left_count: null,
        breast_right_count: null,
        breast_left_sec: null,
        breast_right_sec: null,
        breast_start_side: null,
      })
    } else {
      const countsError = breastCountsError(updates.breastLeftCount, updates.breastRightCount)
      if (countsError) return countsError
      payload.breast_left_count = updates.breastLeftCount
      payload.breast_right_count = updates.breastRightCount
      if (updates.breastStartSide !== undefined) payload.breast_start_side = updates.breastStartSide
    }
  }
  if (updates.amountMl !== undefined) payload.amount_ml = updates.amountMl
  const hasSides = updates.breastLeftSec != null || updates.breastRightSec != null
  if (hasSides) {
    if (updates.durationSec != null) return "左右の時間があるときは合計時間は指定できません（合計は自動計算されます）"
    const sidesError = breastSidesError(updates.breastLeftSec, updates.breastRightSec)
    if (sidesError) return sidesError
    const total = updates.breastLeftSec! + updates.breastRightSec!
    Object.assign(payload, {
      breast_left_sec: updates.breastLeftSec,
      breast_right_sec: updates.breastRightSec,
      duration_sec: total,
      duration_min: deriveDurationMinFromSec(total),
    })
  } else if (updates.durationSec !== undefined) {
    Object.assign(payload, {
      duration_sec: updates.durationSec,
      duration_min: deriveDurationMinFromSec(updates.durationSec),
    })
  }
  if (updates.diaperType !== undefined) {
    payload.diaper_type = updates.diaperType
    const allowsAmount = updates.diaperType === "poop" || updates.diaperType === "both"
    payload.poop_amount = allowsAmount ? (updates.poopAmount ?? null) : null
  }
  if (updates.temperature !== undefined) payload.temperature = updates.temperature
  if (updates.weightG !== undefined) payload.weight_g = updates.weightG
  if (updates.heightCm !== undefined) payload.height_cm = updates.heightCm
  return payload
}

export const updateLog: typeof Real.updateLog = async (logId, updates, expectedUpdatedAt) => {
  const payload = updatePayload(updates)
  if (typeof payload === "string") return { error: payload }
  return updateDemoTables((tables) => {
    const row = tables.baby_logs.find((log) => log.id === logId && log.household_id === DEMO_HOUSEHOLD_ID)
    if (!row) return { error: LOG_DELETED_ERROR, conflict: { current: null } }
    if (row.updated_at !== expectedUpdatedAt) {
      if (sameContent(row, payload)) return { error: null, log: asLog(row) }
      return { error: "この記録は別の端末で先に更新されていました（家族またはご自身）。", conflict: { current: asLog(row) } }
    }
    Object.assign(row, payload, { updated_at: stampNow() })
    return { error: null, log: asLog(row) }
  })
}

export const deleteLog: typeof Real.deleteLog = async (logId, expectedUpdatedAt) => {
  return updateDemoTables((tables) => {
    const index = tables.baby_logs.findIndex((log) => log.id === logId && log.household_id === DEMO_HOUSEHOLD_ID)
    if (index === -1) return { error: "既に削除されています。", alreadyDeleted: true as const }
    const row = tables.baby_logs[index]
    if (row.updated_at !== expectedUpdatedAt) {
      return {
        error: "この記録は別の端末で先に更新されていたため、削除しませんでした（家族またはご自身）。",
        conflict: { current: asLog(row) },
      }
    }
    tables.baby_logs.splice(index, 1)
    return { error: null }
  })
}

export const upsertBabyDiary: typeof Real.upsertBabyDiary = async (diaryDate, content, expectedUpdatedAt) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(diaryDate)) return { error: "日付の形式が不正です", diary: null }
  if (diaryDate > todayJstString()) return { error: "未来の日記は書けません", diary: null }
  const trimmed = content.trim()
  if (trimmed.length > MAX_DIARY_LENGTH) return { error: `日記は${MAX_DIARY_LENGTH}文字以内で入力してください`, diary: null }
  if (expectedUpdatedAt !== null && typeof expectedUpdatedAt !== "string") return { error: STALE_SCREEN_SAVE_ERROR, diary: null }
  return updateDemoTables((tables) => {
    const index = tables.baby_diaries.findIndex(
      (row) => row.household_id === DEMO_HOUSEHOLD_ID && row.diary_date === diaryDate,
    )
    const current = index === -1 ? null : tables.baby_diaries[index]
    const currentVersion = current ? String(current.updated_at) : null
    if (currentVersion !== expectedUpdatedAt) {
      if (current && current.content === trimmed) return { error: null, diary: current as unknown as BabyDiaryData }
      return {
        error: current
          ? "この日の日記は別の端末で先に保存されていました（家族またはご自身）。"
          : "この日の日記は別の端末で先に削除されていました（家族またはご自身）。",
        diary: null,
      }
    }
    if (trimmed === "") {
      if (index !== -1) tables.baby_diaries.splice(index, 1)
      return { error: null, diary: null }
    }
    const at = stampNow()
    if (current) {
      Object.assign(current, { content: trimmed, updated_at: at })
      return { error: null, diary: current as unknown as BabyDiaryData }
    }
    const row: Row = {
      id: newClientId(),
      household_id: DEMO_HOUSEHOLD_ID,
      child_id: DEMO_CHILD_ID,
      diary_date: diaryDate,
      content: trimmed,
      created_by: DEMO_USER_ID,
      created_at: at,
      updated_at: at,
    }
    tables.baby_diaries.push(row)
    return { error: null, diary: row as unknown as BabyDiaryData }
  })
}

export const updateBottleDefault: typeof Real.updateBottleDefault = async (input) => {
  const amount = input?.amountMl
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < BOTTLE_DEFAULT_MIN_ML || amount > BOTTLE_DEFAULT_MAX_ML) {
    return { ok: false, error: BOTTLE_DEFAULT_RANGE_ERROR }
  }
  return updateDemoTables((tables) => {
    const child = tables.children.find((row) => row.id === DEMO_CHILD_ID)
    if (!child) return { ok: false as const, error: "子どもの情報を取得できませんでした" }
    const currentMl = typeof child.bottle_default_ml === "number" ? child.bottle_default_ml : null
    if (currentMl === amount) return { ok: true as const, amountMl: amount }
    if (currentMl !== input.expectedMl) {
      return { ok: false as const, error: "いつもの量は別の端末で先に変更されていました。", conflict: { currentMl } }
    }
    Object.assign(child, { bottle_default_ml: amount, updated_at: stampNow() })
    return { ok: true as const, amountMl: amount }
  })
}
