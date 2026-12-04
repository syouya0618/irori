import { DEMO_USER_ID } from "../lib/demo-ids"
import { DEMO_TABLES, readDemoTable, type DemoTable, type Row } from "../lib/demo-store"

/**
 * `@/lib/supabase/client` の差し替え（デモの build だけ。`demo/next.config.ts` の resolveAlias）。
 *
 * 本物の画面が browser の client で行うのは、次の 3 つだけじゃ:
 * - 取り直し（`from(...).select(...)` に絞り込みと並べ替え）
 * - realtime の購読（`channel(...).on(...).subscribe(...)`）
 * - session の確かめ（`auth.getSession()` / `auth.getClaims()`）
 *
 * ここでは店の表を読むだけの最小の形を持つ。書き込み・RPC・扱わぬ表・扱わぬ絞り込みは、
 * 空の結果ではなく **error** を返す（空で返すと、本物の画面が「まだ記録がありません」と偽って描く）。
 * 書き込みは偽の action（`demo/fakes/*-actions.ts`）が店へ直に行う。
 *
 * realtime は「接続できた」を知らせるだけで、変更は流さぬ。デモは 1 つの browser の中で完結し、
 * 自分の保存は本物の画面の楽観更新と、店の購読による描き直しで映る。
 */

type Filter = (row: Row) => boolean
type QueryError = { message: string; code: string; details: string | null; hint: string | null }
type QueryResult = { data: unknown; error: QueryError | null; count: null; status: number; statusText: string }

const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T/

function queryError(message: string, code = "DEMO"): QueryError {
  return { message, code, details: null, hint: null }
}

function compare(a: unknown, b: unknown): number {
  if (typeof a === "string" && typeof b === "string" && TIMESTAMP_RE.test(a) && TIMESTAMP_RE.test(b)) {
    const diff = Date.parse(a) - Date.parse(b)
    if (diff !== 0 && !Number.isNaN(diff)) return diff < 0 ? -1 : 1
  }
  if (typeof a === "number" && typeof b === "number") return a === b ? 0 : a < b ? -1 : 1
  if (typeof a === "boolean" && typeof b === "boolean") return a === b ? 0 : a ? 1 : -1
  const sa = String(a)
  const sb = String(b)
  return sa === sb ? 0 : sa < sb ? -1 : 1
}

/** PostgREST の文字列の値を、行の値と比べられる形へ（`is.null` 等）。 */
function literal(value: string): unknown {
  if (value === "null") return null
  if (value === "true") return true
  if (value === "false") return false
  return value
}

function equals(rowValue: unknown, value: unknown): boolean {
  if (rowValue === null || rowValue === undefined || value === null || value === undefined) return false
  if (typeof rowValue === "number" && typeof value === "string") return rowValue === Number(value)
  return compare(rowValue, value) === 0
}

/** `.or("a.is.null,a.neq.pumped")` の各項（`列.演算子.値`）。扱う演算子は is / eq / neq だけ。 */
function orTerm(term: string): Filter | null {
  const match = /^([a-z_]+)\.(is|eq|neq)\.(.+)$/.exec(term.trim())
  if (!match) return null
  const [, column, op, raw] = match
  const value = literal(raw)
  if (op === "is") return (row) => (value === null ? row[column] === null || row[column] === undefined : row[column] === value)
  if (op === "eq") return (row) => equals(row[column], value)
  return (row) => row[column] !== null && row[column] !== undefined && !equals(row[column], value)
}

class DemoQuery implements PromiseLike<QueryResult> {
  private filters: Filter[] = []
  private orders: Array<{ column: string; ascending: boolean; nullsFirst: boolean }> = []
  private columns: string[] | null = null
  private rangeFrom = 0
  private rangeTo: number | null = null
  private mode: "many" | "single" | "maybeSingle" = "many"
  private problem: string | null = null
  private signal: AbortSignal | null = null

  constructor(private readonly table: string) {
    if (!(DEMO_TABLES as readonly string[]).includes(table)) {
      this.problem = `デモでは表「${table}」を扱わぬ`
    }
  }

  select(columns = "*"): this {
    if (columns.includes("(")) {
      this.problem = `デモでは埋め込みの select を扱わぬ: ${columns}`
      return this
    }
    const list = columns.split(",").map((c) => c.trim()).filter(Boolean)
    this.columns = list.includes("*") ? null : list
    return this
  }

  eq(column: string, value: unknown): this {
    this.filters.push((row) => equals(row[column], value))
    return this
  }
  neq(column: string, value: unknown): this {
    this.filters.push((row) => row[column] !== null && row[column] !== undefined && !equals(row[column], value))
    return this
  }
  gt(column: string, value: unknown): this {
    this.filters.push((row) => row[column] != null && compare(row[column], value) > 0)
    return this
  }
  gte(column: string, value: unknown): this {
    this.filters.push((row) => row[column] != null && compare(row[column], value) >= 0)
    return this
  }
  lt(column: string, value: unknown): this {
    this.filters.push((row) => row[column] != null && compare(row[column], value) < 0)
    return this
  }
  lte(column: string, value: unknown): this {
    this.filters.push((row) => row[column] != null && compare(row[column], value) <= 0)
    return this
  }
  in(column: string, values: readonly unknown[]): this {
    this.filters.push((row) => values.some((value) => equals(row[column], value)))
    return this
  }
  is(column: string, value: null | boolean): this {
    this.filters.push((row) => (value === null ? row[column] === null || row[column] === undefined : row[column] === value))
    return this
  }
  or(expression: string): this {
    const terms = expression.split(",").map(orTerm)
    if (terms.some((term) => term === null)) {
      this.problem = `デモでは or の式「${expression}」を扱わぬ`
      return this
    }
    const filters = terms as Filter[]
    this.filters.push((row) => filters.some((filter) => filter(row)))
    return this
  }
  order(column: string, options: { ascending?: boolean; nullsFirst?: boolean } = {}): this {
    const ascending = options.ascending ?? true
    this.orders.push({ column, ascending, nullsFirst: options.nullsFirst ?? !ascending })
    return this
  }
  limit(count: number): this {
    this.rangeTo = this.rangeFrom + count - 1
    return this
  }
  range(from: number, to: number): this {
    this.rangeFrom = from
    this.rangeTo = to
    return this
  }
  abortSignal(signal: AbortSignal): this {
    this.signal = signal
    return this
  }
  single(): this {
    this.mode = "single"
    return this
  }
  maybeSingle(): this {
    this.mode = "maybeSingle"
    return this
  }
  insert(): this {
    return this.readOnly("insert")
  }
  update(): this {
    return this.readOnly("update")
  }
  upsert(): this {
    return this.readOnly("upsert")
  }
  delete(): this {
    return this.readOnly("delete")
  }

  private readOnly(op: string): this {
    this.problem = `デモの browser client は読み取りだけ（${op} は偽の action が行う）`
    return this
  }

  private run(): QueryResult {
    if (this.signal?.aborted) {
      return { data: null, error: queryError("aborted", "20"), count: null, status: 0, statusText: "" }
    }
    if (this.problem) {
      console.error("[demo] supabase client:", this.problem)
      return { data: null, error: queryError(this.problem), count: null, status: 400, statusText: "Bad Request" }
    }
    let rows = readDemoTable(this.table as DemoTable).filter((row) => this.filters.every((filter) => filter(row)))
    if (this.orders.length > 0) {
      rows = [...rows].sort((a, b) => {
        for (const { column, ascending, nullsFirst } of this.orders) {
          const av = a[column]
          const bv = b[column]
          const aNull = av === null || av === undefined
          const bNull = bv === null || bv === undefined
          if (aNull || bNull) {
            if (aNull && bNull) continue
            return aNull === nullsFirst ? -1 : 1
          }
          const c = compare(av, bv)
          if (c !== 0) return ascending ? c : -c
        }
        return 0
      })
    }
    rows = rows.slice(this.rangeFrom, this.rangeTo === null ? undefined : this.rangeTo + 1)

    const projected: Row[] = []
    for (const row of rows) {
      if (this.columns === null) {
        projected.push({ ...row })
        continue
      }
      const out: Row = {}
      for (const column of this.columns) {
        if (!(column in row)) {
          const message = `デモの表「${this.table}」に列「${column}」が無い`
          console.error("[demo] supabase client:", message)
          return { data: null, error: queryError(message, "42703"), count: null, status: 400, statusText: "Bad Request" }
        }
        out[column] = row[column]
      }
      projected.push(out)
    }

    if (this.mode === "many") return { data: projected, error: null, count: null, status: 200, statusText: "OK" }
    if (projected.length > 1 || (this.mode === "single" && projected.length === 0)) {
      return {
        data: null,
        error: queryError("JSON object requested, multiple (or no) rows returned", "PGRST116"),
        count: null,
        status: 406,
        statusText: "Not Acceptable",
      }
    }
    return { data: projected[0] ?? null, error: null, count: null, status: 200, statusText: "OK" }
  }

  then<A = QueryResult, B = never>(
    onFulfilled?: ((value: QueryResult) => A | PromiseLike<A>) | null,
    onRejected?: ((reason: unknown) => B | PromiseLike<B>) | null,
  ): PromiseLike<A | B> {
    return Promise.resolve()
      .then(() => this.run())
      .then(onFulfilled, onRejected)
  }
}

type ChannelStatus = "SUBSCRIBED" | "CLOSED" | "CHANNEL_ERROR" | "TIMED_OUT"

class DemoChannel {
  private closed = false
  constructor(readonly topic: string) {}
  on(): this {
    return this
  }
  subscribe(callback?: (status: ChannelStatus, error?: Error) => void): this {
    setTimeout(() => {
      if (!this.closed) callback?.("SUBSCRIBED")
    }, 0)
    return this
  }
  unsubscribe(): Promise<"ok"> {
    this.closed = true
    return Promise.resolve("ok")
  }
}

const session = {
  access_token: "demo",
  token_type: "bearer",
  expires_in: 3600,
  expires_at: 4102444800,
  refresh_token: "demo",
  user: { id: DEMO_USER_ID, aud: "authenticated", role: "authenticated", app_metadata: {}, user_metadata: {} },
}

function demoClient() {
  return {
    from: (table: string) => new DemoQuery(table),
    rpc: (name: string) => {
      const query = new DemoQuery("__rpc__")
      console.error("[demo] supabase client: デモでは RPC を browser から呼ばぬ", { name })
      return query
    },
    channel: (topic: string) => new DemoChannel(topic),
    removeChannel: (channel: DemoChannel) => channel.unsubscribe(),
    removeAllChannels: () => Promise.resolve([]),
    auth: {
      getSession: async () => ({ data: { session }, error: null }),
      getUser: async () => ({ data: { user: session.user }, error: null }),
      getClaims: async () => ({ data: { claims: { sub: DEMO_USER_ID, role: "authenticated" } }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
      signOut: async () => ({ error: null }),
    },
  }
}

let shared: ReturnType<typeof demoClient> | null = null

/**
 * 本物の `createClient(childId?)` と同じ呼び方。型は本物の SupabaseClient として返す（呼び出し側の
 * 型を変えぬため）。中身は上の最小の形じゃ。
 */
export function createClient(_childId?: string): import("@supabase/supabase-js").SupabaseClient<import("@/lib/types/database").Database> {
  shared ??= demoClient()
  return shared as unknown as import("@supabase/supabase-js").SupabaseClient<import("@/lib/types/database").Database>
}
