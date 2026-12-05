import { DEMO_STORE_KEY } from "./demo-ids"
import { forgetDemoState } from "./demo-store"

/**
 * デモの保存を全て消す key か。デモの店と、本物の component が書く `irori` で始まる key
 * （授乳タイマー・保存の控え・下書き・ツアーの既読など）を対象にする。
 *
 * `localStorage.clear()` は使わぬ。GitHub Pages のように同じ origin を他のサイトと分け合う
 * 置き場所では、他人の保存まで消してしまうからじゃ。
 */
export function isDemoOwnedKey(key: string): boolean {
  return key === DEMO_STORE_KEY || /^irori[-:._]/.test(key)
}

function removeOwnedKeys(storage: Storage): void {
  const keys: string[] = []
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (key !== null && isDemoOwnedKey(key)) keys.push(key)
  }
  for (const key of keys) storage.removeItem(key)
}

/** デモの保存を消し、記憶の中の店も捨てる。呼んだ側が読み直す（最初の合成データから始まる）。 */
export function clearDemoStorage(): void {
  for (const storage of [window.localStorage, window.sessionStorage]) {
    try {
      removeOwnedKeys(storage)
    } catch {
      // 保存が使えぬ端末では、消すものも無い
    }
  }
  forgetDemoState()
}
