import { personRef } from "@outer/gate/contracts/context-identity"
import { Clock, Duration, Effect, Schema } from "effect"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { ComputerAway } from "#outer/lead/computer-away"
import {
  LEND_ANSWER_WAIT_MILLIS,
  LendAnsweredSchema,
  lendAnsweredKind,
  lendAskedKind,
  rejectedAccessDigest,
} from "#outer/plugins/account-lend-kinds"
import {
  accountComputers,
  commitLendRecord,
  lendRecordsOf,
  openLentAccess,
  PluginAccountCopyError,
} from "#outer/plugins/account-sealing"
import type { LentAccess } from "#outer/plugins/lent-access"
import * as Crypto from "@outer/utils/crypto"

const LEND_ANSWER_POLL = Duration.millis(200)
const HEARD_KEEPER_ANSWERS_WITHIN_MILLIS = 15_000

export const LentAccessSchema = Schema.Struct({
  access: Schema.NonEmptyString,
  expires: Schema.optional(Schema.Number),
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
})

const decodeLent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LentAccessSchema),
)
const decodeAnswered = Schema.decodeUnknownEffect(LendAnsweredSchema)

const keeperAway = (keeper: string) =>
  new PluginAccountCopyError({
    message: `${keeper} keeps this sign-in and is away, so this computer cannot use it until ${keeper} is back.`,
  })

const keeperGone = (keeper: string) =>
  new PluginAccountCopyError({
    message: `${keeper} keeps this sign-in and did not answer, so this computer cannot use it until ${keeper} is reachable.`,
  })

const leadLost = (keeper: string) =>
  new PluginAccountCopyError({
    message: `This computer cannot reach its lead, so it cannot ask ${keeper} for this sign-in now.`,
  })

const keeperReachable = (keeper: string, computerId: string) =>
  Effect.gen(function* () {
    const judged = yield* (yield* ComputerAway).judged(computerId)
    if (judged.leadLost) return yield* leadLost(keeper)
    if (judged.away) return yield* keeperAway(keeper)
    return judged
  })

export function borrowLentAccess(input: {
  readonly personId: string
  readonly accountId: string
  readonly version: number
  readonly lentBy: string
  readonly rejectedAccess: string | null
}) {
  return Effect.gen(function* () {
    const person = personRef(input.personId)
    const keeper = yield* pairedComputerName(
      yield* OuterComputerPairingRepository,
      input.lentBy,
    )
    const pair = (yield* accountComputers(input.personId)).find(
      (candidate) => candidate.peer.computerId === input.lentBy,
    )
    if (pair === undefined)
      return yield* new PluginAccountCopyError({
        message: `${keeper} kept this sign-in and is no longer one of your computers. Sign in again on this one.`,
      })
    const until = (yield* Clock.currentTimeMillis) + LEND_ANSWER_WAIT_MILLIS
    let judged = yield* keeperReachable(keeper, input.lentBy)
    const borrower = yield* (yield* LocalComputerIdentity).current()
    const askId = `lend:${yield* (yield* Crypto.Crypto).randomUUIDv4}`
    yield* commitLendRecord({
      kind: lendAskedKind,
      person,
      subject: askId,
      idempotencyKey: askId,
      value: {
        askId,
        accountId: input.accountId,
        version: input.version,
        keeper: { computerId: input.lentBy },
        borrower,
        rejected:
          input.rejectedAccess === null
            ? null
            : yield* rejectedAccessDigest(input.rejectedAccess),
      },
    })
    yield* Effect.logInfo(
      "This computer asked the computer that keeps a sign-in to lend it fresh access.",
      {
        code: "plugin_account_borrow_asked",
        askId,
        keeper: input.lentBy,
      },
    )
    let readySince: number | null = null
    for (;;) {
      const answered = (yield* lendRecordsOf({
        person,
        askId,
        kind: lendAnsweredKind.kind,
      })).find((entry) => entry.writtenBy.computer.computerId === input.lentBy)
      if (answered !== undefined) {
        const { answer } = yield* decodeAnswered(answered.value)
        if (answer.kind === "refused")
          return yield* new PluginAccountCopyError({
            message: `${keeper} did not lend this sign-in: ${answer.message}`,
          })
        const lent = yield* decodeLent(
          yield* openLentAccess({
            askId,
            person,
            accountId: input.accountId,
            parameters: answer.parameters,
            ciphertext: answer.ciphertext,
          }),
        )
        const access: LentAccess = { type: "oauth", ...lent }
        yield* Effect.logInfo(
          "This computer opened fresh access to a sign-in another of the person's computers lent it.",
          {
            code: "plugin_account_borrowed",
            askId,
            keeper: input.lentBy,
          },
        )
        return access
      }
      const now = yield* Clock.currentTimeMillis
      if (now >= until)
        return yield* judged.leadComing ? leadLost(keeper) : keeperGone(keeper)
      judged = yield* keeperReachable(keeper, input.lentBy)
      const numbered =
        judged.heard &&
        judged.ready &&
        (yield* lendRecordsOf({
          person,
          askId,
          kind: lendAskedKind.kind,
        })).some((entry) => entry.revision !== null)
      readySince = numbered ? (readySince ?? now) : null
      if (
        readySince !== null &&
        now - readySince >= HEARD_KEEPER_ANSWERS_WITHIN_MILLIS
      )
        return yield* keeperGone(keeper)
      yield* Effect.sleep(LEND_ANSWER_POLL)
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PluginAccountCopyError
        ? cause
        : new PluginAccountCopyError({
            message: "The lent sign-in could not be read on this computer.",
            cause,
          }),
    ),
    Effect.tapError((failure) =>
      Effect.logWarning(
        "This computer could not borrow fresh access to a sign-in another of the person's computers keeps.",
        {
          code: "plugin_account_borrow_failed",
          keeper: input.lentBy,
          reason: failure.message,
        },
      ),
    ),
  )
}
