"use client"

import { useState, type ReactNode } from "react"
import { FlaskConical, RotateCcw } from "lucide-react"
import { BottomNav } from "@/components/common/bottom-nav"
import { installDemoApi } from "../lib/demo-api"
import { clearDemoStorage } from "../lib/demo-reset"

const BASE_PATH = process.env.IRORI_DEMO_BASE_PATH ?? ""

// 本物の component が `/api/version` 等を読む前に、browser の中の答え手を置く（module の評価の時）
if (typeof window !== "undefined") installDemoApi(BASE_PATH)

/**
 * デモの殻。本物の `(main)/layout.tsx` と同じ寸法（`max-w-lg`・`pb-nav`）で中身を包み、
 * 上に「デモである」ことの帯、下に本物の BottomNav を置く。
 *
 * 本物の layout にある次のものは置かぬ: 認証と世帯の確かめ・Service Worker・版の更新の案内・
 * 通知の購読の張り直し・使い方のツアー。どれも server か本物の端末の保存に触れるからじゃ。
 */
export function DemoShell({ children }: { children: ReactNode }) {
  return (
    <div className="min-h-dvh bg-background">
      <DemoBanner />
      <main className="mx-auto max-w-lg pb-nav">{children}</main>
      <BottomNav />
    </div>
  )
}

function DemoBanner() {
  return (
    <div role="note" aria-label="デモの説明" className="mx-auto max-w-lg px-4 pt-3">
      <div className="glass flex items-center gap-3 rounded-2xl px-4 py-2 text-sm shadow-lg shadow-black/[0.04]">
        <FlaskConical className="size-4 shrink-0 text-primary" aria-hidden />
        <p className="min-w-0 flex-1 text-muted-foreground">
          デモです。家族も記録も架空で、保存はこの browser の中だけに残ります。
        </p>
        <DemoResetButton compact />
      </div>
      {/* 束ねた第三者のソフトウェアの著作権表示と license の全文（scripts/demo/write-licenses.mjs が build の時に作る） */}
      <a
        href={`${BASE_PATH}/third-party-licenses/`}
        className="inline-flex min-h-11 items-center px-1 text-xs text-muted-foreground underline underline-offset-4 transition-colors duration-200 hover:text-foreground"
      >
        使っているソフトウェアのライセンス
      </a>
    </div>
  )
}

/** デモの保存を消して、最初の合成データから始め直す。押し間違いを防ぐため 2 段階で確かめる。 */
export function DemoResetButton({ compact = false }: { compact?: boolean }) {
  const [confirming, setConfirming] = useState(false)

  if (!confirming) {
    return (
      <button
        type="button"
        onClick={() => setConfirming(true)}
        className="touch-target inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-xl px-3 text-sm font-medium text-primary transition-colors duration-200 hover:bg-primary/10"
      >
        <RotateCcw className="size-4" aria-hidden />
        {compact ? "リセット" : "デモをリセット"}
      </button>
    )
  }
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={() => {
          clearDemoStorage()
          window.location.reload()
        }}
        className="touch-target inline-flex min-h-11 items-center rounded-xl bg-primary px-3 text-sm font-medium text-primary-foreground transition-colors duration-200 hover:bg-primary-hover"
      >
        消して始め直す
      </button>
      <button
        type="button"
        onClick={() => setConfirming(false)}
        className="touch-target inline-flex min-h-11 items-center rounded-xl px-3 text-sm text-muted-foreground transition-colors duration-200 hover:bg-muted"
      >
        やめる
      </button>
    </span>
  )
}
