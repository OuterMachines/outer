import {
  LEAD_CONNECTION_KEY_PREFIX,
  LEAD_HANDOFF_KEY,
  LeadFeedEntrySchema,
  leadFolderOfHeadKey,
  leadOwnerId,
  type LeadOwner,
  type LeadRecord,
  type LeadWrite,
} from "@outer/gate/contracts/lead"
import type { LeadConnectionPut } from "@outer/gate/contracts/lead-connection"
import {
  type LeadPut,
  LeadPutAnswerSchema,
} from "@outer/gate/contracts/lead-verbs"
import { LeadError } from "#outer/lead/lead-service"
import { makeFolderClosurePuts } from "#outer/lead/lead-folder-puts"
import { openLeadFolderStore } from "#outer/lead/lead-folder-store"
import {
  LEAD_CONNECTION_INBOUND_BYTES,
  LEAD_MAX_TAIL_CONTENT,
  LEAD_MAX_TAIL_ITEMS,
  LEAD_TAIL_INLINE_CONTENT_BYTES,
  LEAD_TAIL_INLINE_TOTAL_BYTES,
  LeadConnectionTailAnswerSchema,
} from "@outer/gate/contracts/lead-connection"
import { handRefusedTailWrite } from "#outer/lead/refused-tail-writes"
import {
  leadTaskOfCarryKey,
  TaskCarryPiecesSchema,
  TaskCarrySchema,
} from "@outer/gate/contracts/task-carry"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, asc, eq, gt, inArray, lte } from "drizzle-orm"
import { Clock, Effect, Option, Schema, Semaphore } from "effect"
import * as Base64 from "effect/encoding/Base64"
import {
  storedJournalContentBytes,
  storedJournalContentBytesMany,
} from "#outer/journal/content-transfer"
import type { LeadLink } from "#outer/lead/lead-connection-dial"
import { outerLeadFeed } from "#outer/lead/lead-schema"
import { LeadContent } from "#outer/lead/lead-content"
import { LEAD_MAX_CHUNK_BYTES } from "@outer/gate/contracts/lead-verbs"

export type ReplayedRecordOutcome = {
  readonly author: string
  readonly revision: number
  readonly setAside: string | null
}

const BATCH_BYTES = 2_097_152
const CONTENT_PIECE_BYTES = 131_072
const ENTRIES_READ_AT_ONCE = 512
const CONTENT_PUTS_AT_ONCE = 8
const FOLDER_CLOSURES_AT_ONCE = 4
const TAIL_REQUESTS_AT_ONCE = 16
const TAIL_BYTES_UNIT = 65_536
const TAIL_BYTES_IN_FLIGHT = LEAD_CONNECTION_INBOUND_BYTES / 2
const TAIL_UNITS_IN_FLIGHT = TAIL_BYTES_IN_FLIGHT / TAIL_BYTES_UNIT
const RECORD_REFUSALS_TRIED_AGAIN = new Set([
  "cites_missing",
  "content_missing",
  "not_lead",
  "out_of_order",
])
const WRITE_REFUSALS_TRIED_AGAIN = new Set(["content_missing", "not_lead"])
const RECORD_REFUSALS_FOR_GOOD = new Set(["invalid", "signature_invalid"])
const PUT_REFUSED_FOR_GOOD: ReadonlySet<string> = new Set([
  "invalid",
  "digest_mismatch",
  "too_large",
])
const isFolderHeadKey = (key: string) => leadFolderOfHeadKey(key) !== undefined

const decodeEntry = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LeadFeedEntrySchema),
)
const decodeTailAnswer = Schema.decodeUnknownOption(
  LeadConnectionTailAnswerSchema,
)
const decodePutAnswer = Schema.decodeUnknownOption(LeadPutAnswerSchema)
const decodeCarry = Schema.decodeUnknownOption(TaskCarrySchema)
const decodeCarryPieces = Schema.decodeUnknownOption(
  Schema.fromJsonString(TaskCarryPiecesSchema),
)

type Replayed = {
  accepted: number
  setAside: number
  refused: number
  writesApplied: number
  writesRefused: number
  skipped: number
  batches: number
  held: number
  contentInline: number
  contentPuts: number
  contentMs: number
  tailMs: number
  carryPieces: number
  carryPiecesPut: number
}

const passedOn = (write: LeadWrite) =>
  write.body.key !== LEAD_HANDOFF_KEY &&
  !write.body.key.startsWith(LEAD_CONNECTION_KEY_PREFIX)

const contentMovers = (input: {
  readonly owner: LeadOwner
  readonly link: LeadLink
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const leadContent = yield* Effect.serviceOption(LeadContent)
    const permits = yield* Semaphore.make(TAIL_REQUESTS_AT_ONCE)
    const bytesInFlight = yield* Semaphore.make(TAIL_UNITS_IN_FLIGHT)
    const link: LeadLink = {
      ...input.link,
      request: (verb, payload) =>
        permits.withPermits(1)(
          bytesInFlight.withPermits(
            Math.min(
              TAIL_UNITS_IN_FLIGHT,
              Math.max(
                1,
                Math.ceil(
                  Buffer.byteLength(JSON.stringify(payload), "utf8") /
                    TAIL_BYTES_UNIT,
                ),
              ),
            ),
          )(input.link.request(verb, payload)),
        ),
    }
    const owner = leadOwnerId(input.owner)
    const putOverLink = (request: LeadPut) =>
      link
        .request("put", { ...request, bytes: Base64.encode(request.bytes) })
        .pipe(
          Effect.flatMap((answered) =>
            Option.match(decodePutAnswer(answered.payload), {
              onNone: () =>
                Effect.fail(
                  new LeadError({
                    message: "The lead's answer to a put does not read.",
                  }),
                ),
              onSome: Effect.succeed,
            }),
          ),
        )
    const leadStoreBytes = (address: string) =>
      Effect.gen(function* () {
        if (Option.isNone(leadContent)) return undefined
        const pieces: Array<Uint8Array> = []
        let offset = 0
        for (;;) {
          const answer = yield* leadContent.value
            .get(owner, { address, offset, length: LEAD_MAX_CHUNK_BYTES })
            .pipe(Effect.orElseSucceed(() => undefined))
          if (answer === undefined || answer.outcome !== "content")
            return undefined
          pieces.push(answer.bytes)
          offset += answer.bytes.length
          if (offset >= answer.size || answer.bytes.length === 0) break
        }
        return Buffer.concat(pieces)
      })
    const contentBytes = (address: string) =>
      storedJournalContentBytes(database, address).pipe(
        Effect.flatMap((bytes) =>
          bytes === undefined ? leadStoreBytes(address) : Effect.succeed(bytes),
        ),
      )
    const contentBytesMany = (addresses: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const found = yield* storedJournalContentBytesMany(database, addresses)
        for (const address of addresses) {
          if (found.has(address)) continue
          const bytes = yield* leadStoreBytes(address)
          if (bytes !== undefined) found.set(address, bytes)
        }
        return found
      })
    const counted = { puts: 0 }
    const contentPut = new Set<string>()
    const refusedForGood = new Map<string, string>()
    const putContent = (address: string, purpose?: LeadPut["for"]) =>
      Effect.gen(function* () {
        if (contentPut.has(address)) return true
        const bytes = yield* contentBytes(address)
        if (bytes === undefined) return false
        counted.puts += 1
        let offset = 0
        for (;;) {
          const wire: LeadConnectionPut = {
            address,
            size: bytes.length,
            offset,
            bytes: Base64.encode(
              bytes.slice(offset, offset + CONTENT_PIECE_BYTES),
            ),
            ...(purpose === undefined ? {} : { for: purpose }),
          }
          const answered = yield* link.request("put", wire)
          const answer = decodePutAnswer(answered.payload)
          if (Option.isNone(answer)) return false
          if (answer.value.outcome === "held") {
            if (answer.value.complete) {
              contentPut.add(address)
              return true
            }
            if (answer.value.held <= offset) return false
            offset = answer.value.held
            continue
          }
          if (
            answer.value.reason === "offset_mismatch" &&
            answer.value.held !== undefined
          ) {
            offset = answer.value.held
            continue
          }
          if (PUT_REFUSED_FOR_GOOD.has(answer.value.reason))
            refusedForGood.set(address, answer.value.message)
          return false
        }
      })
    return {
      link,
      owner,
      database,
      putOverLink,
      contentBytes,
      contentBytesMany,
      putContent,
      refusedForGood,
      counted,
    }
  })

const recordContentIn = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly owner: string
  readonly after: number
  readonly through: number
}) =>
  Effect.gen(function* () {
    const named = new Set<string>()
    let after = input.after
    for (;;) {
      const rows = yield* input.database.db
        .select({
          revision: outerLeadFeed.revision,
          entryJson: outerLeadFeed.entryJson,
        })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, input.owner),
            gt(outerLeadFeed.revision, after),
            lte(outerLeadFeed.revision, input.through),
            eq(outerLeadFeed.kind, "record"),
          ),
        )
        .orderBy(asc(outerLeadFeed.revision))
        .limit(ENTRIES_READ_AT_ONCE)
        .all()
      for (const row of rows) {
        after = row.revision
        const entry = yield* decodeEntry(row.entryJson)
        if (entry.item.kind === "record")
          for (const address of entry.item.record.body.content)
            named.add(address)
      }
      if (rows.length < ENTRIES_READ_AT_ONCE) return named
    }
  })

const contentTheLeadLacks = (link: LeadLink, named: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const lacking: Array<string> = []
    for (let at = 0; at < named.length; at += LEAD_MAX_TAIL_CONTENT) {
      const asked = decodeTailAnswer(
        (yield* link.request("tail", {
          kind: "lacks",
          entries: [],
          content: named.slice(at, at + LEAD_MAX_TAIL_CONTENT),
        })).payload,
      )
      if (Option.isNone(asked) || asked.value.kind !== "lacks")
        return yield* new LeadError({
          message: "The lead's answer to what content it lacks does not read.",
        })
      lacking.push(...asked.value.content)
    }
    return lacking
  })

export const putContentTheLeadLacks = (input: {
  readonly owner: LeadOwner
  readonly link: LeadLink
  readonly after: number
  readonly through: number
}) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const movers = yield* contentMovers(input)
    const named = [
      ...(yield* recordContentIn({
        database: movers.database,
        owner: movers.owner,
        after: input.after,
        through: input.through,
      })),
    ]
    const lacking = yield* contentTheLeadLacks(movers.link, named)
    const put = yield* Effect.forEach(
      lacking,
      (address) => movers.putContent(address),
      {
        concurrency: CONTENT_PUTS_AT_ONCE,
      },
    )
    const filled = {
      named: named.length,
      lacking: lacking.length,
      put: put.filter(Boolean).length,
      notHeldHere: put.filter((done) => !done).length,
    }
    if (filled.lacking > 0)
      yield* Effect.logInfo(
        "This computer put at its lead content of records the lead holds without it, so every computer can take those records from the lead.",
        {
          code: "lead_content_filled",
          owner: movers.owner,
          lead: input.link.lead,
          after: input.after,
          through: input.through,
          ...filled,
          ms: (yield* Clock.currentTimeMillis) - startedAt,
        },
      )
    return filled
  })

export const replayTail = (input: {
  readonly owner: LeadOwner
  readonly link: LeadLink
  readonly after: number
  readonly through: number
}) =>
  Effect.gen(function* () {
    const movers = yield* contentMovers(input)
    const { link, owner, database, putOverLink, putContent } = movers
    const startedAt = yield* Clock.currentTimeMillis
    const replayed: Replayed = {
      accepted: 0,
      setAside: 0,
      refused: 0,
      writesApplied: 0,
      writesRefused: 0,
      skipped: 0,
      batches: 0,
      held: 0,
      contentInline: 0,
      contentPuts: 0,
      contentMs: 0,
      tailMs: 0,
      carryPieces: 0,
      carryPiecesPut: 0,
    }
    const folderPuts = Option.map(yield* openLeadFolderStore, (store) =>
      makeFolderClosurePuts(store, database),
    )
    const refusals: Array<string> = []
    const taken: Array<string> = []
    const settled = new Map<string, ReplayedRecordOutcome>()
    type Pending =
      | { readonly kind: "record"; readonly record: LeadRecord }
      | { readonly kind: "write"; readonly write: LeadWrite }
    const refuseWrite = (write: LeadWrite, why: string) =>
      Effect.gen(function* () {
        replayed.writesRefused += 1
        refusals.push(`write ${write.body.key}: ${why}`)
        yield* handRefusedTailWrite({
          owner: input.owner,
          writeId: write.id,
          key: write.body.key,
          value: write.body.value,
          base: write.body.expected,
          author: write.body.author,
          reason: why,
        })
      })
    const idOf = (item: Pending) =>
      item.kind === "record" ? item.record.id : item.write.id
    const keepsFiles = link.welcome.keeps?.files ?? true
    const previouslySetAside = new Set<string>()
    const contentOf = (item: Pending) => {
      if (item.kind === "record")
        return previouslySetAside.has(item.record.id)
          ? []
          : item.record.body.content
      const { key, content } = item.write.body
      return !keepsFiles &&
        (isFolderHeadKey(key) || leadTaskOfCarryKey(key) !== undefined)
        ? []
        : content
    }
    const piecesOfCarry = (write: LeadWrite) =>
      Effect.gen(function* () {
        const carry = decodeCarry(write.body.value)
        if (Option.isNone(carry)) return Option.none<ReadonlyArray<string>>()
        const listed = carry.value.pieces
        if (listed === null) return Option.some<ReadonlyArray<string>>([])
        const bytes = yield* movers.contentBytes(listed.address)
        if (bytes === undefined) return Option.none<ReadonlyArray<string>>()
        return Option.map(
          decodeCarryPieces(new TextDecoder().decode(bytes)),
          (list): ReadonlyArray<string> => list.pieces,
        )
      })
    const putCarryPiece = (address: string, task: string) =>
      Effect.gen(function* () {
        const purpose = { kind: "carry" as const, task }
        if (
          Option.isSome(folderPuts) &&
          (yield* folderPuts.value
            .holds(address)
            .pipe(Effect.orElseSucceed(() => false)))
        )
          return yield* folderPuts.value
            .putClosure(
              (request) => putOverLink({ ...request, for: purpose }),
              `carry:${task}`,
              address,
            )
            .pipe(
              Effect.map(Option.isNone),
              Effect.orElseSucceed(() => false),
            )
        return yield* putContent(address, purpose)
      })
    const putCarryPieces = (
      sending: ReadonlyArray<Pending>,
      unheldWrites: Set<string>,
    ) =>
      Effect.gen(function* () {
        const named = new Map<
          string,
          { readonly task: string; readonly writes: Array<string> }
        >()
        for (const item of sending) {
          if (item.kind !== "write" || item.write.body.value === null) continue
          const task = leadTaskOfCarryKey(item.write.body.key)
          if (task === undefined) continue
          const pieces = yield* piecesOfCarry(item.write)
          if (Option.isNone(pieces)) {
            unheldWrites.add(item.write.id)
            refusals.push(
              `write ${item.write.body.key}: this computer does not hold the carry's list of pieces`,
            )
            continue
          }
          for (const address of pieces.value) {
            const known = named.get(address)
            if (known === undefined)
              named.set(address, { task, writes: [item.write.id] })
            else known.writes.push(item.write.id)
          }
        }
        if (named.size === 0) return
        const lacking = yield* contentTheLeadLacks(link, [...named.keys()])
        replayed.carryPieces += lacking.length
        yield* Effect.forEach(
          lacking,
          (address) =>
            Effect.gen(function* () {
              const naming = named.get(address)
              if (naming === undefined) return
              if (yield* putCarryPiece(address, naming.task)) {
                replayed.carryPiecesPut += 1
                return
              }
              for (const id of naming.writes) unheldWrites.add(id)
              refusals.push(
                `carry of ${naming.task}: this computer could not put piece ${address}`,
              )
            }),
          { concurrency: CONTENT_PUTS_AT_ONCE, discard: true },
        )
      })
    const sendBatch = (items: ReadonlyArray<Pending>) =>
      Effect.gen(function* () {
        if (items.length === 0) return true
        const contentStartedAt = yield* Clock.currentTimeMillis
        const asked = decodeTailAnswer(
          (yield* link.request("tail", {
            kind: "lacks",
            entries: items.map(idOf),
            content: [...new Set(items.flatMap(contentOf))],
          })).payload,
        )
        if (Option.isNone(asked) || asked.value.kind !== "lacks") {
          refusals.push("the lead's answer to what it lacks does not read")
          return false
        }
        const lackingEntries = new Set(asked.value.entries)
        const lackingContent = new Set(asked.value.content)
        const sending = items.filter((item) => lackingEntries.has(idOf(item)))
        replayed.held += items.length - sending.length
        for (const item of items)
          if (item.kind === "record" && !lackingEntries.has(item.record.id))
            taken.push(item.record.id)
        if (sending.length === 0) {
          replayed.contentMs +=
            (yield* Clock.currentTimeMillis) - contentStartedAt
          return true
        }
        const needed = [
          ...new Set(
            sending
              .flatMap(contentOf)
              .filter((address) => lackingContent.has(address)),
          ),
        ]
        const inline: Array<{ address: string; bytes: string }> = []
        const putFirst: Array<string> = []
        const notJournal = new Set<string>()
        let inlineBytes = 0
        const held = yield* movers.contentBytesMany(needed)
        for (const address of needed) {
          const bytes = held.get(address)
          if (bytes === undefined) {
            notJournal.add(address)
            continue
          }
          if (
            bytes.byteLength <= LEAD_TAIL_INLINE_CONTENT_BYTES &&
            inlineBytes + bytes.byteLength <= LEAD_TAIL_INLINE_TOTAL_BYTES &&
            inline.length < LEAD_MAX_TAIL_CONTENT
          ) {
            inline.push({ address, bytes: Base64.encode(bytes) })
            inlineBytes += bytes.byteLength
            continue
          }
          putFirst.push(address)
        }
        replayed.contentInline += inline.length
        yield* Effect.forEach(putFirst, (address) => putContent(address), {
          concurrency: CONTENT_PUTS_AT_ONCE,
          discard: true,
        })
        const folderRoots = new Set<string>()
        if (Option.isSome(folderPuts))
          for (const item of sending)
            if (item.kind === "write" && isFolderHeadKey(item.write.body.key))
              for (const address of contentOf(item))
                if (
                  lackingContent.has(address) &&
                  (yield* folderPuts.value
                    .holds(address)
                    .pipe(Effect.orElseSucceed(() => false)))
                )
                  folderRoots.add(address)
        const unheldWrites = new Set<string>()
        for (const item of sending)
          if (item.kind === "write")
            for (const address of contentOf(item)) {
              const why = movers.refusedForGood.get(address)
              if (why === undefined || unheldWrites.has(item.write.id)) continue
              unheldWrites.add(item.write.id)
              refusals.push(`${item.write.body.key}: ${why}`)
            }
        yield* Effect.forEach(
          sending.flatMap((item) =>
            item.kind === "write"
              ? contentOf(item)
                  .filter(
                    (address) =>
                      notJournal.has(address) || folderRoots.has(address),
                  )
                  .map((address) => ({
                    id: item.write.id,
                    key: item.write.body.key,
                    address,
                  }))
              : [],
          ),
          ({ id, key, address }) =>
            Option.match(folderPuts, {
              onNone: () =>
                Effect.sync(() => {
                  unheldWrites.add(id)
                }),
              onSome: (puts) =>
                puts.putClosure(putOverLink, key, address).pipe(
                  Effect.map(
                    Option.match({
                      onNone: () => undefined,
                      onSome: (why) => {
                        unheldWrites.add(id)
                        refusals.push(`${key}: ${why}`)
                      },
                    }),
                  ),
                  Effect.catch((failed) =>
                    Effect.sync(() => {
                      unheldWrites.add(id)
                      refusals.push(`${key}: ${failed.message}`)
                    }),
                  ),
                ),
            }),
          { concurrency: FOLDER_CLOSURES_AT_ONCE, discard: true },
        )
        if (keepsFiles) yield* putCarryPieces(sending, unheldWrites)
        const unheld = new Set<string>()
        for (const item of sending)
          if (
            item.kind === "record" &&
            item.record.body.content.some((address) => notJournal.has(address))
          ) {
            unheld.add(item.record.id)
            refusals.push(
              `${item.record.id}: this computer does not hold all its content`,
            )
          } else if (item.kind === "record") {
            const refused = item.record.body.content.find((address) =>
              movers.refusedForGood.has(address),
            )
            if (refused === undefined) continue
            unheld.add(item.record.id)
            refusals.push(
              `${item.record.id}: ${movers.refusedForGood.get(refused) ?? ""}`,
            )
          }
        const tailStartedAt = yield* Clock.currentTimeMillis
        replayed.contentMs += tailStartedAt - contentStartedAt
        replayed.batches += 1
        const answered = yield* link.request("tail", {
          kind: "take",
          items: sending,
          contents: inline,
        })
        replayed.tailMs += (yield* Clock.currentTimeMillis) - tailStartedAt
        const answer = decodeTailAnswer(answered.payload)
        if (Option.isNone(answer) || answer.value.kind !== "taken") {
          refusals.push("the lead's answer to a tail batch does not read")
          return false
        }
        const authorsHeldBack = new Set<string>()
        const retryItems: Array<Pending> = []
        let heldBack = 0
        let needsContent = false
        for (const [at, result] of answer.value.results.entries()) {
          const item = sending[at]
          if (item === undefined) break
          if (result.kind === "record") {
            const outcome = result.outcome
            const author =
              item.kind === "record" ? item.record.body.author : undefined
            if (outcome.outcome === "accepted") {
              replayed.accepted += 1
              taken.push(outcome.id)
              if (author !== undefined)
                settled.set(outcome.id, {
                  author,
                  revision: outcome.revision,
                  setAside: null,
                })
            } else if (outcome.outcome === "set_aside") {
              replayed.setAside += 1
              taken.push(outcome.id)
              if (author !== undefined)
                settled.set(outcome.id, {
                  author,
                  revision: outcome.revision,
                  setAside: outcome.reason,
                })
            } else if (outcome.outcome === "refused") {
              // The new feed may accept a record the old lead fenced. Send
              // its bytes only when the new lead asks for them.
              if (
                outcome.reason === "content_missing" &&
                previouslySetAside.delete(outcome.id)
              ) {
                needsContent = true
                retryItems.push(item)
                if (author !== undefined) authorsHeldBack.add(author)
                continue
              }
              replayed.refused += 1
              if (RECORD_REFUSALS_FOR_GOOD.has(outcome.reason))
                taken.push(outcome.id)
              refusals.push(`${outcome.id}: ${outcome.reason}`)
              if (
                RECORD_REFUSALS_TRIED_AGAIN.has(outcome.reason) &&
                !unheld.has(outcome.id)
              ) {
                heldBack += 1
                retryItems.push(item)
                if (author !== undefined) authorsHeldBack.add(author)
              }
            } else {
              if (author !== undefined && authorsHeldBack.has(author)) {
                retryItems.push(item)
                if (!needsContent) {
                  replayed.skipped += 1
                  heldBack += 1
                }
              } else {
                replayed.skipped += 1
              }
            }
            continue
          }
          if (item.kind !== "write") continue
          if (result.answer.outcome === "written") {
            replayed.writesApplied += 1
            continue
          }
          if (
            WRITE_REFUSALS_TRIED_AGAIN.has(result.answer.reason) &&
            !(
              result.answer.reason === "content_missing" &&
              unheldWrites.has(item.write.id)
            )
          ) {
            heldBack += 1
            retryItems.push(item)
            refusals.push(
              `write ${item.write.body.key}: ${result.answer.reason}, to be passed on again`,
            )
            continue
          }
          yield* refuseWrite(item.write, result.answer.reason)
        }
        if (needsContent)
          return {
            kind: "needs_content" as const,
            remaining: [
              ...retryItems,
              ...sending.slice(answer.value.results.length),
            ],
          }
        if (heldBack > 0) {
          refusals.push(
            `${heldBack} entries were refused for a reason that can pass; the tail is passed on again`,
          )
          return false
        }
        if (answer.value.stopped !== undefined) {
          refusals.push(
            `the lead stopped taking the tail: ${answer.value.stopped.reason}: ${answer.value.stopped.message}`,
          )
          return false
        }
        return answer.value.results.length === sending.length
      })
    let after = input.after
    let batch: Array<Pending> = []
    let batchBytes = 0
    const passing = { going: true }
    const flush = Effect.gen(function* () {
      let sending: ReadonlyArray<Pending> = batch
      batch = []
      batchBytes = 0
      let result = yield* sendBatch(sending)
      while (typeof result === "object" && result.kind === "needs_content") {
        sending = result.remaining
        result = yield* sendBatch(sending)
      }
      previouslySetAside.clear()
      if (!result) passing.going = false
    })
    while (passing.going && after < input.through) {
      const rows = yield* database.db
        .select({
          revision: outerLeadFeed.revision,
          entryJson: outerLeadFeed.entryJson,
        })
        .from(outerLeadFeed)
        .where(
          and(
            eq(outerLeadFeed.owner, owner),
            gt(outerLeadFeed.revision, after),
            lte(outerLeadFeed.revision, input.through),
            inArray(outerLeadFeed.kind, ["record", "set_aside", "write"]),
          ),
        )
        .orderBy(asc(outerLeadFeed.revision))
        .limit(ENTRIES_READ_AT_ONCE)
        .all()
      if (rows.length === 0) break
      for (const row of rows) {
        if (!passing.going) break
        after = row.revision
        const entry = yield* decodeEntry(row.entryJson)
        const { item } = entry
        if (item.kind === "write" && !passedOn(item.write)) {
          replayed.skipped += 1
          continue
        }
        const pending: Pending | undefined =
          item.kind === "write"
            ? { kind: "write", write: item.write }
            : item.kind === "record" || item.kind === "set_aside"
              ? { kind: "record", record: item.record }
              : undefined
        if (pending === undefined) continue
        const size = Buffer.byteLength(JSON.stringify(pending), "utf8")
        if (
          batch.length >= LEAD_MAX_TAIL_ITEMS ||
          (batch.length > 0 && batchBytes + size > BATCH_BYTES)
        )
          yield* flush
        if (item.kind === "set_aside") previouslySetAside.add(item.record.id)
        batch.push(pending)
        batchBytes += size
      }
    }
    if (passing.going) yield* flush
    replayed.contentPuts = movers.counted.puts
    yield* Effect.logInfo(
      "This computer passed on to its new lead the entries of a term the new lead does not hold.",
      {
        code: "tail_replayed",
        owner,
        lead: link.lead,
        after: input.after,
        through: input.through,
        ms: (yield* Clock.currentTimeMillis) - startedAt,
        ...replayed,
        refusals: refusals.slice(0, 16),
      },
    )
    return { ...replayed, complete: passing.going, taken, settled }
  })
