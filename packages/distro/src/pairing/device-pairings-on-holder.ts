import { personRef } from "@outer/gate/contracts/context-identity"
import {
  DEVICE_PAIRING_PEER_PATH,
  DEVICE_PAIRING_PEER_SCHEMA_VERSION,
  type DevicePairingCreated,
  type DevicePairingKind,
  type DevicePairingPeerReply,
  type DevicePairingPeerRequest,
  DevicePairingPeerRequestSchema,
  type DevicePairingState,
} from "@outer/gate/contracts/device-pairing"
import { Data, Effect, Option, Schema } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import {
  askComputer,
  ComputerPeerRequestError,
} from "#outer/fleet/computer-peer-request"
import { taskSeatRoute } from "#outer/journal/person-command"
import {
  createDevicePairing,
  devicePairingState,
  managedDevicePairingDenial,
} from "#outer/pairing/device-pairings"
import { readInteractionToAnswer } from "#outer/runtime/interaction-read-authority"

const PEER_DEADLINE = "15 seconds"

export class DevicePairingElsewhereRefused extends Data.TaggedError(
  "DevicePairingElsewhereRefused",
)<{
  readonly message: string
}> {}

type PairedComputer = {
  readonly computerId: string
  readonly name: string
}

function pairedComputerOfPerson(input: {
  readonly personId: string
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    const pair =
      (yield* (yield* OuterComputerPairingRepository).listActivePairedComputers(
        { personId: input.personId },
      )).find(
        (candidate) =>
          candidate.peer.computerId === input.computerId &&
          candidate.status === "active" &&
          candidate.revokedAt === null,
      )
    return pair === undefined
      ? Option.none<PairedComputer>()
      : Option.some({
          computerId: pair.peer.computerId,
          name: pair.peer.displayName,
        })
  })
}

function cardHolder(input: {
  readonly personId: string
  readonly interactionRequestId: string
}) {
  return Effect.gen(function* () {
    const answerable = yield* readInteractionToAnswer({
      viewer: personRef(input.personId),
      requestId: input.interactionRequestId,
    }).pipe(Effect.orElseSucceed(() => null))
    if (answerable === null) return Option.none<string>()
    const route = yield* taskSeatRoute({
      taskId: answerable.view.taskId,
      spaceId: answerable.view.spaceId,
    })
    return route.kind === "remote"
      ? Option.some(route.computer.computerId)
      : Option.none<string>()
  })
}

function askHolder(input: {
  readonly personId: string
  readonly computer: PairedComputer
  readonly action: DevicePairingPeerRequest["action"]
}) {
  return Effect.gen(function* () {
    const person = personRef(input.personId)
    const body = JSON.stringify(
      yield* Schema.encodeEffect(DevicePairingPeerRequestSchema)({
        schemaVersion: DEVICE_PAIRING_PEER_SCHEMA_VERSION,
        person,
        action: input.action,
      }),
    )
    return yield* askComputer({
      person,
      computerId: input.computer.computerId,
      computerName: input.computer.name,
      path: DEVICE_PAIRING_PEER_PATH,
      body,
      request: "device-pairing.request",
      reply: "device-pairing.reply",
      timeout: PEER_DEADLINE,
    })
  }).pipe(
    Effect.mapError(
      (cause) =>
        new DevicePairingElsewhereRefused({
          message:
            cause instanceof ComputerPeerRequestError &&
            cause.callUnknown === true
              ? `Update Outer on ${input.computer.name}: it cannot make a code for this card yet.`
              : `${input.computer.name} could not be asked for the code: ${cause.message}`,
        }),
    ),
  )
}

function madeOnHolder(input: {
  readonly personId: string
  readonly kind: DevicePairingKind
  readonly computer: PairedComputer
}) {
  return Effect.gen(function* () {
    const reply = yield* askHolder({
      personId: input.personId,
      computer: input.computer,
      action: { kind: "create", pairingKind: input.kind },
    })
    if (reply.kind === "created") return reply.pairing
    return yield* new DevicePairingElsewhereRefused({
      message:
        reply.kind === "refused"
          ? `${input.computer.name} did not make the code: ${reply.message}`
          : `${input.computer.name} did not make the code.`,
    })
  })
}

export function makeDevicePairingForCard(input: {
  readonly personId: string
  readonly kind: DevicePairingKind
  readonly interactionRequestId: string | undefined
}) {
  return Effect.gen(function* () {
    const local = () =>
      createDevicePairing({ personId: input.personId, kind: input.kind })
    if (input.interactionRequestId === undefined) return yield* local()
    const holderId = yield* cardHolder({
      personId: input.personId,
      interactionRequestId: input.interactionRequestId,
    })
    if (Option.isNone(holderId)) return yield* local()
    const holder = yield* pairedComputerOfPerson({
      personId: input.personId,
      computerId: holderId.value,
    })
    if (Option.isNone(holder)) return yield* local()
    const made = yield* madeOnHolder({
      personId: input.personId,
      kind: input.kind,
      computer: holder.value,
    }).pipe(Effect.result)
    if (made._tag === "Success")
      return {
        ...made.success,
        computer: holder.value,
      } satisfies DevicePairingCreated
    yield* Effect.logWarning(
      "The computer holding a Connect a device card did not make its code, so this computer made it.",
      { computerId: holder.value.computerId, reason: made.failure.message },
    )
    return {
      ...(yield* local()),
      madeHere: `${made.failure.message} This computer made the code instead, so connect to this computer.`,
    } satisfies DevicePairingCreated
  })
}

export function readDevicePairing(input: {
  readonly personId: string
  readonly pairingId: string
  readonly computerId: string | null
}) {
  return Effect.gen(function* () {
    const localId = (yield* (yield* LocalComputerIdentity).current()).computerId
    if (input.computerId === null || input.computerId === localId)
      return yield* devicePairingState(input)
    const computer = yield* pairedComputerOfPerson({
      personId: input.personId,
      computerId: input.computerId,
    })
    if (Option.isNone(computer))
      return yield* new DevicePairingElsewhereRefused({
        message: "That computer is not one of your computers.",
      })
    const reply = yield* askHolder({
      personId: input.personId,
      computer: computer.value,
      action: { kind: "read", pairingId: input.pairingId },
    })
    if (reply.kind === "state") return Option.some(reply.state)
    if (reply.kind === "refused")
      return yield* new DevicePairingElsewhereRefused({
        message: reply.message,
      })
    return Option.none<DevicePairingState>()
  })
}

const refusedWith = (message: string): DevicePairingPeerReply => ({
  kind: "refused",
  message,
})

export function answerDevicePairingPeer(input: {
  readonly askingPersonId: string
  readonly askingComputerId: string
  readonly request: DevicePairingPeerRequest
}) {
  return Effect.gen(function* () {
    const { request } = input
    if (request.person.contextIdentityId !== input.askingPersonId)
      return refusedWith(
        "A computer makes and reads codes only for its own person.",
      )
    const personId = input.askingPersonId
    if (request.action.kind === "read") {
      const state = yield* devicePairingState({
        personId,
        pairingId: request.action.pairingId,
      })
      return Option.isSome(state)
        ? ({
            kind: "state",
            state: state.value,
          } satisfies DevicePairingPeerReply)
        : ({ kind: "not-found" } satisfies DevicePairingPeerReply)
    }
    const denied = yield* managedDevicePairingDenial({
      personId,
      kind: request.action.pairingKind,
    })
    if (denied !== undefined) return refusedWith(denied)
    const pairing = yield* createDevicePairing({
      personId,
      kind: request.action.pairingKind,
    })
    yield* Effect.logInfo(
      "Another computer of the person asked this computer to make a device pairing code for a card whose Task it holds.",
      { computerId: input.askingComputerId, kind: pairing.kind },
    )
    return { kind: "created", pairing } satisfies DevicePairingPeerReply
  })
}
