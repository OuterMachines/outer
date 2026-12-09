import { validatePromptSelection } from "#prompt-selection.js"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import type { AuthoredSubmission } from "@outer/gate/contracts"
import type {
  SdkBoundaryRecord,
  SdkBoundaryValue,
  SdkMutableBoundaryRecord,
} from "./boundary-values.js"
import type {
  OuterRuntimeSocketClient,
  RuntimeTurnAccepted,
} from "./runtime-client.js"
import type { GatewayRuntimeEvent } from "./runtime-socket.js"
import { Predicate } from "effect"

export interface AcceptedTaskHandle {
  readonly accepted: RuntimeTurnAccepted
  readonly taskId: string
}

type PromptOptions = {
  signal?: AbortSignal
}

type PromptPartSourceText = {
  value: string
  start: number | "NaN" | "Infinity" | "-Infinity"
  end: number | "NaN" | "Infinity" | "-Infinity"
}

type PromptPartSourceRange = {
  start: {
    line: number | "NaN" | "Infinity" | "-Infinity"
    character: number | "NaN" | "Infinity" | "-Infinity"
  }
  end: {
    line: number | "NaN" | "Infinity" | "-Infinity"
    character: number | "NaN" | "Infinity" | "-Infinity"
  }
}

type FilePartSource =
  | {
      type: "file"
      path: string
      text?: PromptPartSourceText | null
    }
  | {
      type: "resource"
      clientName: string
      uri: string
      text: PromptPartSourceText
    }
  | {
      type: "symbol"
      path: string
      text: PromptPartSourceText
      range: PromptPartSourceRange
      name: string
      kind: number | "NaN" | "Infinity" | "-Infinity"
    }

export type AssistantPromptPartInput =
  | {
      id?: string | null
      type: "text"
      text: string
      synthetic?: boolean | null
      ignored?: boolean | null
      time?: {
        start: number | "NaN" | "Infinity" | "-Infinity"
        end?: number | "NaN" | "Infinity" | "-Infinity" | null
      } | null
      metadata?: SdkBoundaryRecord | null
    }
  | {
      id?: string | null
      type: "file"
      mime: string
      filename?: string | null
      url: string
      source?: FilePartSource | null
    }
  | {
      id?: string | null
      type: "input_image"
      imageUrl: string
      mime: string
      detail?: "auto" | "low" | "high" | null
    }
  | {
      id?: string | null
      type: "mention"
      name: string
      path: string
      resolverId?: string | null
      source?: {
        value: string
        start: number | "NaN" | "Infinity" | "-Infinity"
        end: number | "NaN" | "Infinity" | "-Infinity"
      } | null
    }

export type AssistantCommandPartInput = AssistantPromptPartInput

export type AssistantPromptInput = {
  itemID?: string
  executionSelection?: ExecutionSelectionTuple
  noReply?: boolean
  tools?: Record<string, boolean>
  format?: { type: "text" }
  system?: string
  crawl?: boolean
  parts: AssistantPromptPartInput[]
  transcriptParts?: AssistantPromptPartInput[]
  externalEventId?: string
  idempotencyKey?: string
}

export interface AssistantTurnInput {
  target: {
    threadId: string
  }
  message: {
    role: "user"
    content?: string
  }
  prompt?: Omit<AssistantPromptInput, "parts">
  parts?: AssistantPromptPartInput[]
  metadata?: SdkBoundaryRecord
}

export function createIdempotencyKey(prefix: string): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return `${prefix}:${crypto.randomUUID()}`
  }

  return `${prefix}:${Date.now().toString(36)}:${Math.random()
    .toString(36)
    .slice(2, 10)}`
}

function promptPartText(part: SdkBoundaryValue): string | undefined {
  if (!part || typeof part !== "object") return undefined
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  const text = (part as { text?: SdkBoundaryValue }).text
  return typeof text === "string" && text.trim() ? text : undefined
}

function promptPartKind(part: SdkBoundaryValue): string {
  if (!Predicate.isObject(part)) return "part"
  const kind = part.kind ?? part.type
  return typeof kind === "string" && kind.trim() ? kind : "part"
}

function promptPartDescriptor(part: SdkBoundaryValue) {
  const record = Predicate.isObject(part) ? part : {}
  const text = promptPartText(part)
  return {
    kind: promptPartKind(part),
    ...(text ? { textLength: text.length } : undefined),
    ...(typeof record.mediaType === "string"
      ? { mediaType: record.mediaType }
      : undefined),
    ...(typeof record.name === "string" ? { name: record.name } : undefined),
  }
}

function promptControlsMetadata(
  input: AssistantPromptInput,
): SdkBoundaryRecord {
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  const record = input as SdkBoundaryRecord
  const metadata: SdkMutableBoundaryRecord = {}
  for (const field of [
    "externalEventId",
    "idempotencyKey",
    "itemID",
    "noReply",
    "tools",
    "format",
    "system",
    "crawl",
  ]) {
    if (Object.hasOwn(record, field)) metadata[field] = record[field]
  }
  return metadata
}

function promptInputTaskMetadata(input: AssistantPromptInput) {
  return {
    partCount: input.parts.length,
    transcriptPartCount: input.transcriptParts?.length ?? 0,
    ...promptControlsMetadata(input),
  }
}

function taskIntentFromPrompt(input: {
  readonly threadId: string
  readonly taskPromptInput: AssistantPromptInput
  readonly metadata?: SdkBoundaryRecord
}): AuthoredSubmission {
  const promptParts = [...input.taskPromptInput.parts]
  const parts = promptParts.map((part, index) => {
    const text = promptPartText(part)
    return {
      kind: promptPartKind(part),
      ...(text ? { text } : undefined),
      metadata: {
        index,
        inputPart: promptPartDescriptor(part),
        source: "sdk.assistant.turns.submit",
      },
    }
  })
  const summary =
    promptParts.map(promptPartText).find((text) => text?.trim()) ??
    "Prompt submitted from assistant turn."
  return {
    kind: "prompt",
    summary,
    parts:
      parts.length > 0
        ? parts
        : [
            {
              kind: "text",
              text: summary,
            },
          ],
    metadata: {
      ...input.metadata,
      prompt: promptInputTaskMetadata(input.taskPromptInput),
      source: "sdk.assistant.turns.submit",
    },
  }
}

export class OuterAssistantClient {
  readonly #runtime: OuterRuntimeSocketClient

  constructor(input: { runtime: OuterRuntimeSocketClient }) {
    this.#runtime = input.runtime
  }

  readonly turns = {
    submit: async (
      input: AssistantTurnInput,
      options?: PromptOptions,
    ): Promise<AcceptedTaskHandle> => {
      const parts =
        input.parts && input.parts.length > 0
          ? input.parts
          : (() => {
              const text = input.message.content?.trim() || ""
              if (!text) return []
              // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
              return [{ type: "text", text }] as AssistantPromptPartInput[]
            })()

      if (parts.length === 0) {
        throw new Error(
          "Turn submission requires prompt parts or message content.",
        )
      }

      const taskPromptInput = {
        ...input.prompt,
        idempotencyKey:
          input.prompt?.idempotencyKey ?? createIdempotencyKey("prompt"),
        parts,
      } satisfies AssistantPromptInput
      validatePromptSelection(taskPromptInput)
      const accepted = await this.#runtime.turns.submit(
        {
          idempotencyKey: taskPromptInput.idempotencyKey,
          to: { kind: "task", taskId: input.target.threadId },
          submission: taskIntentFromPrompt({
            threadId: input.target.threadId,
            taskPromptInput,
            ...(input.metadata ? { metadata: input.metadata } : undefined),
          }),
          requestedAt: new Date().toISOString(),
          ...(taskPromptInput.executionSelection === undefined
            ? {}
            : { executionSelection: taskPromptInput.executionSelection }),
        },
        options,
      )

      return {
        accepted,
        taskId: accepted.outcome.taskId,
      }
    },
  }

  readonly events = {
    subscribe: (listener: (event: GatewayRuntimeEvent) => void) =>
      this.#runtime.subscribe(listener),
  }

  readonly connection = {
    isConnected: () => this.#runtime.isConnected(),
    lastEventAt: () => this.#runtime.lastEventAt(),
  }

  async dispose(): Promise<void> {
    await this.#runtime.dispose()
  }
}
