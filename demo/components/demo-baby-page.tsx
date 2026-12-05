"use client"

import { Suspense } from "react"
import { useSearchParams } from "next/navigation"
import { BabyDashboard } from "@/components/baby/baby-dashboard"
import { ChildScopeProvider } from "@/components/baby/child-scope"
import type { CalendarEventRecord } from "@/components/calendar/use-month-events"
import { resolveBabyDate } from "@/lib/domain/baby-link"
import { WEEKLY_FETCH_DAYS } from "@/lib/domain/baby-weekly-summary"
import { decodeBottleDefault } from "@/lib/domain/bottle-default"
import type { BabyDiaryData, BabyLogData } from "@/lib/types/baby"
import { jstDayStartIso, shiftYmd, todayJstString } from "@/lib/utils/date-jst"
import { DEMO_CHILD_ID, DEMO_HOUSEHOLD_ID, DEMO_USER_ID } from "../lib/demo-ids"
import type { DemoState, Row } from "../lib/demo-store"
import { useDemoState } from "../lib/use-demo-state"
import { DemoLoading } from "./demo-loading"

/**
 * 育児の画面（本物の `src/app/(main)/baby/page.tsx` の写し）。本物は Server Component が DB を
 * 9 本並べて読み、`BabyDashboard` へ渡す。デモは同じ窓・同じ並びで店から組む（窓の正本は
 * `src/lib/supabase/baby-log-queries.ts`。その後の取り直しは本物どおり browser client の偽物が行う）。
 */
export function DemoBabyPage() {
  return (
    <Suspense fallback={<DemoLoading label="育児の記録" />}>
      <DemoBabyFromStore />
    </Suspense>
  )
}

function DemoBabyFromStore() {
  const state = useDemoState()
  const params = useSearchParams()
  if (!state) return <DemoLoading label="育児の記録" />
  const today = todayJstString()
  const selectedDate = resolveBabyDate({ date: params.get("date") ?? undefined }, today)
  return <BabyFromState state={state} today={today} selectedDate={selectedDate} />
}

function ms(value: unknown): number {
  return Date.parse(String(value))
}

function inWindow(row: Row, fromYmd: string, untilYmd: string): boolean {
  const at = ms(row.logged_at)
  return at >= Date.parse(jstDayStartIso(fromYmd)) && at < Date.parse(jstDayStartIso(untilYmd))
}

const newestFirst = (a: Row, b: Row) => ms(b.logged_at) - ms(a.logged_at)

function BabyFromState({ state, today, selectedDate }: { state: DemoState; today: string; selectedDate: string }) {
  const { tables } = state
  const child = tables.children.find((row) => row.id === DEMO_CHILD_ID)
  if (!child) return <DemoLoading label="育児の記録" />
  const logs = tables.baby_logs.filter((row) => row.household_id === DEMO_HOUSEHOLD_ID)
  const asLogs = (rows: Row[]) => rows as unknown as BabyLogData[]

  const dayLogs = logs.filter((row) => inWindow(row, selectedDate, shiftYmd(selectedDate, 1))).sort(newestFirst)
  const weekly = logs
    .filter((row) => inWindow(row, shiftYmd(today, -(WEEKLY_FETCH_DAYS - 1)), shiftYmd(today, 1)))
    .sort(newestFirst)
  const growth = logs.filter((row) => row.log_type === "growth").sort((a, b) => ms(a.logged_at) - ms(b.logged_at))
  const beforeToday = logs
    .filter((row) => row.log_type === "feeding" && ms(row.logged_at) < Date.parse(jstDayStartIso(today)))
    .sort(newestFirst)
  const lastFeeding = beforeToday[0] ?? null
  const lastNursing = beforeToday.find((row) => row.feeding_type === null || row.feeding_type !== "pumped") ?? null
  const diary = tables.baby_diaries.find(
    (row) => row.household_id === DEMO_HOUSEHOLD_ID && row.diary_date === selectedDate,
  )
  const tomorrow = shiftYmd(today, 1)
  const upcoming = tables.calendar_events
    .filter(
      (row) =>
        row.household_id === DEMO_HOUSEHOLD_ID &&
        String(row.end_date) >= today &&
        String(row.start_date) <= tomorrow,
    )
    .sort((a, b) => String(a.start_date).localeCompare(String(b.start_date)))
  const members = tables.profiles
    .filter((row) => row.household_id === DEMO_HOUSEHOLD_ID)
    .map((row) => ({ id: String(row.id), displayName: String(row.display_name ?? "") }))

  return (
    <ChildScopeProvider
      key={DEMO_CHILD_ID}
      scope={{ id: DEMO_CHILD_ID, isLegacy: false, updatedAt: String(child.updated_at) }}
    >
      <BabyDashboard
        // 本物の page と同じ key（持ち主・世帯・子ども・着地日）。店の更新では作り直さぬ
        key={`${DEMO_USER_ID}:${DEMO_HOUSEHOLD_ID}:${DEMO_CHILD_ID}:${selectedDate}`}
        initialSnapshotAt={Date.parse(state.seededAt)}
        initialLogs={asLogs(dayLogs)}
        initialWeeklyLogs={asLogs(weekly)}
        initialGrowthLogs={asLogs(growth)}
        householdId={DEMO_HOUSEHOLD_ID}
        userId={DEMO_USER_ID}
        initialDate={selectedDate}
        initialDiary={(diary as unknown as BabyDiaryData | undefined) ?? null}
        lastFeedingFallback={(lastFeeding as unknown as BabyLogData | null) ?? null}
        lastNursingFallback={(lastNursing as unknown as BabyLogData | null) ?? null}
        babyName={String(child.name)}
        babyBirthDate={typeof child.birth_date === "string" ? child.birth_date : null}
        babySex={child.sex === "male" || child.sex === "female" ? child.sex : null}
        feedingIntervalMin={Number(child.feeding_interval_min)}
        initialBottleDefault={decodeBottleDefault({ data: child, error: null })}
        initialUpcomingEvents={upcoming as unknown as CalendarEventRecord[]}
        initialUpcomingPurposes={{ status: "ok", rows: [] }}
        members={members}
        initialLoadErrors={{ logs: false, weekly: false, growth: false, diary: false, upcoming: false }}
      />
    </ChildScopeProvider>
  )
}
