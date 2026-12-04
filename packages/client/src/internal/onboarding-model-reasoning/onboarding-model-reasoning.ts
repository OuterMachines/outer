import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"

export function onboardingModelReasoning(
  variants: ReadonlyArray<string> | undefined,
  requested: string | undefined,
): ExecutionSelectionTuple["reasoning"] {
  const value =
    requested && variants?.includes(requested)
      ? requested
      : variants?.includes("low")
        ? "low"
        : variants?.[0]
  return value ? { kind: "set", value } : { kind: "omit" }
}
