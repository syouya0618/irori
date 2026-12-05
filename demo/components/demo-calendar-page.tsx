"use client"

import { Suspense } from "react"
import { useSearchParams } from "next/navigation"
import { CalendarView } from "@/components/calendar/calendar-view"
import type { CalendarEventRecord } from "@/components/calendar/use-month-events"
import { gridRangeOf } from "@/lib/domain/calendar-grid"
import { resolveCalendarDateView, type CalendarSearchParams } from "@/lib/domain/calendar-link"
import { DEMO_HOUSEHOLD_ID, DEMO_USER_ID } from "../lib/demo-ids"
import type { DemoState } from "../lib/demo-store"
import { useDemoState } from "../lib/use-demo-state"
import { DemoLoading } from "./demo-loading"

/**
 * 予定の画面（本物の `src/app/(main)/calendar/page.tsx` の写し）。月の格子に重なる予定を店から読み、
 * 本物の `CalendarView` を描く。月を移った後の取り直しは、本物どおり browser client の偽物が行う。
 * Google の同期と通知の既定はデモの外ゆえ、「同期なし」「既定なし」を渡す。
 */
export function DemoCalendarPage() {
  return (
    <Suspense fallback={<DemoLoading label="予定" />}>
      <DemoCalendarFromStore />
    </Suspense>
  )
}

function DemoCalendarFromStore() {
  const state = useDemoState()
  const params = useSearchParams()
  if (!state) return <DemoLoading label="予定" />
  const view = resolveCalendarDateView(Object.fromEntries(params.entries()) as CalendarSearchParams)
  return <CalendarFromState state={state} view={view} />
}

function CalendarFromState({ state, view }: { state: DemoState; view: ReturnType<typeof resolveCalendarDateView> }) {
  const { gridStart, gridEnd } = gridRangeOf(view.monthFirst)
  const events = state.tables.calendar_events
    .filter(
      (row) =>
        row.household_id === DEMO_HOUSEHOLD_ID &&
        String(row.start_date) <= gridEnd &&
        String(row.end_date) >= gridStart,
    )
    .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))
  return (
    <CalendarView
      initialEvents={events as unknown as CalendarEventRecord[]}
      householdId={DEMO_HOUSEHOLD_ID}
      initialView={view}
      syncScheduled={false}
      initialGoogleSyncedAt={null}
      defaultReminderMinutes={null}
      initialLoadFailed={false}
      initialPurposes={{ status: "ok", rows: [] }}
      userId={DEMO_USER_ID}
    />
  )
}
