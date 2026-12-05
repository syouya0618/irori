/**
 * デモの架空の世帯・利用者・子どもの ID。実在の誰とも結びつかぬ固定の値じゃ。
 *
 * 形は本物と同じ UUID（`isClientId` の検査を通る v4 の形）。本物の component は ID の形を
 * 検査するゆえ、`demo-user` のような文字列にすると記録が「読めぬ行」として落ちる。
 */
export const DEMO_HOUSEHOLD_ID = "d0000000-0000-4000-8000-000000000001"
export const DEMO_USER_ID = "d0000000-0000-4000-8000-000000000002"
export const DEMO_PARTNER_ID = "d0000000-0000-4000-8000-000000000003"
export const DEMO_CHILD_ID = "d0000000-0000-4000-8000-000000000004"

/** 画面に出す架空の名前（実在の人や家族ではない）。 */
export const DEMO_USER_NAME = "みどり（デモ）"
export const DEMO_PARTNER_NAME = "そら（デモ）"
export const DEMO_CHILD_NAME = "ひなた"

/** デモが端末の保存に使う key の前置き。リセットはこの key と、デモの利用者の key だけを消す。 */
export const DEMO_STORE_KEY = "irori-demo:v1"
