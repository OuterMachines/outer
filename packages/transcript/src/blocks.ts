import { Effect, Schema } from "effect"
import type { PartBlockCompletedDraft } from "#transcript/schema/draft"
import type {
  BlockKind,
  PartType,
  ProviderCorrelation,
} from "#transcript/schema/event"
import {
  type IsoTimestamp,
  type ItemID,
  makeTranscriptEventID,
  type PartID,
  type TurnID,
} from "#transcript/schema/ids"

export interface CompletedBlock {
  readonly kind: BlockKind
  readonly text: string
}

export interface CompletedBlockSplit {
  readonly blocks: ReadonlyArray<CompletedBlock>
  readonly remainder: string
}

const FENCE_OPENER = /^ {0,3}(?:(`{3,})[^`\r\n]*|(~{3,})[^\r\n]*)$/
const FENCE_CLOSER = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/
const BLANK_LINE = /^[ \t\r]*$/

function fenceOpenerOf(line: string): string | undefined {
  const match = FENCE_OPENER.exec(line)
  if (!match) return undefined
  return match[1] ?? match[2]
}

interface SourceLine {
  readonly start: number
  readonly end: number
  readonly terminated: boolean
  readonly text: string
}

function lineAt(source: string, offset: number): SourceLine | undefined {
  if (offset >= source.length) return undefined
  const newline = source.indexOf("\n", offset)
  if (newline < 0) {
    return {
      start: offset,
      end: source.length,
      terminated: false,
      text: source.slice(offset),
    }
  }
  return {
    start: offset,
    end: newline + 1,
    terminated: true,
    text: source.slice(offset, newline),
  }
}

function closesFence(line: string, opener: string): boolean {
  const match = FENCE_CLOSER.exec(line)
  if (!match) return false
  const fence = match[1] ?? ""
  return fence[0] === opener[0] && fence.length >= opener.length
}

function nextCompletedBlock(
  source: string,
  offset: number,
): { readonly block: CompletedBlock; readonly end: number } | undefined {
  let first = lineAt(source, offset)
  while (first && first.terminated && BLANK_LINE.test(first.text)) {
    first = lineAt(source, first.end)
  }
  if (!first || !first.terminated) return undefined

  const opener = fenceOpenerOf(first.text)
  if (opener) {
    let current = lineAt(source, first.end)
    while (current && current.terminated) {
      if (closesFence(current.text, opener)) {
        return {
          block: {
            kind: "code_block",
            text: source.slice(offset, current.end),
          },
          end: current.end,
        }
      }
      current = lineAt(source, current.end)
    }
    return undefined
  }

  let current = lineAt(source, first.end)
  while (current) {
    if (!current.terminated) return undefined
    if (fenceOpenerOf(current.text) !== undefined) {
      return {
        block: { kind: "paragraph", text: source.slice(offset, current.start) },
        end: current.start,
      }
    }
    if (BLANK_LINE.test(current.text)) {
      return {
        block: { kind: "paragraph", text: source.slice(offset, current.end) },
        end: current.end,
      }
    }
    current = lineAt(source, current.end)
  }
  return undefined
}

export function splitCompletedBlocks(source: string): CompletedBlockSplit {
  const blocks: CompletedBlock[] = []
  let offset = 0
  let next = nextCompletedBlock(source, offset)
  while (next) {
    blocks.push(next.block)
    offset = next.end
    next = nextCompletedBlock(source, offset)
  }
  return { blocks, remainder: source.slice(offset) }
}

export function closeCompletedBlocks(
  source: string,
): ReadonlyArray<CompletedBlock> {
  const split = splitCompletedBlocks(source)
  if (!split.remainder.trim()) return split.blocks
  const firstLine =
    split.remainder.replace(/^(?:[ \t\r]*\n)+/, "").split("\n", 1)[0] ?? ""
  return [
    ...split.blocks,
    {
      kind: fenceOpenerOf(firstLine) !== undefined ? "code_block" : "paragraph",
      text: split.remainder,
    },
  ]
}

export class CompletedBlockRewriteError extends Schema.TaggedError<CompletedBlockRewriteError>()(
  "CompletedBlockRewriteError",
  { message: Schema.String },
) {}

export class CompletedBlockBuffer {
  #source: string
  #committed: number
  #scanOffset: number
  #pendingState:
    | { readonly kind: "idle" }
    | { readonly kind: "fence"; readonly opener: string }
    | { readonly kind: "paragraph" }

  constructor(committedText = "") {
    this.#source = committedText
    this.#committed = committedText.length
    this.#scanOffset = committedText.length
    this.#pendingState = { kind: "idle" }
  }

  get text(): string {
    return this.#source
  }

  get committedText(): string {
    return this.#source.slice(0, this.#committed)
  }

  get pendingText(): string {
    return this.#source.slice(this.#committed)
  }

  append(delta: string): ReadonlyArray<CompletedBlock> {
    if (!delta) return []
    this.#source += delta
    if (!delta.includes("\n")) return []
    return this.#releaseIncremental()
  }

  replace(text: string): ReadonlyArray<CompletedBlock> {
    if (text.startsWith(this.#source)) {
      return this.append(text.slice(this.#source.length))
    }
    const committed = this.committedText
    if (committed.trimEnd() === text.trimEnd()) {
      this.#source = committed
      this.#scanOffset = committed.length
      this.#pendingState = { kind: "idle" }
      return []
    }
    if (!text.startsWith(committed)) {
      throw new CompletedBlockRewriteError({
        message: "Provider rewrote text already completed as a block",
      })
    }
    this.#source = text
    this.#scanOffset = this.#committed
    this.#pendingState = { kind: "idle" }
    return this.#releaseIncremental()
  }

  replaceEffect(
    text: string,
  ): Effect.Effect<ReadonlyArray<CompletedBlock>, CompletedBlockRewriteError> {
    return Effect.try({
      try: () => this.replace(text),
      catch: (cause) =>
        Schema.is(CompletedBlockRewriteError)(cause)
          ? cause
          : new CompletedBlockRewriteError({
              message: "Failed to replace completed block text",
            }),
    })
  }

  close(): ReadonlyArray<CompletedBlock> {
    const blocks = closeCompletedBlocks(this.pendingText)
    this.#committed = this.#source.length
    this.#scanOffset = this.#source.length
    this.#pendingState = { kind: "idle" }
    return blocks
  }

  #releaseIncremental(): ReadonlyArray<CompletedBlock> {
    const blocks: CompletedBlock[] = []
    for (;;) {
      const line = lineAt(this.#source, this.#scanOffset)
      if (!line || !line.terminated) break
      if (this.#pendingState.kind === "idle") {
        if (BLANK_LINE.test(line.text)) {
          this.#scanOffset = line.end
          continue
        }
        const opener = fenceOpenerOf(line.text)
        this.#pendingState =
          opener !== undefined
            ? { kind: "fence", opener }
            : { kind: "paragraph" }
        this.#scanOffset = line.end
        continue
      }
      if (this.#pendingState.kind === "fence") {
        this.#scanOffset = line.end
        if (closesFence(line.text, this.#pendingState.opener)) {
          blocks.push({
            kind: "code_block",
            text: this.#source.slice(this.#committed, line.end),
          })
          this.#committed = line.end
          this.#pendingState = { kind: "idle" }
        }
        continue
      }
      if (fenceOpenerOf(line.text) !== undefined) {
        blocks.push({
          kind: "paragraph",
          text: this.#source.slice(this.#committed, line.start),
        })
        this.#committed = line.start
        this.#pendingState = { kind: "idle" }
        continue
      }
      if (BLANK_LINE.test(line.text)) {
        blocks.push({
          kind: "paragraph",
          text: this.#source.slice(this.#committed, line.end),
        })
        this.#committed = line.end
        this.#scanOffset = line.end
        this.#pendingState = { kind: "idle" }
        continue
      }
      this.#scanOffset = line.end
    }
    return blocks
  }
}

export interface CompletedBlockDraftsInput {
  readonly turnID: TurnID
  readonly itemID: ItemID
  readonly partID: PartID
  readonly partType: PartType
  readonly contentIndex: number
  readonly provider?: ProviderCorrelation
  readonly eventPrefix: string
  readonly firstBlockIndex: number
  readonly blocks: ReadonlyArray<CompletedBlock>
  readonly at: IsoTimestamp
}

export function completedBlockDrafts(
  input: CompletedBlockDraftsInput,
): ReadonlyArray<PartBlockCompletedDraft> {
  return input.blocks.map((block, index) => {
    const blockIndex = input.firstBlockIndex + index
    return {
      type: "part.block.completed",
      eventID: makeTranscriptEventID(
        `${input.eventPrefix}:block.${blockIndex}`,
      ),
      turnID: input.turnID,
      itemID: input.itemID,
      partID: input.partID,
      partType: input.partType,
      contentIndex: input.contentIndex,
      ...(input.provider ? { provider: input.provider } : {}),
      blockIndex,
      blockKind: block.kind,
      text: block.text,
      completedAt: input.at,
    }
  })
}
