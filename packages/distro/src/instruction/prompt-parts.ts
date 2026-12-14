import type { RunnerPromptPart } from "@outer/invocation-runtime-protocol"
import { BASE_TEXT } from "#outer/instruction/base-text"
import { ATTEMPT_PLACE_ID } from "#outer/instruction/place-section"
import { MCP_SERVERS_SECTION_ID } from "#outer/instruction/tool-sections"

const REBUILDS: ReadonlySet<string> = new Set([
  BASE_TEXT.contributionId,
  ATTEMPT_PLACE_ID,
])

const UNTOLD: ReadonlySet<string> = new Set([
  "instruction.trimmed_section",
  "tail.budget_state",
  "tail.bound_scope",
])

const LISTED: ReadonlyMap<
  string,
  Pick<NonNullable<RunnerPromptPart["list"]>, "added" | "removed">
> = new Map([
  [
    MCP_SERVERS_SECTION_ID,
    {
      added: "MCP servers now attached:",
      removed: "MCP servers no longer attached:",
    },
  ],
])

const LIST_ENTRY_MARK = "- "

function changeOf(id: string): RunnerPromptPart["change"] {
  return REBUILDS.has(id) ? "rebuilds" : UNTOLD.has(id) ? "untold" : "told"
}

function listOf(id: string, text: string): Pick<RunnerPromptPart, "list"> {
  const labels = LISTED.get(id)
  if (labels === undefined) return {}
  const entries = text
    .split("\n")
    .filter((line) => line.startsWith(LIST_ENTRY_MARK))
    .map((line) => line.slice(LIST_ENTRY_MARK.length))
    .map((entry) => ({ id: entry, text: entry }))
  return { list: { ...labels, entries } }
}

export function promptPart(id: string, text: string): RunnerPromptPart[] {
  const trimmed = text.trim()
  return trimmed.length === 0
    ? []
    : [{ id, text: trimmed, change: changeOf(id), ...listOf(id, trimmed) }]
}

export function promptLineParts(
  id: string,
  lines: ReadonlyArray<string>,
): ReadonlyArray<RunnerPromptPart> {
  return [...new Set(lines.map((line) => line.trim()))].flatMap((line) =>
    promptPart(`${id}:${line}`, line),
  )
}
