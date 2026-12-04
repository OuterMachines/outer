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

const FENCE_OPENER = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSER = /^ {0,3}(`{3,}|~{3,})[ \t\r]*$/
const BLANK_LINE = /^[ \t\r]*$/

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

  const opener = FENCE_OPENER.exec(first.text)?.[1]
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
    if (FENCE_OPENER.test(current.text)) {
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
  const firstLine = split.remainder.replace(/^(?:[ \t\r]*\n)+/, "")
  return [
    ...split.blocks,
    {
      kind: FENCE_OPENER.test(firstLine) ? "code_block" : "paragraph",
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

  constructor(committedText = "") {
    this.#source = committedText
    this.#committed = committedText.length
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
    return this.#release()
  }

  replace(text: string): ReadonlyArray<CompletedBlock> {
    if (text.startsWith(this.#source)) {
      return this.append(text.slice(this.#source.length))
    }
    const committed = this.committedText
    if (committed.trimEnd() === text.trimEnd()) {
      this.#source = committed
      return []
    }
    if (!text.startsWith(committed)) {
      throw new CompletedBlockRewriteError({
        message: "Provider rewrote text already completed as a block",
      })
    }
    this.#source = text
    return this.#release()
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
    return blocks
  }

  #release(): ReadonlyArray<CompletedBlock> {
    const split = splitCompletedBlocks(this.pendingText)
    this.#committed = this.#source.length - split.remainder.length
    return split.blocks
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
