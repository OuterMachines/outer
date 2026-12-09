import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { PLACE_PROVISION_COMMAND } from "@outer/gate/contracts/journal-command"
import {
  type PlaceProvisionCommand,
  PlaceProvisionCommandSchema,
  type PlaceProvisionResult,
  PlaceProvisionResultSchema,
  PLACE_PROVISION_COMMAND_SCHEMA_VERSION,
} from "@outer/gate/contracts/journal-command-kinds"
import type { ComputerIdentityRef } from "@outer/gate/contracts/computer-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Clock, Data, Effect, Option, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { withoutSqliteTransaction } from "#outer/database/sqlite-transaction"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import {
  type JournalCommandReceiveInput,
  JournalCommandRelayError,
} from "#outer/fleet/journal-command-relay"
import { asCommandPayload } from "#outer/fleet/computer-command-contract"
import { personCommandRequestedKind } from "#outer/journal/command-kinds"
import {
  deliverPersonCommands,
  queuePersonCommand,
} from "#outer/journal/person-command"
import { pairedComputerOf } from "#outer/fleet/computer-peer-request"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

export class PlaceProvisionCommandError extends Data.TaggedError(
  "PlaceProvisionCommandError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

const decodeCommand = Schema.decodeUnknownEffect(PlaceProvisionCommandSchema, {
  onExcessProperty: "error",
})

function queuePlaceProvision(input: {
  readonly person: ContextIdentityRef
  readonly holder: ComputerIdentityRef
  readonly placeId: string
  readonly action: PlaceProvisionCommand["action"]
}) {
  return Effect.gen(function* () {
    const askedAt = yield* Clock.currentTimeMillis
    const digest = yield* durableIdentityDigest("outer.place-provision.v1", [
      canonicalJson({
        person: input.person,
        holder: input.holder,
        placeId: input.placeId,
        action: input.action,
        askedAt,
      }),
    ])
    const commandId = `${PLACE_PROVISION_COMMAND}:sha256:${digest}`
    yield* queuePersonCommand({
      person: input.person,
      kind: PLACE_PROVISION_COMMAND,
      commandId,
      target: input.holder.computerId,
      payload: yield* asCommandPayload(PlaceProvisionCommandSchema, {
        schemaVersion: PLACE_PROVISION_COMMAND_SCHEMA_VERSION,
        commandId,
        person: input.person,
        holder: input.holder,
        placeId: input.placeId,
        action: input.action,
      }),
    })
    return commandId
  })
}

export function deliverPlaceProvisions(commandId?: string) {
  return deliverPersonCommands({
    kind: PLACE_PROVISION_COMMAND,
    ...(commandId === undefined ? {} : { commandId }),
    address: (command) =>
      decodeCommand(command.payload).pipe(
        Effect.flatMap((payload) =>
          payload.commandId === command.commandId &&
          payload.holder.computerId === command.target
            ? Effect.succeed({ person: payload.person, holder: payload.holder })
            : Effect.fail(
                new PlaceProvisionCommandError({
                  message:
                    "The queued place setup changed the computer it names.",
                }),
              ),
        ),
      ),
  })
}

export function provisionOnComputer(input: {
  readonly person: ContextIdentityRef
  readonly holder: ComputerIdentityRef
  readonly placeId: string
  readonly action: PlaceProvisionCommand["action"]
}) {
  return Effect.gen(function* () {
    const commandId = yield* queuePlaceProvision(input)
    yield* deliverPlaceProvisions(commandId).pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "The place's setup is recorded and awaits the computer that hosts it.",
          { commandId, cause },
        ),
      ),
      Effect.forkDetach,
    )
    return commandId
  }).pipe(
    Effect.mapError(
      (cause) =>
        new PlaceProvisionCommandError({
          message:
            "The place's setup could not be sent to the computer that hosts it.",
          cause,
        }),
    ),
  )
}

function encodeResult(result: PlaceProvisionResult) {
  return asCommandPayload(PlaceProvisionResultSchema, result).pipe(
    Effect.map((encoded) => ({ result: encoded })),
  )
}

export function receivePlaceProvision(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* decodeCommand(input.command.payload)
    const local = yield* (yield* LocalComputerIdentity).current()
    if (
      input.sourceEntry.kind !== personCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.holder.computerId ||
      input.target.subject !== payload.holder.computerId ||
      input.target.spaceId !== null ||
      input.target.computer.computerId !== payload.holder.computerId ||
      payload.holder.computerId !== local.computerId
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The place setup changed its signed source entry or the computer it names.",
      })
    const attachments = yield* SpacePlaceAttachments
    const owner = yield* attachments.hostOwner
    const paired = yield* pairedComputerOf({
      personId: payload.person.contextIdentityId,
      computerId: input.sourceComputer.computerId,
    })
    if (
      owner === null ||
      !ownerPrincipalRefsEqual(owner, payload.person) ||
      !ownerPrincipalRefsEqual(payload.person, input.sourceOwner) ||
      !ownerPrincipalRefsEqual(payload.person, input.target.owner) ||
      Option.isNone(paired)
    )
      return yield* encodeResult({
        kind: "refused",
        message:
          "Only the person whose computer this is sets up its places, from their own computers.",
      })
    const provisioners = yield* attachments.provisioning.provisioners
    if (
      !provisioners.some(
        (provisioner) => provisioner.place.placeId === payload.placeId,
      )
    )
      return yield* encodeResult({
        kind: "refused",
        message: `This computer does not set up the ${payload.placeId} place.`,
      })
    const denied = yield* attachments.managedDenial({
      placeId: payload.placeId,
    })
    if (denied !== undefined)
      return yield* encodeResult({ kind: "refused", message: denied })
    if (payload.action === "restart" && !(yield* input.beginMutation))
      return yield* encodeResult({
        kind: "refused",
        message:
          "The computer setting up this place stopped before recording the result. Check the place before asking again.",
      })
    const context = withoutSqliteTransaction(
      yield* Effect.context(),
      yield* SqliteGatewayDatabase,
    )
    yield* (
      payload.action === "restart"
        ? attachments.provisioning.restart(payload.placeId)
        : attachments.provisioning.ensure(payload.placeId)
    ).pipe(Effect.provide(context))
    return yield* encodeResult({ kind: "accepted" })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message: "This computer could not take the place's setup yet.",
            cause,
          }),
    ),
  )
}
