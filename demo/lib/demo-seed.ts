import { shiftYmd, todayJstString } from "@/lib/utils/date-jst"
import { jstMs, timestamptzOf } from "./demo-clock"
import {
  DEMO_CHILD_ID,
  DEMO_CHILD_NAME,
  DEMO_HOUSEHOLD_ID,
  DEMO_PARTNER_ID,
  DEMO_PARTNER_NAME,
  DEMO_USER_ID,
  DEMO_USER_NAME,
} from "./demo-ids"
import type { DemoTables, Row } from "./demo-store"

/**
 * デモの合成データ。全て架空で、実在の家族・人・予定とは関係ない。
 *
 * 日付は「作った日（JST）」を今日として組む。翌日以降に開いても、記録はその日のまま残る
 * （本物と同じ。古くなったら設定の画面の「デモをリセット」で作り直せる）。
 *
 * ID は種から決まる UUID の形にする（同じ種なら同じ ID。試験で行を指せるように）。
 */
export function seedDemoTables(now: Date): DemoTables {
  const today = todayJstString(now)
  const nowMs = now.getTime()
  const created = timestamptzOf(nowMs - 90 * 24 * 3600_000)

  return {
    children: [childRow(today, created)],
    profiles: [
      { id: DEMO_USER_ID, household_id: DEMO_HOUSEHOLD_ID, display_name: DEMO_USER_NAME },
      { id: DEMO_PARTNER_ID, household_id: DEMO_HOUSEHOLD_ID, display_name: DEMO_PARTNER_NAME },
    ],
    baby_logs: babyLogs(today, nowMs),
    baby_diaries: [
      {
        id: seededId("diary", 1),
        household_id: DEMO_HOUSEHOLD_ID,
        child_id: DEMO_CHILD_ID,
        diary_date: shiftYmd(today, -1),
        content: "はじめて声を出して笑った（デモの日記）。",
        created_by: DEMO_PARTNER_ID,
        updated_at: timestamptzOf(nowMs - 20 * 3600_000),
        created_at: timestamptzOf(nowMs - 20 * 3600_000),
      },
    ],
    feeding_amount_history: [100, 120, 140].map((amount, index) => ({
      user_id: DEMO_USER_ID,
      household_id: DEMO_HOUSEHOLD_ID,
      child_id: DEMO_CHILD_ID,
      feeding_type: "bottle",
      amount_ml: amount,
      use_order: index + 1,
    })),
    calendar_events: calendarEvents(today, nowMs),
    cleaning_routines: cleaningRoutines(today, created),
    cleaning_logs: cleaningLogs(today, nowMs),
  }
}

/** 種（文字列と番号）から決まる v4 の形の UUID。 */
export function seededId(kind: string, n: number): string {
  let h = 2166136261
  for (const char of `${kind}:${n}`) {
    h ^= char.codePointAt(0) ?? 0
    h = Math.imul(h, 16777619) >>> 0
  }
  const a = h.toString(16).padStart(8, "0")
  const b = (n % 0x10000).toString(16).padStart(4, "0")
  const c = (h >>> 16).toString(16).padStart(4, "0").slice(1)
  const d = ((h ^ 0x5a5a5a5a) >>> 0).toString(16).padStart(8, "0")
  return `${a}-${b}-4${c}-8${b.slice(1)}-${d}${b}`
}

function childRow(today: string, created: string): Row {
  return {
    id: DEMO_CHILD_ID,
    household_id: DEMO_HOUSEHOLD_ID,
    name: DEMO_CHILD_NAME,
    birth_date: shiftYmd(today, -74),
    sex: "female",
    is_legacy: false,
    feeding_interval_min: 180,
    bottle_default_ml: 120,
    created_at: created,
    updated_at: created,
  }
}

function babyLog(
  n: number,
  loggedMs: number,
  by: string,
  fields: Partial<Record<string, unknown>>,
): Row {
  const at = timestamptzOf(loggedMs)
  return {
    id: seededId("baby_log", n),
    household_id: DEMO_HOUSEHOLD_ID,
    child_id: DEMO_CHILD_ID,
    log_type: "feeding",
    logged_at: at,
    logged_by: by,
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
    created_at: at,
    updated_at: at,
    ...fields,
  }
}

/** 今日を含む 7 日分の授乳・おむつと、成長の記録。今日の分は今より前の時刻だけを置く。 */
function babyLogs(today: string, nowMs: number): Row[] {
  const rows: Row[] = []
  let n = 0
  for (let back = 6; back >= 0; back--) {
    const day = shiftYmd(today, -back)
    const feedings: Array<[number, number]> = [
      [1, 10], [4, 20], [7, 5], [10, 15], [13, 0], [16, 10], [19, 20], [22, 30],
    ]
    for (const [hour, minute] of feedings) {
      const ms = jstMs(day, hour, minute)
      if (ms >= nowMs - 5 * 60_000) continue
      n += 1
      const breast = n % 3 === 0
      rows.push(
        babyLog(
          n,
          ms,
          n % 2 === 0 ? DEMO_USER_ID : DEMO_PARTNER_ID,
          breast
            ? {
                feeding_type: "breast",
                breast_left_count: 1,
                breast_right_count: 1,
                breast_left_sec: 480,
                breast_right_sec: 420,
                breast_start_side: "left",
                duration_sec: 900,
              }
            : { feeding_type: "bottle", amount_ml: 120 },
        ),
      )
      const diaperMs = ms + 40 * 60_000
      if (diaperMs < nowMs - 5 * 60_000 && n % 2 === 1) {
        n += 1
        rows.push(
          babyLog(n, diaperMs, DEMO_PARTNER_ID, {
            log_type: "diaper",
            diaper_type: n % 4 === 0 ? "both" : "pee",
            poop_amount: n % 4 === 0 ? "small" : null,
          }),
        )
      }
    }
  }
  for (const [n2, back, grams] of [[901, 28, 4650], [902, 14, 5020], [903, 1, 5380]] as const) {
    rows.push(babyLog(n2, jstMs(shiftYmd(today, -back), 9, 0), DEMO_USER_ID, { log_type: "growth", weight_g: grams }))
  }
  return rows
}

function calendarEvent(n: number, nowMs: number, fields: Partial<Record<string, unknown>>): Row {
  const at = timestamptzOf(nowMs - 3 * 24 * 3600_000)
  const id = seededId("calendar_event", n)
  return {
    id,
    household_id: DEMO_HOUSEHOLD_ID,
    title: "",
    memo: null,
    is_all_day: true,
    start_date: "",
    end_date: "",
    start_at: null,
    end_at: null,
    source: "native",
    series_id: null,
    child_id: null,
    medical_record_id: null,
    google_event_id: null,
    google_calendar_id: null,
    recurring_event_id: null,
    event_uid: id,
    created_by: DEMO_USER_ID,
    updated_at: at,
    created_at: at,
    ...fields,
  }
}

function timed(day: string, hour: number, minute: number, minutes: number) {
  const start = jstMs(day, hour, minute)
  return {
    is_all_day: false,
    start_date: day,
    end_date: day,
    start_at: timestamptzOf(start),
    end_at: timestamptzOf(start + minutes * 60_000),
  }
}

function calendarEvents(today: string, nowMs: number): Row[] {
  return [
    calendarEvent(1, nowMs, { title: "3か月健診（架空）", ...timed(shiftYmd(today, 2), 10, 0, 60), child_id: DEMO_CHILD_ID }),
    calendarEvent(2, nowMs, { title: "ふたりで買い出し", ...timed(today, 15, 0, 90) }),
    calendarEvent(3, nowMs, { title: "祖父母が来る（架空）", start_date: shiftYmd(today, 1), end_date: shiftYmd(today, 1) }),
    calendarEvent(4, nowMs, { title: "予防接種（架空）", ...timed(shiftYmd(today, 9), 14, 30, 30), child_id: DEMO_CHILD_ID }),
    calendarEvent(5, nowMs, { title: "家族の旅行（架空）", start_date: shiftYmd(today, 16), end_date: shiftYmd(today, 18) }),
    calendarEvent(6, nowMs, { title: "粗大ごみの申し込み", start_date: shiftYmd(today, -3), end_date: shiftYmd(today, -3) }),
  ]
}

function cleaningRoutine(
  n: number,
  created: string,
  fields: Partial<Record<string, unknown>>,
): Row {
  return {
    id: seededId("cleaning_routine", n),
    household_id: DEMO_HOUSEHOLD_ID,
    name: "",
    location: null,
    cadence_unit: "week",
    cadence_interval: 1,
    schedule_mode: "after_done",
    anchor_date: "",
    postponed_occurrence: null,
    postponed_until: null,
    paused_at: null,
    resume_floor: null,
    archived: false,
    cadence_epoch: 0,
    created_by: DEMO_USER_ID,
    updated_by: DEMO_USER_ID,
    updated_at: created,
    created_at: created,
    ...fields,
  }
}

/**
 * 期限を過ぎた項目（換気扇）・今日の前後の項目（お風呂）・この後の項目（トイレ・冷蔵庫）が混ざるように置く。
 * 固定の周期（トイレ）は基準日からの格子の上で回が決まる。
 */
function cleaningRoutines(today: string, created: string): Row[] {
  const anchor = shiftYmd(today, -60)
  const toiletAnchor = shiftYmd(today, -10)
  return [
    cleaningRoutine(1, created, { name: "お風呂の排水口", location: "浴室", anchor_date: anchor }),
    cleaningRoutine(2, created, {
      name: "トイレ",
      location: "トイレ",
      anchor_date: toiletAnchor,
      schedule_mode: "fixed",
      resume_floor: toiletAnchor,
    }),
    cleaningRoutine(3, created, { name: "換気扇", location: "台所", anchor_date: anchor, cadence_unit: "month", cadence_interval: 3 }),
    cleaningRoutine(4, created, { name: "冷蔵庫の整理", location: "台所", anchor_date: shiftYmd(today, 5), cadence_unit: "month" }),
  ]
}

function cleaningLog(
  n: number,
  routineN: number,
  doneOn: string,
  occurrence: string,
  nowMs: number,
): Row {
  const at = timestamptzOf(nowMs - n * 3600_000)
  return {
    id: seededId("cleaning_log", n),
    household_id: DEMO_HOUSEHOLD_ID,
    routine_id: seededId("cleaning_routine", routineN),
    kind: "done",
    done_on: doneOn,
    occurrence,
    scheduled_on: null,
    cadence_epoch: 0,
    note: null,
    voided_at: null,
    voided_by: null,
    created_by: n % 2 === 0 ? DEMO_USER_ID : DEMO_PARTNER_ID,
    updated_at: at,
    created_at: at,
  }
}

/** お風呂は 8 日前（期限を少し過ぎた）、トイレは 3 日前の回が済み、換気扇は 100 日前、冷蔵庫は未記録。 */
function cleaningLogs(today: string, nowMs: number): Row[] {
  const bath = shiftYmd(today, -8)
  const toilet = shiftYmd(today, -3)
  const fan = shiftYmd(today, -100)
  return [
    cleaningLog(1, 1, bath, bath, nowMs),
    cleaningLog(2, 2, toilet, toilet, nowMs),
    cleaningLog(3, 3, fan, fan, nowMs),
  ]
}
