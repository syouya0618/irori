import Link from "next/link"

/** デモに無い画面（睡眠・検索・設定の各項目など）。本物の画面へは飛ばさず、デモの入口へ戻す。 */
export default function NotFound() {
  return (
    <div className="flex flex-col items-start gap-4 px-4 pt-12 pb-8">
      <h1 className="text-xl font-semibold">この画面はデモにありません</h1>
      <p className="text-sm text-muted-foreground">
        デモで触れるのは、授乳タイマー・掃除のワンタップ・予定です。
      </p>
      <Link
        href="/"
        className="touch-target inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-medium text-primary-foreground transition-colors duration-200 hover:bg-primary-hover"
      >
        デモの入口へ
      </Link>
    </div>
  )
}
