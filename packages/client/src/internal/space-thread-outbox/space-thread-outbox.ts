import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import {
  type SpaceThreadAttachment,
  SpaceThreadAttachmentSchema,
  SpaceThreadCitationSchema,
  SpaceThreadReplySchema,
} from "#internal/space-thread-contract"
import { Effect, Option, Schema } from "effect"

const SPACE_THREAD_OUTBOX_KEY = "outer.space-thread.outbox.v1"
const SPACE_THREAD_SEND_TRIED_FOR_MILLIS = 10 * 60 * 1000
const SPACE_THREAD_OUTBOX_KEPT_MILLIS = 24 * 60 * 60 * 1000

const SpaceThreadOutboxEntrySchema = Schema.Struct({
  accountKey: Schema.optional(Schema.NonEmptyString),
  space: OuterNameSchema,
  task: Schema.optional(Schema.NonEmptyString),
  reopen: Schema.optional(Schema.NonEmptyString),
  clientMessageId: Schema.NonEmptyString,
  sentAt: Schema.String,
  body: Schema.String,
  replyTo: Schema.optional(SpaceThreadReplySchema),
  citations: Schema.optional(Schema.Array(SpaceThreadCitationSchema)),
  attachments: Schema.Array(SpaceThreadAttachmentSchema),
  filesLeft: Schema.optional(Schema.Literal(true)),
})
export type SpaceThreadOutboxEntry = typeof SpaceThreadOutboxEntrySchema.Type

const SpaceThreadOutboxJsonSchema = Schema.fromJsonString(
  Schema.Array(SpaceThreadOutboxEntrySchema),
)
const encodeOutbox = Schema.encodeSync(SpaceThreadOutboxJsonSchema)
const decodeOutbox = Schema.decodeUnknownOption(SpaceThreadOutboxJsonSchema)

const claimedInThisPage = new Set<string>()
let activeAccountKey: string | undefined

export const setSpaceThreadOutboxAccount = (
  accountKey: string | undefined,
): void => {
  if (accountKey === activeAccountKey) return
  activeAccountKey = accountKey
  claimedInThisPage.clear()
  if (accountKey === undefined) {
    writeOutbox([])
    return
  }
  const held = readOutbox()
  const matching = held.filter((entry) => entry.accountKey === accountKey)
  if (matching.length !== held.length) {
    writeOutbox(matching)
  }
}

const readOutbox = (): ReadonlyArray<SpaceThreadOutboxEntry> =>
  Effect.runSync(
    Effect.try(() =>
      globalThis.sessionStorage.getItem(SPACE_THREAD_OUTBOX_KEY),
    ).pipe(
      Effect.map((text) =>
        Option.getOrElse(
          decodeOutbox(text),
          (): ReadonlyArray<SpaceThreadOutboxEntry> => [],
        ),
      ),
      Effect.orElseSucceed((): ReadonlyArray<SpaceThreadOutboxEntry> => []),
    ),
  )

const writeOutbox = (entries: ReadonlyArray<SpaceThreadOutboxEntry>): void =>
  Effect.runSync(
    Effect.try(() =>
      entries.length === 0
        ? globalThis.sessionStorage.removeItem(SPACE_THREAD_OUTBOX_KEY)
        : globalThis.sessionStorage.setItem(
            SPACE_THREAD_OUTBOX_KEY,
            encodeOutbox(entries),
          ),
    ).pipe(Effect.ignore),
  )

const sentAtMillis = (sentAt: string) => {
  const parsed = Date.parse(sentAt)
  return Number.isFinite(parsed) ? parsed : 0
}

const stillKept = (entry: SpaceThreadOutboxEntry, now: number) =>
  now - sentAtMillis(entry.sentAt) < SPACE_THREAD_OUTBOX_KEPT_MILLIS

export const spaceThreadSendGivesUpAt = (sentAt: string): number =>
  sentAtMillis(sentAt) + SPACE_THREAD_SEND_TRIED_FOR_MILLIS

const resendable = (attachment: SpaceThreadAttachment) =>
  attachment.location !== undefined

export const keepSpaceThreadOutboxEntry = (
  entry: Omit<SpaceThreadOutboxEntry, "filesLeft" | "accountKey">,
): void => {
  claimedInThisPage.add(entry.clientMessageId)
  const attachments = entry.attachments.filter(resendable)
  const kept: SpaceThreadOutboxEntry = {
    ...entry,
    ...(activeAccountKey !== undefined ? { accountKey: activeAccountKey } : {}),
    attachments,
    filesLeft:
      attachments.length === entry.attachments.length
        ? undefined
        : (true as const),
  }
  writeOutbox([
    ...readOutbox().filter(
      (held) => held.clientMessageId !== entry.clientMessageId,
    ),
    kept,
  ])
}

export const forgetSpaceThreadOutboxEntry = (clientMessageId: string): void => {
  const held = readOutbox()
  if (held.some((entry) => entry.clientMessageId === clientMessageId))
    writeOutbox(
      held.filter((entry) => entry.clientMessageId !== clientMessageId),
    )
}

export const forgetSpaceThreadOutbox = (): void => {
  claimedInThisPage.clear()
  writeOutbox([])
}

export const claimSpaceThreadOutbox = (input: {
  readonly now: number
  readonly owns: (entry: SpaceThreadOutboxEntry) => boolean
}): ReadonlyArray<SpaceThreadOutboxEntry> => {
  if (activeAccountKey === undefined) return []
  const held = readOutbox()
  const kept = held.filter(
    (entry) =>
      entry.accountKey === activeAccountKey && stillKept(entry, input.now),
  )
  if (kept.length !== held.length) writeOutbox(kept)
  const claimed = kept.filter(
    (entry) =>
      !claimedInThisPage.has(entry.clientMessageId) && input.owns(entry),
  )
  for (const entry of claimed) claimedInThisPage.add(entry.clientMessageId)
  return claimed
}
