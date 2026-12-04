import {
  PASSWORD_REQUEST_PAYLOAD_KEY,
  PasswordRequestAnswerSchema,
  PasswordRequestSchema,
} from "@outer/gate/contracts/passwords"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import { awaitFedRecords } from "#outer/fleet/fed-records"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  PasswordVault,
  withPasswordVaultOf,
} from "#outer/passwords/vault-service"

const decodeRequest = Schema.decodeUnknownOption(PasswordRequestSchema)
const decodeAnswer = Schema.decodeUnknownOption(PasswordRequestAnswerSchema)

function savedPasswordArrives(input: {
  readonly payload: RuntimeInteractionRecord["payload"]
  readonly response: unknown
  readonly spaceId: string
  readonly answeredOn: string
}) {
  return Effect.gen(function* () {
    const request = decodeRequest(input.payload[PASSWORD_REQUEST_PAYLOAD_KEY])
    const answer = decodeAnswer(input.response)
    if (Option.isNone(request) || Option.isNone(answer)) return true
    const vault = yield* Effect.serviceOption(PasswordVault)
    if (Option.isNone(vault)) return true
    const saved = {
      spaceId: input.spaceId,
      holder: answer.value.holder,
      site: request.value.site,
      username: answer.value.username,
    }
    const before = yield* vault.value.savedHere(saved)
    if (before.held) return true
    const local = yield* (yield* LocalComputerIdentity).current()
    if (local.computerId === input.answeredOn) return true
    yield* awaitFedRecords({
      spaceId: before.spaceId,
      computerId: local.computerId,
      recordRefs: [before.recordRef],
      fromComputerIds: [input.answeredOn],
      families: ["space_law"],
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logInfo(
          "The password a person saved on another computer could not be pulled with its answer yet; the answer waits for it.",
          { cause },
        ),
      ),
    )
    return (yield* vault.value.savedHere(saved)).held
  })
}

export function answeredPasswordHere(input: {
  readonly payload: RuntimeInteractionRecord["payload"]
  readonly response: unknown
  readonly spaceId: string
  readonly answeredOn: string
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    return yield* savedPasswordArrives(input).pipe(
      withPasswordVaultOf(database),
      Effect.catchCause((cause) =>
        Effect.logInfo(
          "Whether an answered password is on this computer could not be read; the answer is taken as it is.",
          { cause },
        ).pipe(Effect.as(true)),
      ),
    )
  })
}
