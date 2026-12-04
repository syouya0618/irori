import { ChoresHeader } from "@/components/chores/shared/chores-header"
import { DemoResetButton } from "../../components/demo-shell"

/**
 * 設定（デモ版）。本物の設定は家族の招待・Google・通知・書き出しなど server と外の service に触れる
 * ものばかりゆえ、デモでは置かぬ。デモの保存を消す釦だけを置く。
 */
export default function Page() {
  return (
    <div className="flex flex-col gap-6 px-4 pt-12 pb-8">
      <ChoresHeader title="設定" backHref="/" backLabel="デモの入口" description="デモでは設定は変えられません。" />
      <section className="glass flex flex-col gap-3 rounded-2xl px-4 py-4 text-sm shadow-lg shadow-black/[0.04]">
        <h2 className="font-medium">デモの保存</h2>
        <p className="text-muted-foreground">
          このデモで押した記録・予定は、この browser の中にだけ残ります。消すと、最初の架空のデータから始め直します。
        </p>
        <div>
          <DemoResetButton />
        </div>
      </section>
    </div>
  )
}
