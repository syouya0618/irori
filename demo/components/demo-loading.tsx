import { Loader2 } from "lucide-react"

/** 店を読むまでの殻（build の時の prerender と hydration の間だけ出る）。 */
export function DemoLoading({ label }: { label: string }) {
  return (
    <div className="flex items-center justify-center gap-2 px-4 py-16 text-sm text-muted-foreground" role="status">
      <Loader2 className="size-4 animate-spin" aria-hidden />
      {label}を読み込んでいます
    </div>
  )
}
