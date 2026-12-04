/**
 * デモの店が行に入れる時刻の表記。PostgREST が返す timestamptz の形（マイクロ秒・`+00:00`）に揃える。
 *
 * 版（`updated_at`）は書くたびに必ず進める。同じミリ秒に 2 度書いても同じ表記にせぬ — 本物の画面は
 * 版の一致で「自分の保存の再送」か「家族の変更」かを分けるゆえ、版が重なると衝突の判定が狂う。
 */
let lastMicros = 0

export function stampAt(ms: number): string {
  const micros = Math.max(Math.round(ms * 1000), lastMicros + 1)
  lastMicros = micros
  return formatMicros(micros)
}

export function stampNow(): string {
  return stampAt(Date.now())
}

/** 版を進めずに、ある時刻の表記だけを作る（合成データの記録時刻など）。 */
export function timestamptzOf(ms: number): string {
  return formatMicros(Math.round(ms * 1000))
}

function formatMicros(micros: number): string {
  const ms = Math.floor(micros / 1000)
  const iso = new Date(ms).toISOString() // 2026-12-04T01:02:03.456Z
  const fraction = String(micros % 1_000_000).padStart(6, "0")
  return `${iso.slice(0, 19)}.${fraction}+00:00`
}

/** JST の暦日（YYYY-MM-DD）と時刻（時・分）から epoch ms を作る。 */
export function jstMs(ymd: string, hour: number, minute: number): number {
  const [y, m, d] = ymd.split("-").map(Number)
  return Date.UTC(y, m - 1, d, hour - 9, minute)
}
