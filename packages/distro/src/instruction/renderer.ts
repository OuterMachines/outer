import {
  ATTEMPT_PROMPT_SCHEMA_VERSION,
  type InstructionDeliveryArtifact,
  InstructionDeliveryArtifactSchema,
  type RenderProvenanceMap,
  type RenderProvenanceSource,
} from "@outer/gate/contracts/instruction-artifacts"
import type { PromptContribution } from "@outer/gate/contracts/worker-instruction"
import { TASK_INSTRUCTIONS_GRAPH_REF_PREFIX } from "@outer/invocation-runtime-protocol"
import { Schema } from "effect"
import type { CompiledInstructions } from "#outer/instruction/compiler"
import type { RenderedVolatileInstructionTail } from "#outer/instruction/tail"

type TaskInstructionsSegment = {
  readonly taskId: string
  readonly text: string
  readonly revision: string
}

type RenderSegment = {
  readonly text: string
  readonly source: RenderProvenanceSource
}

function templateSource(templateId: string): RenderProvenanceSource {
  return { kind: "renderer_template", templateId, version: "1" }
}

function contributionSource(
  section: PromptContribution,
): RenderProvenanceSource {
  return {
    kind: "contribution",
    contributionId: section.contributionId,
    version: section.version,
  }
}

function trimmedSystemPromptMarker(
  trimmed: NonNullable<CompiledInstructions["trimmed"]>,
) {
  return `System prompt trimmed: ${trimmed.shown} of ${trimmed.total} sections shown`
}

function sectionSegments(
  compiled: CompiledInstructions,
): ReadonlyArray<RenderSegment> {
  const output: RenderSegment[] = []
  const separate = () => {
    if (output.length > 0)
      output.push({
        text: "\n",
        source: templateSource("instruction.section_separator"),
      })
  }
  for (const section of compiled.sections) {
    separate()
    output.push({
      text: `${section.content}\n`,
      source: contributionSource(section),
    })
  }
  if (compiled.trimmed !== null) {
    separate()
    output.push({
      text: `${trimmedSystemPromptMarker(compiled.trimmed)}\n`,
      source: templateSource("instruction.trimmed_section"),
    })
  }
  return output
}

export function systemPromptText(compiled: CompiledInstructions) {
  return sectionSegments(compiled)
    .map((segment) => segment.text)
    .join("")
}

function appendBlock(
  segments: Array<RenderSegment>,
  block: ReadonlyArray<RenderSegment>,
  separatorTemplateId: string,
) {
  if (block.every((segment) => segment.text.length === 0)) return
  if (segments.some((segment) => segment.text.length > 0))
    segments.push({
      text: "\n",
      source: templateSource(separatorTemplateId),
    })
  segments.push(...block)
}

function tailSegments(
  tail: RenderedVolatileInstructionTail,
): ReadonlyArray<RenderSegment> {
  const bytes = new TextEncoder().encode(tail.renderedBytes)
  const decoder = new TextDecoder()
  return tail.provenanceMap.spans.map((span) => ({
    text: decoder.decode(bytes.slice(span.byteStart, span.byteEnd)),
    source: span.source,
  }))
}

export function renderAttemptPrompt(input: {
  readonly sections: CompiledInstructions
  readonly taskInstructions?: TaskInstructionsSegment | undefined
  readonly tail: RenderedVolatileInstructionTail
}): InstructionDeliveryArtifact {
  const segments: RenderSegment[] = [...sectionSegments(input.sections)]
  if (input.taskInstructions !== undefined)
    appendBlock(
      segments,
      [
        {
          text: `${input.taskInstructions.text.trim()}\n`,
          source: {
            kind: "graph_data",
            graphRef: `${TASK_INSTRUCTIONS_GRAPH_REF_PREFIX}${input.taskInstructions.taskId}`,
            revision: input.taskInstructions.revision,
          },
        },
      ],
      "instruction.task_instructions_separator",
    )
  appendBlock(segments, tailSegments(input.tail), "instruction.tail_separator")
  const encoder = new TextEncoder()
  let renderedBytes = ""
  let byteOffset = 0
  const spans: Array<RenderProvenanceMap["spans"][number]> = []
  for (const segment of segments) {
    if (segment.text.length === 0) continue
    const byteLength = encoder.encode(segment.text).byteLength
    spans.push({
      byteStart: byteOffset,
      byteEnd: byteOffset + byteLength,
      source: segment.source,
    })
    renderedBytes += segment.text
    byteOffset += byteLength
  }
  return Schema.decodeUnknownSync(InstructionDeliveryArtifactSchema)({
    schemaVersion: ATTEMPT_PROMPT_SCHEMA_VERSION,
    renderedBytes,
    provenanceMap: { byteLength: byteOffset, spans },
  })
}
