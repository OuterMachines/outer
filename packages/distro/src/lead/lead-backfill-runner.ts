import { taskHistoryMissing } from "#outer/lead/lead-task-head"
import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import { LeadComputerStatusValueSchema } from "@outer/gate/contracts/lead-computer-status"
import {
  LeadHistoryFrameSchema,
  type LeadHistoryRequest,
} from "@outer/gate/contracts/lead-history-channel"
import {
  LEAD_WATCH_INLINE_CONTENT_BYTES,
  LeadBackfillAnswerSchema,
  LeadReadAnswerSchema,
  type LeadBackfill,
  type LeadBackfillAnswer,
} from "@outer/gate/contracts/lead-verbs"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Cause, Duration, Effect, Option, Schema } from "effect"
import type { LeadChannelEndpoint } from "#outer/lead/lead-channel-end"
import type { LeadLink } from "#outer/lead/lead-connection-dial"
import { LeadReplica } from "#outer/lead/lead-replica"
import {
  notifyBackfillArrived,
  rememberInlineContents,
  type TaskPull,
} from "#outer/lead/lead-sync-signals"

const BACKFILL_PAGE_TASKS = 10
const BACKFILL_PAGE_BYTES = 2_097_152
const BACKFILL_PACE = Duration.millis(50)
const BACKFILL_RETRY_WAIT = Duration.seconds(5)
const PEER_OPEN_WITHIN = Duration.seconds(15)
const PEER_FRAME_WITHIN = Duration.seconds(30)
const COMPUTER_STATUS_KEY = /^computer\/([^/]+)\/status$/u

const decodeReadAnswer = Schema.decodeUnknownOption(LeadReadAnswerSchema)
const decodeComputerStatus = Schema.decodeUnknownOption(
  LeadComputerStatusValueSchema,
)
const decodeBackfillAnswer = Schema.decodeUnknownOption(
  LeadBackfillAnswerSchema,
)
const decodeHistoryFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadHistoryFrameSchema),
)

type BackfillBatch = Extract<LeadBackfillAnswer, { readonly outcome: "batch" }>

const peersWithFullHistory = (
  link: LeadLink,
  self: string,
): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const answered = yield* link
      .request("read", { prefix: "computer/" })
      .pipe(Effect.option)
    if (Option.isNone(answered)) return []
    const read = decodeReadAnswer(answered.value.payload)
    if (Option.isNone(read) || read.value.outcome !== "read") return []
    const peers: Array<string> = []
    for (const object of read.value.objects) {
      const computer = COMPUTER_STATUS_KEY.exec(object.key)?.[1]
      if (computer === undefined || computer === self || computer === link.lead)
        continue
      const status = decodeComputerStatus(object.value)
      if (Option.isNone(status)) continue
      if (
        status.value.offers.includes("history") &&
        status.value.historyComplete !== false
      )
        peers.push(computer)
    }
    return [...new Set(peers)]
  })

const pullBackfillFromPeer = (input: {
  readonly owner: LeadOwner
  readonly peer: string
  readonly request: LeadBackfill
  readonly endpoint: LeadChannelEndpoint["Service"]
}): Effect.Effect<Option.Option<BackfillBatch>> =>
  Effect.scoped(
    Effect.gen(function* () {
      const opened = yield* input.endpoint
        .open(input.owner, { computer: input.peer, offer: "history" }, "calls")
        .pipe(Effect.timeoutOption(PEER_OPEN_WITHIN))
      if (Option.isNone(opened)) return Option.none<BackfillBatch>()
      const channel = opened.value
      const wireRequest: LeadHistoryRequest = {
        kind: "backfill",
        request: input.request,
      }
      yield* channel.send(new TextEncoder().encode(JSON.stringify(wireRequest)))
      const raw = yield* channel.receive.pipe(
        Effect.timeoutOption(PEER_FRAME_WITHIN),
      )
      yield* channel.end.pipe(Effect.ignore)
      if (Option.isNone(raw) || raw.value === null)
        return Option.none<BackfillBatch>()
      const decoded = decodeHistoryFrame(new TextDecoder().decode(raw.value))
      if (Option.isNone(decoded)) return Option.none<BackfillBatch>()
      const frame = decoded.value
      if (frame.kind === "backfill_batch" && frame.answer.outcome === "batch")
        return Option.some(frame.answer)
      return Option.none<BackfillBatch>()
    }),
  ).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.succeed(Option.none<BackfillBatch>()),
    ),
  )

const pullBackfill = (input: {
  readonly owner: LeadOwner
  readonly link: LeadLink
  readonly self: string
  readonly request: LeadBackfill
  readonly endpoint: Option.Option<LeadChannelEndpoint["Service"]>
}): Effect.Effect<Option.Option<BackfillBatch>> =>
  Effect.gen(function* () {
    const answered = yield* input.link
      .request("backfill", input.request)
      .pipe(Effect.option)
    if (Option.isSome(answered)) {
      const decoded = decodeBackfillAnswer(answered.value.payload)
      if (Option.isSome(decoded)) {
        if (decoded.value.outcome === "batch") return Option.some(decoded.value)
        if (
          decoded.value.reason !== "revision_compacted" &&
          decoded.value.reason !== "not_lead"
        )
          return Option.none<BackfillBatch>()
      }
    }
    if (Option.isNone(input.endpoint)) return Option.none<BackfillBatch>()
    const peers = yield* peersWithFullHistory(input.link, input.self)
    for (const peer of peers) {
      const fromPeer = yield* pullBackfillFromPeer({
        owner: input.owner,
        peer,
        request: input.request,
        endpoint: input.endpoint.value,
      })
      if (Option.isSome(fromPeer)) return fromPeer
    }
    return Option.none<BackfillBatch>()
  })

const applyBackfillBatch = (input: {
  readonly owner: LeadOwner
  readonly cutRevision: number
  readonly batch: BackfillBatch
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const replica = yield* LeadReplica
    const ownerId = leadOwnerId(input.owner)
    yield* rememberInlineContents(database, input.batch.contents)
    if (input.batch.entries.length === 0) return false
    const inserted = yield* replica.applyBackfill(
      input.owner,
      input.batch.entries,
      input.cutRevision,
    )
    if (inserted.length > 0) yield* notifyBackfillArrived(database, ownerId)
    return inserted.length > 0
  })

export const pullTaskFromBackfill = (input: {
  readonly owner: LeadOwner
  readonly link: LeadLink
  readonly self: string
  readonly taskId: string
  readonly endpoint: Option.Option<LeadChannelEndpoint["Service"]>
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const replica = yield* LeadReplica
    const bf = yield* replica
      .backfillOf(input.owner)
      .pipe(Effect.orElseSucceed(() => Option.none()))
    if (Option.isNone(bf) || bf.value.state !== "running")
      return { inserted: false, whole: true } satisfies TaskPull
    if (!bf.value.hasTaskHeads)
      return { inserted: false, whole: false } satisfies TaskPull
    const cut = bf.value.cutRevision
    let afterRevision: number | undefined = undefined
    let anyInserted = false
    for (;;) {
      const request: LeadBackfill = {
        kind: "task",
        cut,
        taskId: input.taskId,
        ...(afterRevision === undefined ? {} : { afterRevision }),
        inlineContentBytes: LEAD_WATCH_INLINE_CONTENT_BYTES,
      }
      const batch: Option.Option<BackfillBatch> = yield* pullBackfill({
        owner: input.owner,
        link: input.link,
        self: input.self,
        request,
        endpoint: input.endpoint,
      })
      if (Option.isNone(batch))
        return { inserted: anyInserted, whole: false } satisfies TaskPull
      const inserted = yield* applyBackfillBatch({
        owner: input.owner,
        cutRevision: cut,
        batch: batch.value,
      }).pipe(Effect.option)
      if (Option.isNone(inserted))
        return { inserted: anyInserted, whole: false } satisfies TaskPull
      if (inserted.value) anyInserted = true
      if (batch.value.done)
        return {
          inserted: anyInserted,
          whole: !(yield* taskHistoryMissing(
            database,
            leadOwnerId(input.owner),
            cut,
            input.taskId,
          ).pipe(Effect.orElseSucceed(() => true))),
        } satisfies TaskPull
      if (
        batch.value.nextAfterRevision === undefined ||
        batch.value.nextAfterRevision <= (afterRevision ?? 0)
      )
        return { inserted: anyInserted, whole: false } satisfies TaskPull
      afterRevision = batch.value.nextAfterRevision
    }
  })

export const runOwnerBackfill = <E, R>(input: {
  readonly owner: LeadOwner
  readonly link: LeadLink
  readonly self: string
  readonly endpoint: Option.Option<LeadChannelEndpoint["Service"]>
  readonly onComplete: Effect.Effect<void, E, R>
}) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const replica = yield* LeadReplica
    const ownerId = leadOwnerId(input.owner)
    let afterRevision: number | undefined = undefined
    for (;;) {
      const bf = yield* replica.backfillOf(input.owner)
      if (Option.isNone(bf) || bf.value.state !== "running") return
      const { cutRevision, beforeRevision } = bf.value
      const request: LeadBackfill = {
        kind: "page",
        cut: cutRevision,
        beforeRevision,
        ...(afterRevision === undefined ? {} : { afterRevision }),
        limitTasks: BACKFILL_PAGE_TASKS,
        limitBytes: BACKFILL_PAGE_BYTES,
        inlineContentBytes: LEAD_WATCH_INLINE_CONTENT_BYTES,
      }
      const batch: Option.Option<BackfillBatch> = yield* pullBackfill({
        owner: input.owner,
        link: input.link,
        self: input.self,
        request,
        endpoint: input.endpoint,
      })
      if (Option.isNone(batch)) {
        yield* Effect.sleep(BACKFILL_RETRY_WAIT)
        continue
      }
      yield* applyBackfillBatch({
        owner: input.owner,
        cutRevision,
        batch: batch.value,
      })
      if (
        batch.value.done &&
        (yield* taskHistoryMissing(database, ownerId, cutRevision))
      ) {
        yield* replica.advanceBackfill(
          input.owner,
          cutRevision,
          cutRevision + 1,
          false,
        )
        afterRevision = undefined
        yield* Effect.sleep(BACKFILL_RETRY_WAIT)
        continue
      }
      if (batch.value.nextAfterRevision !== undefined && !batch.value.done) {
        afterRevision = batch.value.nextAfterRevision
        if (batch.value.nextBeforeRevision !== null)
          yield* replica.advanceBackfill(
            input.owner,
            cutRevision,
            batch.value.nextBeforeRevision,
            false,
          )
      } else {
        afterRevision = undefined
        const nextBefore = batch.value.nextBeforeRevision ?? 0
        yield* replica.advanceBackfill(
          input.owner,
          cutRevision,
          nextBefore,
          batch.value.done,
        )
      }
      if (batch.value.done) {
        yield* notifyBackfillArrived(database, ownerId)
        yield* Effect.logInfo(
          "This computer finished backfilling its owner's historical feed.",
          {
            code: "lead_backfill_complete",
            owner: ownerId,
            cut: cutRevision,
          },
        )
        yield* input.onComplete
        return
      }
      yield* Effect.sleep(BACKFILL_PACE)
    }
  })
