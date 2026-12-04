import { personRef } from "@outer/gate/contracts/context-identity"
import { PLUGIN_ACCOUNT_LEND_COMMAND } from "@outer/gate/contracts/journal-command"
import {
  PLUGIN_ACCOUNT_LEND_COMMAND_SCHEMA_VERSION,
  PluginAccountLendCommandSchema,
  PluginAccountResultSchema,
} from "@outer/gate/contracts/journal-command-kinds"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Result, Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { asCommandPayload } from "#outer/fleet/computer-command-contract"
import { withdrawOutboxCommand } from "#outer/journal/command-outbox"
import {
  deliverPersonCommands,
  queuePersonCommand,
  readPersonCommandDecision,
} from "#outer/journal/person-command"
import {
  OuterComputerPairingRepository,
  pairedComputerName,
} from "#outer/computers/pairing-repository"
import {
  accountComputers,
  openSealedForThisComputer,
  PluginAccountCopyError,
} from "#outer/plugins/account-sealing"
import type { LentAccess } from "#outer/plugins/lent-access"
import * as Crypto from "@outer/utils/crypto"

export const LEND_KEY_DERIVATION_INFO = new TextEncoder().encode(
  "outer.plugin-account-lend.v1",
)

export const LentAccessSchema = Schema.Struct({
  access: Schema.NonEmptyString,
  expires: Schema.optional(Schema.Number),
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
})

const decodeLent = Schema.decodeUnknownEffect(
  Schema.fromJsonString(LentAccessSchema),
)
const decodeResult = Schema.decodeUnknownEffect(PluginAccountResultSchema)
const decodeLendCommand = Schema.decodeUnknownEffect(
  PluginAccountLendCommandSchema,
  { onExcessProperty: "error" },
)

function lendAddress(command: { readonly payload: unknown }) {
  return decodeLendCommand(command.payload).pipe(
    Effect.map((payload) => ({
      person: payload.person,
      holder: payload.holder,
    })),
  )
}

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
    const commandId = `${PLUGIN_ACCOUNT_LEND_COMMAND}:${pair.pairId}:${input.accountId}:${input.version}:${yield* (yield* Crypto.Crypto).randomUUIDv4}`
    yield* queuePersonCommand({
      person,
      kind: PLUGIN_ACCOUNT_LEND_COMMAND,
      commandId,
      target: pair.peer.computerId,
      payload: yield* asCommandPayload(PluginAccountLendCommandSchema, {
        schemaVersion: PLUGIN_ACCOUNT_LEND_COMMAND_SCHEMA_VERSION,
        commandId,
        person,
        holder: { computerId: pair.peer.computerId },
        pairId: pair.pairId,
        accountId: input.accountId,
        version: input.version,
        rejected:
          input.rejectedAccess === null
            ? null
            : yield* sha256Hex([input.rejectedAccess]),
      }),
    })
    const delivery = yield* deliverPersonCommands({
      kind: PLUGIN_ACCOUNT_LEND_COMMAND,
      commandId,
      address: lendAddress,
    }).pipe(Effect.result)
    const decided = yield* readPersonCommandDecision({ person, commandId })
    if (Option.isNone(decided)) {
      yield* withdrawOutboxCommand(yield* SqliteGatewayDatabase, commandId)
      return yield* new PluginAccountCopyError({
        message: `${keeper} keeps this sign-in and did not answer, so this computer cannot use it until ${keeper} is reachable.`,
        cause: Result.isFailure(delivery) ? delivery.failure : undefined,
      })
    }
    const result = yield* decodeResult(decided.value)
    if (result.kind === "refused")
      return yield* new PluginAccountCopyError({
        message: `${keeper} did not lend this sign-in: ${result.message}`,
      })
    if (result.kind !== "lent")
      return yield* new PluginAccountCopyError({
        message: `${keeper} answered without lending this sign-in.`,
      })
    const lent = yield* decodeLent(
      yield* openSealedForThisComputer({
        sealed: result.sealed,
        commandId,
        person,
        accountId: input.accountId,
        info: LEND_KEY_DERIVATION_INFO,
      }),
    )
    const access: LentAccess = { type: "oauth", ...lent }
    return access
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof PluginAccountCopyError
        ? cause
        : new PluginAccountCopyError({
            message: "The lent sign-in could not be read on this computer.",
            cause,
          }),
    ),
  )
}
