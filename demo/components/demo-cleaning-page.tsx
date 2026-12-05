"use client"

import { ChoresHeader } from "@/components/chores/shared/chores-header"
import { KeepLastGood } from "@/components/chores/shared/keep-last-good"
import { SegmentLinks } from "@/components/chores/shared/segment-links"
import { CleaningView } from "@/components/chores/cleaning/cleaning-view"
import {
  CLEANING_LOG_LIMIT,
  CLEANING_ROUTINE_LIMIT,
  parseCleaningLog,
  parseCleaningMarksRow,
  parseCleaningRoutine,
} from "@/lib/domain/cleaning"
import type { CleaningLog, CleaningMarks, CleaningRoutine } from "@/lib/domain/cleaning-schedule"
import { todayJstString } from "@/lib/utils/date-jst"
import { demoCleaningMarkRows } from "../lib/demo-cleaning"
import { DEMO_HOUSEHOLD_ID, DEMO_USER_ID } from "../lib/demo-ids"
import type { DemoState, Row } from "../lib/demo-store"
import { useDemoState } from "../lib/use-demo-state"
import { DemoLoading } from "./demo-loading"

/**
 * 掃除の画面（本物の `CleaningPageContent` の写し）。本物は Server Component が DB から読んで
 * `CleaningView` へ渡す。デモは店から同じ形の props を組み、同じ `CleaningView` を描く。
 * 保存の後は店の購読で描き直す（本物の `revalidatePath` の代わり）。
 */
export function DemoCleaningPage({ view }: { view: "calendar" | "status" }) {
  const state = useDemoState()
  const scope = `cleaning:${view}:${DEMO_USER_ID}:${DEMO_HOUSEHOLD_ID}`
  return (
    <div className="flex flex-col gap-6 px-4 pt-12 pb-8">
      <ChoresHeader
        title="掃除"
        description={view === "calendar" ? "やった掃除を記録して、家族で共有。" : "最後に掃除した日が、ひと目で分かる。"}
      />
      <SegmentLinks
        label="掃除の画面"
        items={[
          { href: "/chores/cleaning", label: "カレンダー" },
          { href: "/chores/cleaning/status", label: "掃除状況" },
        ]}
      />
      <KeepLastGood scope={scope}>
        {state ? <CleaningFromStore state={state} view={view} scope={scope} /> : <DemoLoading label="掃除の項目" />}
      </KeepLastGood>
    </div>
  )
}

function byCreated(a: Row, b: Row): number {
  return String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id))
}

function CleaningFromStore({ state, view, scope }: { state: DemoState; view: "calendar" | "status"; scope: string }) {
  const routineRows = state.tables.cleaning_routines
    .filter((row) => row.household_id === DEMO_HOUSEHOLD_ID)
    .sort((a, b) => Number(a.archived) - Number(b.archived) || byCreated(a, b))
  const routines: CleaningRoutine[] = []
  let unreadableRoutines = 0
  for (const row of routineRows.slice(0, CLEANING_ROUTINE_LIMIT)) {
    const routine = parseCleaningRoutine(row)
    if (routine) routines.push(routine)
    else unreadableRoutines += 1
  }

  const marks: Record<string, CleaningMarks> = {}
  for (const row of demoCleaningMarkRows(routineRows, state.tables.cleaning_logs)) {
    const parsed = parseCleaningMarksRow(row)
    if (parsed) marks[parsed.routineId] = parsed.marks
  }

  const logRows = state.tables.cleaning_logs
    .filter((row) => row.household_id === DEMO_HOUSEHOLD_ID && row.voided_at === null)
    .sort((a, b) => byCreated(b, a))
  const logs: CleaningLog[] = []
  for (const row of logRows.slice(0, CLEANING_LOG_LIMIT)) {
    const log = parseCleaningLog(row)
    if (log) logs.push(log)
  }

  return (
    <CleaningView
      key={scope}
      view={view}
      owner={{ userId: DEMO_USER_ID, householdId: DEMO_HOUSEHOLD_ID }}
      today={todayJstString()}
      routines={routines}
      marks={marks}
      logs={logs}
      unreadableRoutines={unreadableRoutines}
      routinesTruncated={routineRows.length > CLEANING_ROUTINE_LIMIT}
      historyFailed={false}
      historyTruncated={logRows.length > CLEANING_LOG_LIMIT}
    />
  )
}
