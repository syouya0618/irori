import { describe, expect, it } from "vitest"
// build の script（scripts/demo/write-licenses.mjs）と同じ部品をそのまま確かめる
import { ALLOWED_LICENSES, bundledPackageDirs, licenseFromText, licenseOf, packageCandidatesOf, packageDirOf } from "../../scripts/demo/licenses-lib.mjs"

/**
 * デモに束ねた第三者の package を数える部品（scripts/demo/licenses-lib.mjs）。
 * 数え漏れは告知の漏れになり、取り違えは別の package の license を載せることになる。
 */

const PNPM = "turbopack:///[project]/node_modules/.pnpm"

describe("packageDirOf / packageCandidatesOf", () => {
  it("pnpm の置き場所でも素の node_modules でも、最も内側の package を採る", () => {
    expect(packageDirOf(`${PNPM}/clsx@2.1.1/node_modules/clsx/dist/clsx.mjs`)).toBe("node_modules/.pnpm/clsx@2.1.1/node_modules/clsx")
    expect(packageDirOf(`${PNPM}/@floating-ui+dom@1.7.6/node_modules/@floating-ui/dom/dist/x.mjs`))
      .toBe("node_modules/.pnpm/@floating-ui+dom@1.7.6/node_modules/@floating-ui/dom")
    expect(packageDirOf("turbopack:///[project]/node_modules/sonner/dist/index.mjs")).toBe("node_modules/sonner")
  })

  it("irori 自身の source は package に数えぬ", () => {
    expect(packageDirOf("turbopack:///[project]/src/components/baby/baby-log-form-sheet.tsx")).toBeNull()
    expect(packageCandidatesOf("turbopack:///[project]/demo/lib/demo-store.ts")).toEqual([])
  })

  it("包みの外を指す source（lucide-react の shared/src）は、pnpm の置き場所の名前から本来の package を引く", () => {
    const source = `${PNPM}/lucide-react@1.25.0_react@19.2.9/node_modules/shared/src/utils.ts`
    expect(packageCandidatesOf(source)).toEqual([
      "node_modules/.pnpm/lucide-react@1.25.0_react@19.2.9/node_modules/shared",
      "node_modules/.pnpm/lucide-react@1.25.0_react@19.2.9/node_modules/lucide-react",
    ])
    expect(packageCandidatesOf(`${PNPM}/@base-ui+react@1.6.0_x/node_modules/@base-ui/react/a.mjs`)).toContain(
      "node_modules/.pnpm/@base-ui+react@1.6.0_x/node_modules/@base-ui/react",
    )
  })

  it("実在する候補を選び、どれも無ければ『特定できぬ』として残す（黙って落とさぬ）", () => {
    const source = `${PNPM}/lucide-react@1.25.0_react@19.2.9/node_modules/shared/src/utils.ts`
    const real = "node_modules/.pnpm/lucide-react@1.25.0_react@19.2.9/node_modules/lucide-react"
    expect(bundledPackageDirs([[source]], (_s: string, candidates: string[]) => candidates.find((dir) => dir === real) ?? null))
      .toEqual({ dirs: [real], unresolved: [] })
    expect(bundledPackageDirs([[source]], () => null).unresolved).toEqual([
      "node_modules/.pnpm/lucide-react@1.25.0_react@19.2.9/node_modules/shared",
    ])
  })
})

describe("license の読み方", () => {
  it("欄の三つの書き方を読み、無ければ空", () => {
    expect(licenseOf({ license: "MIT" })).toBe("MIT")
    expect(licenseOf({ license: { type: "ISC" } })).toBe("ISC")
    expect(licenseOf({ licenses: [{ type: "MIT" }, { type: "Apache-2.0" }] })).toBe("MIT OR Apache-2.0")
    expect(licenseOf({})).toBe("")
  })

  it("欄の無い package は、MIT の定型の全文の時だけ MIT と読む", () => {
    const mit = "MIT License\n\nCopyright (c) Meta Platforms, Inc. and affiliates.\n\nPermission is hereby granted, free of charge, to any person..."
    expect(licenseFromText(mit)).toBe("MIT")
    expect(licenseFromText("Apache License\nVersion 2.0, January 2004")).toBe("")
    expect(licenseFromText("MIT License but with extra terms")).toBe("")
  })

  it("許す license は寛容なものだけ（GPL・LGPL・MPL・CC-BY は入らぬ）", () => {
    for (const ok of ["MIT", "ISC", "Apache-2.0", "BSD-3-Clause"]) expect(ALLOWED_LICENSES.has(ok)).toBe(true)
    for (const ng of ["GPL-3.0", "LGPL-3.0-or-later", "MPL-2.0", "CC-BY-4.0", ""]) expect(ALLOWED_LICENSES.has(ng)).toBe(false)
  })
})
