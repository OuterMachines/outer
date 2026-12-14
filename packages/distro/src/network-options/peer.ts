import { personRef } from "@outer/gate/contracts/context-identity"
import {
  NETWORK_OPTIONS_SCHEMA_VERSION,
  type NetworkOptionChange,
  type NetworkOptionsPeerReply,
  type NetworkOptionsPeerRequest,
} from "@outer/gate/contracts/network-option"
import { Clock, Duration, Effect, Schedule } from "effect"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  changeNetworkOption,
  networkOptionsView,
  NetworkOptionsRefused,
} from "#outer/network-options/service"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

const PEER_DEADLINE = Duration.seconds(30)
const READ_RETRY_INTERVAL = Duration.millis(250)
const READ_RETRIES = 16

const refuse = (message: string) => new NetworkOptionsRefused({ message })

type Asked = {
  readonly optionId: string
  readonly change: NetworkOptionChange
}

const localComputerId = Effect.gen(function* () {
  return (yield* (yield* LocalComputerIdentity).current()).computerId
})

function askPairedComputer(input: {
  readonly personId: string
  readonly computerId: string
  readonly asked: Asked | null
}) {
  return Effect.gen(function* () {
    const pair =
      (yield* (yield* OuterComputerPairingRepository).listActivePairedComputers(
        {
          personId: input.personId,
        },
      )).find((candidate) => candidate.peer.computerId === input.computerId)
    if (pair === undefined)
      return yield* refuse("That computer is not one of your computers.")
    const name = pair.peer.displayName
    const retryUntil =
      (yield* Clock.currentTimeMillis) +
      READ_RETRIES * Duration.toMillis(READ_RETRY_INTERVAL)
    const reply = yield* askComputerService({
      personId: input.personId,
      computerId: input.computerId,
      computerName: name,
      service: "network-options",
      name: "network-options.request",
      value: {
        schemaVersion: NETWORK_OPTIONS_SCHEMA_VERSION,
        person: personRef(input.personId),
        optionId: input.asked?.optionId ?? null,
        change: input.asked?.change ?? null,
      },
      within: PEER_DEADLINE,
      what:
        input.asked === null
          ? "Showing network options"
          : "Changing a network option",
      cannot:
        input.asked === null
          ? "show its network options"
          : "change its network options",
      changes: input.asked !== null,
    }).pipe(
      Effect.retry({
        while: (cause) =>
          input.asked === null &&
          (cause.reconnecting === true || cause.reached === "unknown") &&
          Effect.map(Clock.currentTimeMillis, (now) => now < retryUntil),
        schedule: Schedule.spaced(READ_RETRY_INTERVAL),
        times: READ_RETRIES,
      }),
      Effect.mapError((cause) => refuse(cause.message)),
    )
    if (reply.kind === "refused") return yield* refuse(reply.message)
    if (reply.view.computer.computerId !== input.computerId)
      return yield* refuse(
        `${name} answered for another computer, so its network options are not shown.`,
      )
    return reply.view
  })
}

export function networkOptionsOfComputer(input: {
  readonly personId: string
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    if (input.computerId === (yield* localComputerId))
      return yield* networkOptionsView(input)
    return yield* askPairedComputer({ ...input, asked: null })
  })
}

export function changeNetworkOptionOfComputer(input: {
  readonly personId: string
  readonly computerId: string
  readonly optionId: string
  readonly change: NetworkOptionChange
}) {
  return Effect.gen(function* () {
    if (input.computerId === (yield* localComputerId))
      return yield* changeNetworkOption(input)
    return yield* askPairedComputer({
      personId: input.personId,
      computerId: input.computerId,
      asked: { optionId: input.optionId, change: input.change },
    })
  })
}

const refusedWith = (message: string): NetworkOptionsPeerReply => ({
  kind: "refused",
  message,
})

export function answerNetworkOptions(input: {
  readonly askingPersonId: string
  readonly request: NetworkOptionsPeerRequest
}) {
  return Effect.gen(function* () {
    const { request } = input
    if (request.person.contextIdentityId !== input.askingPersonId)
      return refusedWith(
        "A computer asks only for its own person's network options.",
      )
    const computerId = yield* localComputerId
    const personId = input.askingPersonId
    const answer =
      request.optionId === null && request.change === null
        ? networkOptionsView({ personId, computerId })
        : request.optionId !== null && request.change !== null
          ? changeNetworkOption({
              personId,
              computerId,
              optionId: request.optionId,
              change: request.change,
            })
          : Effect.fail(
              refuse("A change names its option, and a read names neither."),
            )
    return yield* answer.pipe(
      Effect.map(
        (view): NetworkOptionsPeerReply => ({ kind: "answered", view }),
      ),
      Effect.catchTag("NetworkOptionsRefused", (cause) =>
        Effect.succeed(refusedWith(cause.message)),
      ),
    )
  })
}
