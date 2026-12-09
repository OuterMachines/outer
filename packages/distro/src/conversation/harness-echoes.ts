import { OUTER_MCP_GENERATED_CALL_PREFIX } from "@outer/processor/executor"
import { canonicalJson } from "@outer/utils/canonical-json"
import type { ConversationItem } from "#outer/conversation/conversation-reader"

type ToolCallItem = Extract<ConversationItem, { readonly kind: "tool_call" }>

const OUTER_DATABASE_TOOL = "outer_database_tool"
const HARNESS_NATIVE_TOOL = "harness_native_tool"

function committedUnderMintedId(item: ToolCallItem) {
  return (
    item.value.toolCallId.startsWith(OUTER_MCP_GENERATED_CALL_PREFIX) &&
    item.value.consequenceGate.source === OUTER_DATABASE_TOOL
  )
}

function harnessRecord(item: ToolCallItem) {
  return (
    item.value.consequenceGate.source === HARNESS_NATIVE_TOOL &&
    item.value.status === "completed"
  )
}

function namesTheSameTool(harnessName: string, outerName: string) {
  return harnessName === outerName || harnessName.endsWith(`_${outerName}`)
}

export type HarnessEchoes = ReadonlyMap<
  string,
  ReadonlyArray<{ readonly name: string; readonly inputs: string }>
>

export const NO_HARNESS_ECHOES: HarnessEchoes = new Map()

export function harnessEchoesAfter(
  items: ReadonlyArray<ConversationItem>,
  echoes: HarnessEchoes,
) {
  const unpaired = new Map<
    string,
    ReadonlyArray<{ readonly name: string; readonly inputs: string }>
  >(echoes)
  const kept: Array<ConversationItem> = []
  for (const item of items) {
    if (item.kind !== "tool_call") {
      kept.push(item)
      continue
    }
    const attempt = item.value.attemptId
    const inputs = canonicalJson(item.inputs ?? {})
    if (committedUnderMintedId(item)) {
      unpaired.set(attempt, [
        ...(unpaired.get(attempt) ?? []),
        { name: item.value.name, inputs },
      ])
      kept.push(item)
      continue
    }
    const waiting = unpaired.get(attempt) ?? []
    const echoed = harnessRecord(item)
      ? waiting.findIndex(
          (committed) =>
            committed.inputs === inputs &&
            namesTheSameTool(item.value.name, committed.name),
        )
      : -1
    if (echoed < 0) {
      kept.push(item)
      continue
    }
    unpaired.set(
      attempt,
      waiting.filter((_, at) => at !== echoed),
    )
  }
  const after: HarnessEchoes = unpaired
  return { kept, echoes: after }
}

export function withoutHarnessEchoes(
  items: ReadonlyArray<ConversationItem>,
): ReadonlyArray<ConversationItem> {
  return harnessEchoesAfter(items, NO_HARNESS_ECHOES).kept
}
