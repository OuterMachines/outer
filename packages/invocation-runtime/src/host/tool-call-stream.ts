import { Option, Predicate, Schema } from "effect"
import type { SandboxStreamEvent } from "../types/index.js"

export interface ToolCallTranscriptTarget {
  turnID: Extract<SandboxStreamEvent, { type: "part.started" }>["turnID"]
  itemID: Extract<SandboxStreamEvent, { type: "part.started" }>["itemID"]
  itemIndex?: number
  parentItemID?: string
  createdAt?: number
  partID?: Extract<SandboxStreamEvent, { type: "part.started" }>["partID"]
  partOrder?: number
  contentIndex?: number
  runID?: string
}

export interface ToolCallStream {
  emitStreamEvent(event: SandboxStreamEvent): void
  getToolCallTarget(toolCallId: string): ToolCallTranscriptTarget | undefined
  drainStreamEvents(): Promise<void>
}

type ToolCallTarget = ToolCallTranscriptTarget

type ToolCallTargetEvent = Extract<
  SandboxStreamEvent,
  { type: "part.started" } | { type: "part.completed" }
>
type TranscriptItemInfo = {
  itemIndex?: number
  parentItemID?: string
  createdAt?: number
}
type TranscriptPartInfo = {
  partOrder?: number
  contentIndex?: number
}

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type JsonRecord = Schema.Schema.Type<typeof JsonRecordSchema>

function readString(value: unknown): string | undefined {
  return Predicate.isString(value) && value.trim() ? value.trim() : undefined
}

function readNumber(value: unknown): number | undefined {
  if (Predicate.isNumber(value) && Number.isFinite(value)) return value
  if (Predicate.isString(value)) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  return undefined
}

function readTimestamp(value: unknown): number | undefined {
  if (!Predicate.isNumber(value) && !Predicate.isString(value)) return undefined
  const number = readNumber(value)
  if (number !== undefined) return number
  if (!Predicate.isString(value)) return undefined
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const JsonRecordFromStringSchema = Schema.fromJsonString(JsonRecordSchema)
const decodeJsonRecordOption = Schema.decodeUnknownOption(
  JsonRecordFromStringSchema,
)

function readToolCallId(value: unknown): string | undefined {
  const record = Predicate.isObject(value) ? value : undefined
  const callID = record?.callID
  return Predicate.isString(callID) && callID.trim() ? callID.trim() : undefined
}

function parseJsonRecords(value: string): JsonRecord[] {
  const records: JsonRecord[] = []
  for (const line of value.split("\n")) {
    const text = line.trim()
    if (!text) continue
    const decoded = decodeJsonRecordOption(text)
    if (Option.isSome(decoded)) {
      records.push({ ...decoded.value })
    }
  }
  return records
}

function readToolCallIdsFromFields(
  fields: ToolCallTargetEvent["fields"],
): string[] {
  const metadata = fields?.metadata
  if (!Predicate.isString(metadata)) return []
  return parseJsonRecords(metadata).flatMap((record) => {
    const callID = readToolCallId(record)
    return callID ? [callID] : []
  })
}

function readToolCallIdsFromEvent(event: ToolCallTargetEvent): string[] {
  if (event.type === "part.started") {
    return readToolCallIdsFromFields(event.fields)
  }

  const callID = readToolCallId(event.final)
  return callID ? [callID] : readToolCallIdsFromFields(event.fields)
}

function partTargetKey(input: {
  turnID: ToolCallTargetEvent["turnID"]
  itemID: ToolCallTargetEvent["itemID"]
  partID: ToolCallTargetEvent["partID"]
}): string {
  return `${String(input.turnID)}\n${String(input.itemID)}\n${String(
    input.partID,
  )}`
}

export function createToolCallStream(input: {
  emitStreamEvent: (event: SandboxStreamEvent) => void | Promise<void>
  runId: () => string | undefined
}): ToolCallStream {
  const targetsByToolCallId = new Map<string, ToolCallTarget>()
  const itemsByTargetKey = new Map<string, TranscriptItemInfo>()
  const partsByTargetKey = new Map<string, TranscriptPartInfo>()
  const pendingStreamEvents = new Set<Promise<void>>()

  const trackStreamEvent = (result: void | Promise<void>) => {
    if (!(result instanceof Promise)) return

    const tracked = result
      .catch(() => undefined)
      .finally(() => pendingStreamEvents.delete(tracked))
    pendingStreamEvents.add(tracked)
  }

  const drainStreamEvents = async () => {
    while (pendingStreamEvents.size > 0) {
      await Promise.all(Array.from(pendingStreamEvents))
    }
  }

  const rememberItem = (event: SandboxStreamEvent) => {
    if (event.type !== "item.started") return
    const metadata = Predicate.isObject(event.metadata)
      ? event.metadata
      : undefined
    const parentItemID =
      readString(metadata?.parentID) ?? readString(metadata?.parentItemID)
    const itemIndex = readNumber(event.itemIndex)
    const createdAt = readTimestamp(event.createdAt)
    const itemInfo: TranscriptItemInfo = {}
    if (itemIndex !== undefined) itemInfo.itemIndex = itemIndex
    if (parentItemID) itemInfo.parentItemID = parentItemID
    if (createdAt !== undefined) itemInfo.createdAt = createdAt
    itemsByTargetKey.set(
      `${String(event.turnID)}\n${String(event.itemID)}`,
      itemInfo,
    )
  }

  const rememberPart = (event: SandboxStreamEvent) => {
    if (event.type !== "part.started") return
    const partOrder = readNumber(event.partOrder)
    const contentIndex = readNumber(event.contentIndex)
    const partInfo: TranscriptPartInfo = {}
    if (partOrder !== undefined) partInfo.partOrder = partOrder
    if (contentIndex !== undefined) partInfo.contentIndex = contentIndex
    partsByTargetKey.set(
      partTargetKey({
        turnID: event.turnID,
        itemID: event.itemID,
        partID: event.partID,
      }),
      partInfo,
    )
  }

  const rememberTargets = (event: SandboxStreamEvent) => {
    rememberItem(event)
    rememberPart(event)
    if (event.type !== "part.started" && event.type !== "part.completed") return
    const callIDs = readToolCallIdsFromEvent(event)
    if (callIDs.length === 0) return

    const itemInfo = itemsByTargetKey.get(
      `${String(event.turnID)}\n${String(event.itemID)}`,
    )
    const partInfo = partsByTargetKey.get(
      partTargetKey({
        turnID: event.turnID,
        itemID: event.itemID,
        partID: event.partID,
      }),
    )
    const target: ToolCallTarget = {
      turnID: event.turnID,
      itemID: event.itemID,
      partID: event.partID,
    }
    if (itemInfo?.itemIndex !== undefined) target.itemIndex = itemInfo.itemIndex
    if (itemInfo?.parentItemID) target.parentItemID = itemInfo.parentItemID
    if (itemInfo?.createdAt !== undefined) target.createdAt = itemInfo.createdAt
    if (partInfo?.partOrder !== undefined) target.partOrder = partInfo.partOrder
    if (partInfo?.contentIndex !== undefined) {
      target.contentIndex = partInfo.contentIndex
    }
    const runID = input.runId()?.trim()
    if (runID) target.runID = runID
    for (const callID of callIDs) {
      targetsByToolCallId.set(callID, target)
    }
  }

  return {
    emitStreamEvent(event) {
      rememberTargets(event)
      trackStreamEvent(input.emitStreamEvent(event))
    },
    getToolCallTarget(toolCallId) {
      const normalizedToolCallId = toolCallId.trim()
      return normalizedToolCallId
        ? targetsByToolCallId.get(normalizedToolCallId)
        : undefined
    },
    drainStreamEvents,
  }
}
