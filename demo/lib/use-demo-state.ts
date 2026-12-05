"use client"

import { useSyncExternalStore } from "react"
import { getDemoState, subscribeDemoState, type DemoState } from "./demo-store"

/**
 * デモの店を読む hook。server の描画（build の時の prerender）と hydration の間は null を返し、
 * 画面は殻を出す。browser に着いてから店を読む。
 *
 * render の中で localStorage を直に読まぬ理由: build した日の「今日」で prerender された HTML と、
 * 開いた日の店とで hydration が食い違うからじゃ。
 */
export function useDemoState(): DemoState | null {
  return useSyncExternalStore(subscribeDemoState, getDemoState, getServerSnapshot)
}

function getServerSnapshot(): DemoState | null {
  return null
}
