import {
  AttachmentID,
  type CompletedBlock,
  CompletedBlockBuffer,
  completedBlockDrafts,
  type ItemRole,
  type ItemType,
  makeIsoTimestamp,
  makeItemID,
  makePartID,
  makeTranscriptEventID,
  makeTurnID,
  type PartFormat,
  type PartRole,
  type PartType,
  type TranscriptEventDraft,
  type TranscriptPartFieldName,
} from "@outer/transcript"
import { Context, Effect, Layer, Option, Predicate, Schema } from "effect"
import { ProcessorUnknownRecordSchema } from "./types.js"
import type {
  ProcessorPlainValue,
  ProcessorActiveAssistantItem,
  ProcessorStreamAssistantMessage,
  ProcessorStreamSessionPart,
  ProcessorStreamTextPart,
  ProcessorStreamUserItem,
  ProcessorTranscriptItemState,
  ProcessorTranscriptPartState,
  ProcessorTurnStreamState,
  ProcessorUserMessagePart,
  ProcessorUnknownRecord,
} from "./types.js"

const decodeProcessorRecordOption = Schema.decodeUnknownOption(
  ProcessorUnknownRecordSchema,
)

const TranscriptComposerImageAttachmentSchema = Schema.Struct({
  attachmentID: AttachmentID,
  mime: Schema.String,
  url: Schema.String,
  filename: Schema.optional(Schema.String),
})
export type TranscriptComposerImageAttachment = Schema.Schema.Type<
  typeof TranscriptComposerImageAttachmentSchema
>

interface ProcessorTranscriptComposerInput {
  readonly state: ProcessorTurnStreamState
  readonly emit: (event: TranscriptEventDraft) => void
  readonly nextPartID: (prefix: string) => string
  readonly createAssistantInfo: (input: {
    assistant: ProcessorActiveAssistantItem
    message?: ProcessorPlainValue
    completed: boolean
    completedTimestamp?: ProcessorPlainValue
  }) => ProcessorStreamAssistantMessage
}

interface ProcessorTranscriptComposerApi {
  readonly ensureItem: (
    info: ProcessorStreamAssistantMessage | ProcessorStreamUserItem,
  ) => ProcessorTranscriptItemState
  readonly completeItem: (itemID: string, completedAt?: number) => void
  readonly updateItemMetadata: (
    info: ProcessorStreamAssistantMessage | ProcessorStreamUserItem,
  ) => void
  readonly ensurePartForItem: (
    item: ProcessorTranscriptItemState,
    part: ProcessorStreamSessionPart,
  ) => ProcessorTranscriptPartState
  readonly ensurePart: (
    assistant: ProcessorActiveAssistantItem,
    part: ProcessorStreamSessionPart,
  ) => ProcessorTranscriptPartState
  readonly appendTextForItem: (input: {
    item: ProcessorTranscriptItemState
    part: ProcessorStreamSessionPart
    text: string
    nextValue?: boolean
  }) => void
  readonly appendText: (input: {
    assistant: ProcessorActiveAssistantItem
    part: ProcessorStreamSessionPart
    text: string
    nextValue?: boolean
  }) => void
  readonly snapshotPartForItem: (
    item: ProcessorTranscriptItemState,
    part: ProcessorStreamSessionPart,
  ) => void
  readonly snapshotPart: (
    assistant: ProcessorActiveAssistantItem,
    part: ProcessorStreamSessionPart,
  ) => void
  readonly completePartForItem: (
    item: ProcessorTranscriptItemState,
    part: ProcessorStreamSessionPart,
  ) => void
  readonly completePart: (
    assistant: ProcessorActiveAssistantItem,
    part: ProcessorStreamSessionPart,
  ) => void
  readonly emitUserPromptParts: (input: {
    item: ProcessorTranscriptItemState
    user: ProcessorStreamUserItem
    promptParts?: readonly ProcessorUserMessagePart[] | undefined
  }) => void
  readonly attachImageAttachmentsToPart: (input: {
    assistant: ProcessorActiveAssistantItem
    part: ProcessorStreamSessionPart
    attachments: readonly TranscriptComposerImageAttachment[]
    timestamp: number
  }) => void
  readonly completeTurn: (
    status: "completed" | "failed",
    completedAt?: number,
  ) => void
  readonly partState: (
    partID: string,
  ) => ProcessorTranscriptPartState | undefined
  readonly isVisiblePart: (part: ProcessorStreamSessionPart) => boolean
}

interface ProcessorTranscriptComposerServiceApi {
  readonly make: (
    input: ProcessorTranscriptComposerInput,
  ) => Effect.Effect<ProcessorTranscriptComposerApi>
}

class ProcessorTranscriptComposerService extends Context.Service<
  ProcessorTranscriptComposerService,
  ProcessorTranscriptComposerServiceApi
>()("@outer/processor/ProcessorTranscriptComposerService") {
  static readonly layer = Layer.effect(
    this,
    Effect.sync(() =>
      ProcessorTranscriptComposerService.of({
        make: (input) =>
          Effect.sync(() => createProcessorTranscriptComposer(input)),
      }),
    ),
  )
}

const ProcessorTranscriptComposerLive = ProcessorTranscriptComposerService.layer

export const makeProcessorTranscriptComposer = (
  input: ProcessorTranscriptComposerInput,
): Effect.Effect<ProcessorTranscriptComposerApi> =>
  Effect.gen(function* () {
    const service = yield* ProcessorTranscriptComposerService
    return yield* service.make(input)
  }).pipe(Effect.provide(ProcessorTranscriptComposerLive))

function asObject(
  value: ProcessorPlainValue,
): ProcessorUnknownRecord | undefined {
  const decoded = decodeProcessorRecordOption(value)
  return Option.isSome(decoded) ? decoded.value : undefined
}

function toNumber(value: ProcessorPlainValue): number | undefined {
  if (Predicate.isNumber(value) && Number.isFinite(value)) {
    return value
  }
  if (Predicate.isString(value)) {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

function transcriptIso(value: number): ReturnType<typeof makeIsoTimestamp> {
  return makeIsoTimestamp(new Date(value).toISOString())
}

function transcriptEventID(input: ProcessorTurnStreamState, suffix: string) {
  return makeTranscriptEventID(`transcript:${input.turnID}:${suffix}`)
}

function partEventPrefix(input: {
  state: ProcessorTurnStreamState
  item: ProcessorTranscriptItemState
  part: ProcessorStreamSessionPart
}) {
  return `transcript:${input.state.turnID}:item.${String(input.item.itemID)}.part.${input.part.id}`
}

function partTranscriptEventID(input: {
  state: ProcessorTurnStreamState
  item: ProcessorTranscriptItemState
  part: ProcessorStreamSessionPart
  suffix: string
}) {
  return makeTranscriptEventID(`${partEventPrefix(input)}.${input.suffix}`)
}

function transcriptTurnID(input: ProcessorTurnStreamState) {
  return makeTurnID(input.turnID)
}

function transcriptItemID(value: string) {
  return makeItemID(value)
}

function transcriptPartID(value: string) {
  return makePartID(value)
}

function transcriptItemRole(
  info: ProcessorStreamAssistantMessage | ProcessorStreamUserItem,
): ItemRole {
  if (info.role === "user") return "user"
  return "assistant"
}

function transcriptItemType(role: ItemRole): ItemType {
  if (role === "user") return "user_message"
  if (role === "system") return "system"
  if (role === "tool") return "tool_invocation"
  return "assistant_message"
}

function transcriptPartType(part: ProcessorStreamSessionPart): PartType {
  if (part.type === "reasoning") return "reasoning_summary"
  if (part.type === "tool") return "tool_call"
  if (part.type === "file") return "media"
  if (part.type === "processor" || part.type === "mention") return "text"
  return "text"
}

function transcriptPartRole(part: ProcessorStreamSessionPart): PartRole {
  if (part.type === "reasoning") return "reasoning"
  if (part.type === "tool") return "tool"
  if (part.type === "file") return "artifact"
  if (part.type === "text") return part.role ?? "answer"
  return "answer"
}

function transcriptPartAudience(part: ProcessorStreamSessionPart) {
  return part.type === "reasoning" ? "debug" : "user"
}

function transcriptPartFormat(part: ProcessorStreamSessionPart): PartFormat {
  if (part.type === "tool" || part.type === "file") {
    return "json"
  }
  return "markdown"
}

function transcriptPartStartTime(part: ProcessorStreamSessionPart): number {
  return part.type === "reasoning" ? part.time.start : Date.now()
}

function transcriptPartCompletedTime(part: ProcessorStreamSessionPart): number {
  return part.type === "reasoning" ? (part.time.end ?? Date.now()) : Date.now()
}

function isBlockTextPart(part: ProcessorStreamSessionPart): boolean {
  return part.type === "text" || part.type === "reasoning"
}

function textPartValue(part: ProcessorStreamSessionPart): string | undefined {
  if (part.type === "text" || part.type === "reasoning") return part.text
  return undefined
}

function transcriptPartRecord(
  part: ProcessorStreamSessionPart,
): ProcessorUnknownRecord {
  return { ...asObject(part) }
}

function toolInputValue(part: ProcessorStreamSessionPart): string | undefined {
  if (part.type !== "tool") return undefined
  if (part.state.status === "pending") return part.state.raw
  return JSON.stringify(part.state.input)
}

function outputPartValue(part: ProcessorStreamSessionPart): string | undefined {
  if (part.type !== "tool") return undefined
  if (part.state.status === "completed") return part.state.output
  if (part.state.status === "error") return part.state.error
  return undefined
}

function partFieldsRecord(
  fields: ReadonlyMap<TranscriptPartFieldName, string>,
): Partial<Record<TranscriptPartFieldName, string>> {
  return Object.fromEntries(fields)
}

function createProcessorTranscriptComposer(
  input: ProcessorTranscriptComposerInput,
): ProcessorTranscriptComposerApi {
  const emitTranscriptDraft = (event: TranscriptEventDraft): void => {
    input.emit(event)
  }

  const emitTranscriptTurnStarted = (createdAt = Date.now()): void => {
    if (input.state.transcriptTurnStarted) return
    input.state.transcriptTurnStarted = true
    emitTranscriptDraft({
      type: "turn.started",
      eventID: transcriptEventID(input.state, "turn.started"),
      turnID: transcriptTurnID(input.state),
      createdAt: transcriptIso(createdAt),
    })
  }

  const ensureItem = (
    info: ProcessorStreamAssistantMessage | ProcessorStreamUserItem,
  ) => {
    emitTranscriptTurnStarted(toNumber(info.time.created) ?? Date.now())
    const existing = input.state.transcriptItemsByItemID.get(info.id)
    if (existing) return existing

    const role = transcriptItemRole(info)
    const item = {
      itemID: transcriptItemID(info.id),
      itemType: transcriptItemType(role),
      itemIndex: input.state.transcriptNextItemIndex,
      role,
      nextPartOrder: 0,
    }
    input.state.transcriptNextItemIndex += 1
    input.state.transcriptItemsByItemID.set(info.id, item)
    emitTranscriptDraft({
      type: "item.started",
      eventID: transcriptEventID(input.state, `item.${info.id}.started`),
      turnID: transcriptTurnID(input.state),
      itemID: item.itemID,
      itemType: item.itemType,
      itemIndex: item.itemIndex,
      role: item.role,
      metadata: asObject(info) ?? {},
      createdAt: transcriptIso(toNumber(info.time.created) ?? Date.now()),
    })
    return item
  }

  const completeItem = (itemID: string, completedAt = Date.now()): void => {
    const item = input.state.transcriptItemsByItemID.get(itemID)
    if (!item) return
    emitTranscriptDraft({
      type: "item.completed",
      eventID: transcriptEventID(input.state, `item.${itemID}.completed`),
      turnID: transcriptTurnID(input.state),
      itemID: item.itemID,
      completedAt: transcriptIso(completedAt),
    })
  }

  const updateItemMetadata = (
    info: ProcessorStreamAssistantMessage | ProcessorStreamUserItem,
  ): void => {
    const item = ensureItem(info)
    const time = asObject(info.time) ?? {}
    emitTranscriptDraft({
      type: "item.metadata.updated",
      eventID: transcriptEventID(input.state, `item.${info.id}.metadata`),
      turnID: transcriptTurnID(input.state),
      itemID: item.itemID,
      metadata: asObject(info) ?? {},
      updatedAt: transcriptIso(
        toNumber(time.updated) ??
          toNumber(time.completed) ??
          toNumber(time.created) ??
          Date.now(),
      ),
    })
  }

  const requirePartContentIndex = (
    part: ProcessorStreamSessionPart,
  ): number => {
    if (
      Predicate.isNumber(part.contentIndex) &&
      Number.isInteger(part.contentIndex) &&
      part.contentIndex >= 0
    ) {
      return part.contentIndex
    }
    throw new Error(`Transcript part ${part.id} is missing contentIndex`)
  }

  const refreshPartFields = (
    state: ProcessorTranscriptPartState,
    part: ProcessorStreamSessionPart,
  ): void => {
    if (isBlockTextPart(part)) return
    const inputText = toolInputValue(part)
    if (inputText !== undefined) state.fields.set("input", inputText)
    const outputText = outputPartValue(part)
    if (outputText !== undefined) state.fields.set("output", outputText)
    if (part.type !== "file") {
      state.fields.set(
        "metadata",
        `${JSON.stringify(transcriptPartRecord(part))}\n`,
      )
    }
  }

  const emitPartStarted = (
    item: ProcessorTranscriptItemState,
    part: ProcessorStreamSessionPart,
    state: ProcessorTranscriptPartState,
  ): void => {
    if (state.started) return
    state.started = true
    refreshPartFields(state, part)
    const partOrder = item.nextPartOrder
    item.nextPartOrder += 1
    const fields = partFieldsRecord(state.fields)
    emitTranscriptDraft({
      type: "part.started",
      eventID: partTranscriptEventID({
        state: input.state,
        item,
        part,
        suffix: "started",
      }),
      turnID: transcriptTurnID(input.state),
      itemID: item.itemID,
      partID: state.partID,
      partType: state.partType,
      role: state.role,
      audience: transcriptPartAudience(part),
      format: transcriptPartFormat(part),
      partOrder,
      contentIndex: state.contentIndex,
      ...(Object.keys(fields).length > 0 ? { fields } : {}),
      createdAt: transcriptIso(transcriptPartStartTime(part)),
    })
  }

  const ensurePartForItem = (
    item: ProcessorTranscriptItemState,
    part: ProcessorStreamSessionPart,
  ): ProcessorTranscriptPartState => {
    const existing = input.state.transcriptPartsByPartID.get(part.id)
    const state: ProcessorTranscriptPartState = existing ?? {
      partID: transcriptPartID(part.id),
      partType: transcriptPartType(part),
      role: transcriptPartRole(part),
      contentIndex: requirePartContentIndex(part),
      started: false,
      completed: false,
      fields: new Map(),
      blocks: new CompletedBlockBuffer(),
      blockCount: 0,
    }
    if (!existing) {
      input.state.transcriptPartsByPartID.set(part.id, state)
    }
    // A tool part's start frame carries its input; a text part starts empty
    // and fills by completed blocks.
    emitPartStarted(item, part, state)
    return state
  }

  const assistantInfo = (assistant: ProcessorActiveAssistantItem) =>
    input.createAssistantInfo({
      assistant,
      message: assistant.latestMessagePayload,
      completed: false,
    })

  const ensurePart = (
    assistant: ProcessorActiveAssistantItem,
    part: ProcessorStreamSessionPart,
  ): ProcessorTranscriptPartState =>
    ensurePartForItem(ensureItem(assistantInfo(assistant)), part)

  const emitBlocks = (
    item: ProcessorTranscriptItemState,
    part: ProcessorStreamSessionPart,
    state: ProcessorTranscriptPartState,
    blocks: ReadonlyArray<CompletedBlock>,
    at: number,
  ): void => {
    if (blocks.length === 0) return
    const drafts = completedBlockDrafts({
      turnID: transcriptTurnID(input.state),
      itemID: item.itemID,
      partID: state.partID,
      partType: state.partType,
      contentIndex: state.contentIndex,
      eventPrefix: partEventPrefix({ state: input.state, item, part }),
      firstBlockIndex: state.blockCount,
      blocks,
      at: transcriptIso(at),
    })
    state.blockCount += blocks.length
    for (const draft of drafts) {
      emitTranscriptDraft(draft)
    }
  }

  const appendTextForItem = (inputText: {
    item: ProcessorTranscriptItemState
    part: ProcessorStreamSessionPart
    text: string
    nextValue?: boolean
  }): void => {
    const state = ensurePartForItem(inputText.item, inputText.part)
    if (state.completed || !isBlockTextPart(inputText.part)) return
    const blocks = inputText.nextValue
      ? state.blocks.replace(inputText.text)
      : state.blocks.append(inputText.text)
    emitBlocks(inputText.item, inputText.part, state, blocks, Date.now())
  }

  const appendText = (inputText: {
    assistant: ProcessorActiveAssistantItem
    part: ProcessorStreamSessionPart
    text: string
    nextValue?: boolean
  }): void => {
    appendTextForItem({
      item: ensureItem(assistantInfo(inputText.assistant)),
      part: inputText.part,
      text: inputText.text,
      ...(inputText.nextValue !== undefined
        ? { nextValue: inputText.nextValue }
        : undefined),
    })
  }

  const snapshotPartForItem = (
    item: ProcessorTranscriptItemState,
    part: ProcessorStreamSessionPart,
  ): void => {
    const state = ensurePartForItem(item, part)
    if (state.completed) return
    const text = textPartValue(part)
    if (text !== undefined) {
      appendTextForItem({ item, part, text, nextValue: true })
      return
    }
    refreshPartFields(state, part)
  }

  const snapshotPart = (
    assistant: ProcessorActiveAssistantItem,
    part: ProcessorStreamSessionPart,
  ): void => {
    snapshotPartForItem(ensureItem(assistantInfo(assistant)), part)
  }

  const completePartForItem = (
    item: ProcessorTranscriptItemState,
    part: ProcessorStreamSessionPart,
  ): void => {
    const state = ensurePartForItem(item, part)
    if (state.completed) return
    const completedAt = transcriptPartCompletedTime(part)
    emitPartStarted(item, part, state)
    if (isBlockTextPart(part)) {
      const text = textPartValue(part)
      const blocks = [
        ...(text === undefined ? [] : state.blocks.replace(text)),
        ...state.blocks.close(),
      ]
      emitBlocks(item, part, state, blocks, completedAt)
      state.fields.set("text", state.blocks.text)
    } else {
      refreshPartFields(state, part)
    }
    state.completed = true
    const fields = partFieldsRecord(state.fields)
    emitTranscriptDraft({
      type: "part.completed",
      eventID: partTranscriptEventID({
        state: input.state,
        item,
        part,
        suffix: "completed",
      }),
      turnID: transcriptTurnID(input.state),
      itemID: item.itemID,
      partID: state.partID,
      fields,
      final: {
        ...transcriptPartRecord(part),
        fields,
      },
      completedAt: transcriptIso(completedAt),
    })
  }

  const completePart = (
    assistant: ProcessorActiveAssistantItem,
    part: ProcessorStreamSessionPart,
  ): void => {
    completePartForItem(ensureItem(assistantInfo(assistant)), part)
  }

  const emitUserPromptParts = (payload: {
    item: ProcessorTranscriptItemState
    user: ProcessorStreamUserItem
    promptParts?: readonly ProcessorUserMessagePart[] | undefined
  }): void => {
    let contentIndex = 0
    for (const promptPart of payload.promptParts ?? []) {
      if (promptPart.type === "text") {
        if (!promptPart.text) continue
        const part: ProcessorStreamTextPart = {
          id: input.nextPartID("text"),
          itemID: payload.user.id,
          type: "text",
          contentIndex,
          text: promptPart.text,
        }
        contentIndex += 1
        completePartForItem(payload.item, part)
        continue
      }

      if (promptPart.type === "input_text") {
        if (!promptPart.text) continue
        const part: ProcessorStreamTextPart = {
          id: input.nextPartID("text"),
          itemID: payload.user.id,
          type: "text",
          contentIndex,
          text: promptPart.text,
        }
        contentIndex += 1
        completePartForItem(payload.item, part)
        continue
      }

      if (promptPart.type === "file") {
        if (!promptPart.mime || !promptPart.url) continue
        const part: ProcessorStreamSessionPart = {
          id: input.nextPartID("file"),
          itemID: payload.user.id,
          type: "file",
          contentIndex,
          mime: promptPart.mime,
          url: promptPart.url,
          ...(promptPart.filename
            ? { filename: promptPart.filename }
            : undefined),
        }
        contentIndex += 1
        completePartForItem(payload.item, part)
        continue
      }

      if (promptPart.type === "attachment") {
        if (!promptPart.mime) continue
        if (!promptPart.url) {
          const label = promptPart.filename || `${promptPart.kind} attachment`
          const part: ProcessorStreamTextPart = {
            id: input.nextPartID("text"),
            itemID: payload.user.id,
            type: "text",
            contentIndex,
            text: `[Attached ${promptPart.kind}: ${label} (${promptPart.mime})]`,
          }
          contentIndex += 1
          completePartForItem(payload.item, part)
          continue
        }
        const part: ProcessorStreamSessionPart = {
          id: input.nextPartID("file"),
          itemID: payload.user.id,
          type: "file",
          contentIndex,
          mime: promptPart.mime,
          url: promptPart.url,
          ...(promptPart.filename
            ? { filename: promptPart.filename }
            : undefined),
        }
        contentIndex += 1
        completePartForItem(payload.item, part)
        continue
      }

      if (promptPart.type === "input_image") {
        if (!promptPart.mime || !promptPart.imageUrl) continue
        const part: ProcessorStreamSessionPart = {
          id: input.nextPartID("file"),
          itemID: payload.user.id,
          type: "file",
          contentIndex,
          mime: promptPart.mime,
          url: promptPart.imageUrl,
        }
        contentIndex += 1
        completePartForItem(payload.item, part)
        continue
      }

      if (promptPart.type === "processor") {
        const part: ProcessorStreamSessionPart = {
          id: input.nextPartID("processor"),
          itemID: payload.user.id,
          type: "processor",
          contentIndex,
          name: promptPart.name,
          ...(promptPart.path ? { path: promptPart.path } : undefined),
          ...(promptPart.resolverId
            ? { resolverId: promptPart.resolverId }
            : undefined),
          ...(promptPart.source ? { source: promptPart.source } : undefined),
        }
        contentIndex += 1
        completePartForItem(payload.item, part)
        continue
      }

      if (promptPart.type === "mention") {
        const part: ProcessorStreamSessionPart = {
          id: input.nextPartID("mention"),
          itemID: payload.user.id,
          type: "mention",
          contentIndex,
          name: promptPart.name,
          path: promptPart.path,
          ...(promptPart.resolverId
            ? { resolverId: promptPart.resolverId }
            : undefined),
          ...(promptPart.source ? { source: promptPart.source } : undefined),
        }
        contentIndex += 1
        completePartForItem(payload.item, part)
      }
    }
  }

  const attachImageAttachmentsToPart = (payload: {
    assistant: ProcessorActiveAssistantItem
    part: ProcessorStreamSessionPart
    attachments: readonly TranscriptComposerImageAttachment[]
    timestamp: number
  }): void => {
    const item = ensureItem(assistantInfo(payload.assistant))
    const partState = ensurePartForItem(item, payload.part)
    emitPartStarted(item, payload.part, partState)
    for (const attachment of payload.attachments) {
      emitTranscriptDraft({
        type: "attachment.created",
        eventID: transcriptEventID(
          input.state,
          `attachment.${attachment.attachmentID}.created`,
        ),
        turnID: transcriptTurnID(input.state),
        itemID: item.itemID,
        partID: partState.partID,
        attachment: {
          attachmentID: attachment.attachmentID,
          kind: "image",
          mime: attachment.mime,
          url: attachment.url,
          ...(attachment.filename
            ? { filename: attachment.filename }
            : undefined),
          visibility: ["model", "transcript"],
        },
        createdAt: transcriptIso(payload.timestamp),
      })
      emitTranscriptDraft({
        type: "part.attachment.attached",
        eventID: partTranscriptEventID({
          state: input.state,
          item,
          part: payload.part,
          suffix: `attachment.${attachment.attachmentID}.attached`,
        }),
        turnID: transcriptTurnID(input.state),
        itemID: item.itemID,
        partID: partState.partID,
        attachment: {
          attachmentID: attachment.attachmentID,
          visibility: ["model", "transcript"],
        },
        attachedAt: transcriptIso(payload.timestamp),
      })
    }
  }

  const completeTurn = (
    status: "completed" | "failed",
    completedAt = Date.now(),
  ): void => {
    if (input.state.transcriptTurnCompleted) return
    input.state.transcriptTurnCompleted = true
    emitTranscriptDraft({
      type: "turn.completed",
      eventID: transcriptEventID(input.state, "turn.completed"),
      turnID: transcriptTurnID(input.state),
      status,
      completedAt: transcriptIso(completedAt),
    })
  }

  const isVisiblePart = (part: ProcessorStreamSessionPart): boolean => {
    const role = transcriptPartRole(part)
    return role === "answer" || role === "artifact"
  }

  return {
    ensureItem,
    completeItem,
    updateItemMetadata,
    ensurePartForItem,
    ensurePart,
    appendTextForItem,
    appendText,
    snapshotPartForItem,
    snapshotPart,
    completePartForItem,
    completePart,
    emitUserPromptParts,
    attachImageAttachmentsToPart,
    completeTurn,
    partState: (partID) => input.state.transcriptPartsByPartID.get(partID),
    isVisiblePart,
  }
}
