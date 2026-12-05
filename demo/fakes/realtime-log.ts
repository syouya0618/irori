import type * as Real from "../../src/lib/supabase/realtime-log"

/**
 * `@/lib/supabase/realtime-log` のデモ版。本物は購読の異常を Server Action
 * （`realtime-anomaly-action.ts`）で server の log へ送る。デモは server を持たず、偽の client の
 * 購読は「接続できた」しか知らせぬゆえ、送る先も送るものも無い。console へ残すだけにする。
 */

export type RealtimeStatusContext = Real.RealtimeStatusContext

export const logRealtimeStatus: typeof Real.logRealtimeStatus = (channel, status, err, context = {}) => {
  if (status === "SUBSCRIBED" || (status === "CLOSED" && context.disposed)) {
    console.info(`[realtime] ${channel} ${status}（デモ）`)
    return
  }
  console.warn(`[realtime] ${channel} ${status}（デモ）`, { error: err?.message })
}

export const createRealtimeStatusLogger: typeof Real.createRealtimeStatusLogger = (channel) => {
  let disposed = false
  return {
    onStatus: (status, err) => logRealtimeStatus(channel, status, err, { disposed }),
    dispose: () => {
      disposed = true
    },
  }
}

export const logRealtimeEvent: typeof Real.logRealtimeEvent = (channel, payload) => {
  console.info(`[realtime] ${channel} event（デモ）`, payload)
}
