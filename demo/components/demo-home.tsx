import Link from "next/link"
import { Baby, BrushCleaning, CalendarDays, ChevronRight } from "lucide-react"
import { DemoResetButton } from "./demo-shell"

/** デモで触れる流れ。ここに足した流れは e2e-demo にも一本ずつ試験を足す（README と PR テンプレート）。 */
const FLOWS = [
  { href: "/baby", label: "授乳タイマー", description: "左右を切り替えて測り、停めると記録に残る。", icon: Baby },
  { href: "/chores/cleaning", label: "掃除のワンタップ", description: "済んだ掃除を 1 回押すだけで記録。取り消しもできる。", icon: BrushCleaning },
  { href: "/calendar", label: "予定", description: "家族の予定を月で見て、足して、直す。", icon: CalendarDays },
] as const

export function DemoHome() {
  return (
    <div className="flex flex-col gap-6 px-4 pt-8 pb-8">
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold">うちのログ（デモ）</h1>
        <p className="text-sm text-muted-foreground">
          夫婦の育児の記録・家族の予定・家事をひとつにまとめる PWA の、操作できるデモです。
          家族も記録も全て架空で、ログインはありません。外の server や service とは通信せず、配っている静的なファイルだけを読みます。押した内容はこの browser の中にだけ残ります。
        </p>
      </header>
      <nav aria-label="デモで触れる流れ" className="flex flex-col gap-3">
        {FLOWS.map(({ href, label, description, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className="glass flex min-h-11 items-center gap-3 rounded-2xl px-4 py-3 shadow-lg shadow-black/[0.04] transition-colors duration-200 hover:bg-primary/5"
          >
            <Icon className="size-5 shrink-0 text-primary" aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{label}</span>
              <span className="text-sm text-muted-foreground">{description}</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </Link>
        ))}
      </nav>
      <section className="glass flex flex-col gap-2 rounded-2xl px-4 py-3 text-sm shadow-lg shadow-black/[0.04]">
        <h2 className="font-medium">このデモでできないこと</h2>
        <ul className="list-disc pl-5 text-muted-foreground">
          <li>家族の別の端末との同時の更新（デモは 1 つの browser の中だけで動きます）</li>
          <li>Google カレンダーとの連携・通知・書き出し・設定の変更</li>
          <li>献立から買い物の流れ（準備中）</li>
        </ul>
        <div>
          <DemoResetButton />
        </div>
      </section>
    </div>
  )
}
