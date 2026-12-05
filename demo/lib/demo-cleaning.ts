import type { CleaningMarks } from "@/lib/domain/cleaning-schedule"
import type { Row } from "./demo-store"

/**
 * `cleaning_log_marks`（DB の関数）と同じ集計を店の行から行う。
 * - 前回実施日は、全ての周期の世代の有効な done から
 * - 閉じた回の鍵の最大・スキップの鍵の最大とその予定日は、今の周期の世代の有効な行だけから
 */
export function demoCleaningMarks(routine: Row, logs: readonly Row[]): CleaningMarks {
  const valid = logs.filter((log) => log.routine_id === routine.id && log.voided_at === null)
  const sameEpoch = valid.filter((log) => log.cadence_epoch === routine.cadence_epoch)
  const lastDoneOn = maxText(valid.filter((log) => log.kind === "done").map((log) => log.done_on))
  const maxOccurrence = maxText(sameEpoch.map((log) => log.occurrence))
  const skips = sameEpoch.filter((log) => log.kind !== "done" && typeof log.occurrence === "string")
  const maxSkipOccurrence = maxText(skips.map((log) => log.occurrence))
  const lastSkip = skips.find((log) => log.occurrence === maxSkipOccurrence)
  const lastSkipScheduledOn = typeof lastSkip?.scheduled_on === "string" ? lastSkip.scheduled_on : null
  return {
    lastDoneOn,
    maxOccurrence,
    maxSkipOccurrence,
    ...(lastSkipScheduledOn !== null ? { lastSkipScheduledOn } : {}),
  }
}

/** DB の関数の戻りの行の形（`parseCleaningMarksRow` が読む形）。有効な履歴の無い項目は行を返さぬ。 */
export function demoCleaningMarkRows(routines: readonly Row[], logs: readonly Row[]): Row[] {
  const rows: Row[] = []
  for (const routine of routines) {
    if (!logs.some((log) => log.routine_id === routine.id && log.voided_at === null)) continue
    const marks = demoCleaningMarks(routine, logs)
    rows.push({
      routine_id: routine.id,
      last_done_on: marks.lastDoneOn,
      max_occurrence: marks.maxOccurrence,
      max_skip_occurrence: marks.maxSkipOccurrence,
      last_skip_scheduled_on: marks.lastSkipScheduledOn ?? null,
    })
  }
  return rows
}

function maxText(values: readonly unknown[]): string | null {
  let max: string | null = null
  for (const value of values) {
    if (typeof value === "string" && (max === null || value > max)) max = value
  }
  return max
}
