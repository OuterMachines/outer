import type { SettlementDiagnostic } from "@outer/gate/contracts/task"

export function settlementDiagnostic(
  code: string,
  summary: string,
): SettlementDiagnostic {
  const text = summary.trim()
  return { code, summary: text.length > 0 ? text : code }
}
