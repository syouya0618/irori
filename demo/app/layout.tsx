import type { Metadata, Viewport } from "next"
import { Toaster } from "@/components/ui/sonner"
import { DemoShell } from "../components/demo-shell"
import "./demo.css"
import "../../src/app/touch-zoom.css"

export const metadata: Metadata = {
  title: "うちのログ（デモ）",
  description: "架空のデータで操作できる、うちのログのデモ。保存は browser の中だけ。",
  robots: { index: false, follow: false },
  // 外の画像を取りに行かぬよう、空の icon を明示する（無いと browser が /favicon.ico を探して 404 を出す）
  icons: { icon: "data:," },
  // 配った commit の印（demo/next.config.ts）。公開の後に、実際のデモが入れ替わったかを外から確かめる
  other: { "irori-demo-commit": process.env.IRORI_DEMO_COMMIT ?? "local" },
}

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
}

/**
 * デモの根の layout。本物の `src/app/layout.tsx` と同じ CSS を読むが、次のものは置かぬ:
 * - `next/font/google`（build の時に外へ取りに行く。デモは外へ出ぬ）
 * - Service Worker の登録（本物の cache と混ぜぬ）
 * - 圏外の帯（デモは網を使わぬ）
 */
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="ja" suppressHydrationWarning>
      <head>
        {/* 本物の layout と同じテーマの先読み（静的な文字列。利用者の入力を含まぬ） */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t=localStorage.getItem("theme");if(t==="dark"||(t!=="light"&&matchMedia("(prefers-color-scheme:dark)").matches))document.documentElement.classList.add("dark")}catch(e){}})()`,
          }}
        />
      </head>
      <body className="min-h-dvh bg-background font-sans antialiased">
        <DemoShell>{children}</DemoShell>
        <Toaster />
      </body>
    </html>
  )
}
