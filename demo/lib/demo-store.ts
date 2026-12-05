import { DEMO_STORE_KEY } from "./demo-ids"
import { seedDemoTables } from "./demo-seed"

/**
 * デモの合成データの店。保存先は、この browser の localStorage の 1 つの key だけじゃ。
 *
 * - 本物の DB・認証・API には一切つながらぬ。書き込みは全てこの店へ行く
 * - 店は「外の store」として持ち、画面は `useSyncExternalStore` で読む（`use-demo-state.ts`）。
 *   書くたびに新しい snapshot を作り、購読者へ知らせる。本物の画面が受け取る
 *   「保存の後に Server Component が描き直す」の代わりじゃ
 * - localStorage が使えぬ（private mode・容量切れ）時は、このページの間だけ記憶に持つ
 *
 * 行は DB の列の名前のまま持つ（`snake_case`）。本物の parse 関数（`parseCleaningRoutine` 等）に
 * そのまま通せるようにするためじゃ。
 */

export type Row = Record<string, unknown>

export const DEMO_TABLES = [
  "children",
  "profiles",
  "baby_logs",
  "baby_diaries",
  "feeding_amount_history",
  "calendar_events",
  "cleaning_routines",
  "cleaning_logs",
] as const
export type DemoTable = (typeof DEMO_TABLES)[number]

export type DemoTables = Record<DemoTable, Row[]>

export interface DemoState {
  schema: 1
  /** 合成データを作った時刻（ISO）。日付は全て、この日を「今日」として組んである */
  seededAt: string
  tables: DemoTables
}

const SCHEMA = 1

let state: DemoState | null = null
/** localStorage へ書けなかった（このページの間だけ記憶に持っておる） */
let memoryOnly = false
const listeners = new Set<() => void>()

function isDemoState(value: unknown): value is DemoState {
  if (typeof value !== "object" || value === null) return false
  const v = value as Partial<DemoState>
  if (v.schema !== SCHEMA || typeof v.seededAt !== "string") return false
  if (typeof v.tables !== "object" || v.tables === null) return false
  return DEMO_TABLES.every((name) => Array.isArray((v.tables as Partial<DemoTables>)[name]))
}

function readStored(): DemoState | null {
  try {
    const raw = window.localStorage.getItem(DEMO_STORE_KEY)
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isDemoState(parsed) ? parsed : null
  } catch {
    return null
  }
}

function persist(next: DemoState): void {
  try {
    window.localStorage.setItem(DEMO_STORE_KEY, JSON.stringify(next))
    memoryOnly = false
  } catch {
    memoryOnly = true
  }
}

function freshState(now: Date): DemoState {
  return { schema: SCHEMA, seededAt: now.toISOString(), tables: seedDemoTables(now) }
}

/** 今の snapshot。初めて呼ばれた時に、保存済みの店を読むか、無ければ合成データを作る。 */
export function getDemoState(): DemoState {
  if (state) return state
  if (typeof window === "undefined") {
    throw new Error("demo store is browser-only")
  }
  const stored = readStored()
  if (stored) {
    state = stored
  } else {
    state = freshState(new Date())
    persist(state)
  }
  return state
}

export function isDemoStoreMemoryOnly(): boolean {
  return memoryOnly
}

export function subscribeDemoState(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function emit(): void {
  for (const listener of [...listeners]) listener()
}

/**
 * 店を書き換える。`mutate` は写しの表を受け取り、そこへ書く。書いた後に保存し、購読者へ知らせる。
 * 戻り値は `mutate` の戻り値（書いた行など）。
 */
export function updateDemoTables<T>(mutate: (tables: DemoTables) => T): T {
  const current = getDemoState()
  const tables = structuredClone(current.tables)
  const result = mutate(tables)
  state = { ...current, tables }
  persist(state)
  emit()
  return result
}

/** 表を読む（写しは作らぬ。呼び出し側は書き換えぬこと）。 */
export function readDemoTable(name: DemoTable): readonly Row[] {
  return getDemoState().tables[name]
}

/** 試験用: 店を合成データの初期の状態へ戻す（保存も上書きする）。 */
export function resetDemoStateForTest(now: Date): void {
  state = freshState(now)
  persist(state)
  emit()
}

/** 記憶の中の店を捨てる（リセットの後の読み直しの前・試験の後片付け）。 */
export function forgetDemoState(): void {
  state = null
}
