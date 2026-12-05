import Link from "next/link"
import { BrushCleaning, ChevronRight, UtensilsCrossed } from "lucide-react"
import { ChoresHeader } from "@/components/chores/shared/chores-header"

/** 家事の入口（デモ版）。本物の家事の画面は server で読むゆえ、デモで触れる流れだけを並べる。 */
export default function Page() {
  return (
    <div className="flex flex-col gap-6 px-4 pt-12 pb-8">
      <ChoresHeader title="家事" backHref="/" backLabel="デモの入口" description="掃除の記録を試せます。" />
      <Link
        href="/chores/cleaning"
        className="glass flex min-h-11 items-center gap-3 rounded-2xl px-4 py-3 shadow-lg shadow-black/[0.04] transition-colors duration-200 hover:bg-primary/5"
      >
        <BrushCleaning className="size-5 shrink-0 text-primary" aria-hidden />
        <span className="flex-1 font-medium">掃除</span>
        <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
      </Link>
      <div className="glass flex min-h-11 items-center gap-3 rounded-2xl px-4 py-3 text-muted-foreground shadow-lg shadow-black/[0.04]">
        <UtensilsCrossed className="size-5 shrink-0" aria-hidden />
        <span className="flex-1">献立から買い物（デモは準備中）</span>
      </div>
    </div>
  )
}
