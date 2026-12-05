import type * as Real from "../../src/app/(main)/chores/garbage/actions"
import { rejectedResult } from "@/lib/domain/rpc-outcome"

/**
 * ごみの日の分類の Server Action のデモ版。予定の画面が import するゆえ差し替えるが、
 * ごみの日の流れはデモの外じゃ。保存は「デモでは使えません」で断る（書いたとは偽らぬ）。
 */
export const submitGarbageRequest: typeof Real.submitGarbageRequest = async () =>
  rejectedResult("デモでは、ごみの日の分類は使えません。")
