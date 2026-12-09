import {
  leadOwnerId,
  type LeadCursor,
  type LeadOwner,
} from "@outer/gate/contracts/lead"
import { LeadComputerStatusValueSchema } from "@outer/gate/contracts/lead-computer-status"
import {
  LeadHistoryFrameSchema,
  type LeadHistoryRequest,
} from "@outer/gate/contracts/lead-history-channel"
import { LeadReadAnswerSchema } from "@outer/gate/contracts/lead-verbs"
import { Cause, Duration, Effect, Option, Schema } from "effect"
import type { LeadChannelEndpoint } from "#outer/lead/lead-channel-end"
import type { LeadLink } from "#outer/lead/lead-connection-dial"
import { LeadReplica } from "#outer/lead/lead-replica"
import {
  stageHistory,
  sameHistoryCursor,
} from "#outer/lead/lead-history-transfer"

const COMPUTER_STATUS_KEY = /^computer\/([^/]+)\/status$/u
const HISTORY_OPEN_WITHIN = Duration.seconds(15)
const HISTORY_FRAME_WITHIN = Duration.seconds(30)

const decodeReadAnswer = Schema.decodeUnknownOption(LeadReadAnswerSchema)
const decodeComputerStatus = Schema.decodeUnknownOption(
  LeadComputerStatusValueSchema,
)
const decodeHistoryFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadHistoryFrameSchema),
)

const peersOfferingHistory = (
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

const fetchFromPeer = (input: {
  readonly owner: LeadOwner
  readonly peer: string
  readonly before: LeadCursor
  readonly target: LeadCursor
  readonly endpoint: LeadChannelEndpoint["Service"]
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const opened = yield* input.endpoint
        .open(input.owner, { computer: input.peer, offer: "history" }, "calls")
        .pipe(Effect.timeoutOption(HISTORY_OPEN_WITHIN))
      if (Option.isNone(opened)) return false
      const channel = opened.value
      const request: LeadHistoryRequest = {
        after: input.before,
        until: input.target,
      }
      yield* channel.send(new TextEncoder().encode(JSON.stringify(request)))
      const history = yield* stageHistory(input.owner, input.target, {
        kind: "peer",
        after: input.before,
      })
      for (;;) {
        const raw = yield* channel.receive.pipe(
          Effect.timeoutOption(HISTORY_FRAME_WITHIN),
        )
        if (Option.isNone(raw) || raw.value === null) break
        const decoded = decodeHistoryFrame(new TextDecoder().decode(raw.value))
        if (Option.isNone(decoded)) return false
        const frame = decoded.value
        if (frame.kind === "refused") {
          yield* Effect.logInfo(
            "A peer could not serve earlier history for this owner.",
            {
              owner: leadOwnerId(input.owner),
              peer: input.peer,
              reason: frame.reason,
              message: frame.message,
            },
          )
          return false
        }
        if (frame.kind === "entries") {
          yield* history.append(frame.entries)
          continue
        }
        if (frame.kind === "backfill_batch") return false
        if (
          !sameHistoryCursor(frame.cursor, input.target) ||
          !(yield* channel.stillMember)
        )
          return false
        yield* history.install
        return true
      }
      return false
    }),
  ).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logInfo(
            "Fetching earlier history from another computer did not complete.",
            {
              owner: leadOwnerId(input.owner),
              peer: input.peer,
              cause: Cause.pretty(cause),
            },
          ).pipe(Effect.as(false)),
    ),
  )

export const catchUpHistoryFromPeers = (input: {
  readonly owner: LeadOwner
  readonly link: LeadLink
  readonly self: string
  readonly target: LeadCursor
  readonly endpoint: LeadChannelEndpoint["Service"]
}) =>
  Effect.gen(function* () {
    const replica = yield* LeadReplica
    const before = yield* replica.held(input.owner)
    const candidates = yield* peersOfferingHistory(input.link, input.self)
    for (const peer of candidates) {
      if (!(yield* fetchFromPeer({ ...input, peer, before }))) continue
      yield* Effect.logInfo(
        "This computer verified the complete missing history against its lead's chain digest.",
        {
          code: "lead_history_caught_up_from_peer",
          owner: leadOwnerId(input.owner),
          peer,
          fromRevision: before.revision,
          toRevision: input.target.revision,
        },
      )
      return true
    }
    return false
  })
