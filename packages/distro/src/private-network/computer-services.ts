import net from "node:net"
import type { Duplex } from "node:stream"
import {
  COMPUTER_SERVICE_STREAM_PATH,
  outerComputerDestination,
} from "@outer/gate/contracts/private-network"
import type { SpaceComputerPorts } from "@outer/gate/contracts/space-rules"
import { PrivateNetworkError } from "@outer/services/private-network"
import { personRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Context, Effect, Layer, Option } from "effect"
import {
  gatewayListenerPorts,
  gatewayPortRefusal,
} from "#outer/egress/gateway-own-api-route"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { personComputers } from "#outer/private-network/computer-names"
import type { NamedComputerService } from "#outer/private-network/service-forwarders"
import {
  heardPeerProtocol,
  peerGapSentence,
  peerHeard,
  peerProtocolHeaders,
  peerProtocolInUse,
} from "#outer/fleet/peer-protocol"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import {
  placeError,
  type PlaceError,
  type PlacePortDialed,
} from "@outer/services/place"
import { openPlacePortStream } from "#outer/private-network/port-stream"
import {
  computerServiceUnreachable,
  openComputerServiceStream,
} from "#outer/private-network/computer-stream"
import { PeerDial } from "#outer/fleet/peer-dial"
import { ownedSpaceIds } from "#outer/spaces/repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"

const LOOPBACK_ADDRESSES = ["127.0.0.1", "::1"] as const

type ComputerServicesApi = {
  readonly personNames: (personId: string) => Effect.Effect<
    ReadonlyArray<{
      readonly label: string
      readonly ports: ReadonlyArray<number>
    }>
  >
  readonly reachAsPerson: (input: {
    readonly personId: string
    readonly hostname: string
    readonly port: number
  }) => Effect.Effect<Duplex, PrivateNetworkError>
  readonly named: (
    spaceId: string,
  ) => Effect.Effect<ReadonlyArray<NamedComputerService>>
  readonly route: (input: {
    readonly spaceId: string
    readonly taskId: string
    readonly hostname: string
    readonly port: number
    readonly reserve?: () => boolean
  }) => Effect.Effect<Option.Option<Duplex>, PrivateNetworkError>
  readonly placePort: (input: {
    readonly computerId: string
    readonly spaceId: string
    readonly taskId: string
    readonly placeId: string
    readonly port: number
  }) => Effect.Effect<PlacePortDialed, PlaceError>
}

export class ComputerServices extends Context.Service<
  ComputerServices,
  ComputerServicesApi
>()("@outer/distro/ComputerServices") {}

const refused = (message: string) =>
  new PrivateNetworkError({ code: "destination", message })

export const notListedRefusal = (hostname: string, port: number) =>
  `Port ${port} on ${hostname} is not one of this Space's computer services. Only the computer's owner can list it, in privateNetwork.computers of the Space's space.json.`

export const listsPort = (
  computers: ReadonlyArray<SpaceComputerPorts>,
  computer: string,
  port: number,
) =>
  computers.some(
    (listed) => listed.computer === computer && listed.ports.includes(port),
  )

const dialOnce = (input: {
  readonly hostname: string
  readonly port: number
  readonly address: string
}) =>
  Effect.callback<Duplex, PrivateNetworkError>((resume) => {
    const socket = net.connect({ host: input.address, port: input.port })
    socket.once("connect", () => resume(Effect.succeed(socket)))
    socket.once("error", () => {
      socket.destroy()
      resume(
        Effect.fail(
          new PrivateNetworkError({
            code: "transport",
            message: `Nothing answers on port ${input.port} of ${input.hostname}.`,
          }),
        ),
      )
    })
    return Effect.sync(() => socket.destroy())
  })

export const dialLoopbackService = (hostname: string, port: number) =>
  dialOnce({ hostname, port, address: LOOPBACK_ADDRESSES[0] }).pipe(
    Effect.catch(() =>
      dialOnce({ hostname, port, address: LOOPBACK_ADDRESSES[1] }),
    ),
  )

type Destination = Exclude<ReturnType<typeof outerComputerDestination>, null>

const covers = (input: {
  readonly computers: ReadonlyArray<SpaceComputerPorts>
  readonly label: string
  readonly port: number
  readonly computerNamed: (label: string) => string | undefined
}) =>
  input.computers.some((computer) =>
    Object.hasOwn(computer.names ?? {}, input.label)
      ? computer.names?.[input.label] === input.port
      : computer.computer === input.computerNamed(input.label) &&
        computer.ports.includes(input.port),
  )

export const computerServicesLayer = Layer.effect(
  ComputerServices,
  Effect.gen(function* () {
    const rules = yield* SpaceRulesStore
    const computerKey = yield* ComputerKeyService
    const database = yield* SqliteGatewayDatabase
    const peerDial = yield* PeerDial
    const ourComputers = personComputers.pipe(
      Effect.provideService(
        LocalComputerIdentity,
        yield* LocalComputerIdentity,
      ),
      Effect.provideService(
        OuterComputerPairingRepository,
        yield* OuterComputerPairingRepository,
      ),
      Effect.mapError(() =>
        refused(
          "This computer's name and its paired computers could not be read.",
        ),
      ),
    )
    const listed = (spaceId: string) =>
      rules.current(spaceId).pipe(
        Effect.map((view) => view.file.privateNetwork?.computers ?? []),
        Effect.orElseSucceed((): ReadonlyArray<SpaceComputerPorts> => []),
      )
    const ownedSpaces = (personId: string) =>
      ownedSpaceIds(database.db, personRef(personId)).pipe(
        Effect.map((ids) => ids.toSorted()),
        Effect.orElseSucceed((): ReadonlyArray<string> => []),
      )
    const reachIn = (input: {
      readonly spaceId: string
      readonly taskId: string | undefined
      readonly hostname: string
      readonly port: number
      readonly destination: Destination
      readonly reserve: (() => boolean) | undefined
    }) =>
      Effect.gen(function* () {
        const { hostname, port, destination } = input
        const { here, paired, computers: people } = yield* ourComputers
        const computers = yield* listed(input.spaceId)
        const nameOf = (computer: string) =>
          people.find((listed) => listed.computerId === computer)?.name ??
          computer
        const target = yield* Effect.gen(function* () {
          if (destination.kind === "this_computer") return here.computerId
          const service = computers.find((computer) =>
            Object.hasOwn(computer.names ?? {}, destination.label),
          )
          if (service !== undefined) {
            const named = service.names?.[destination.label]
            if (named !== port)
              return yield* Effect.fail(
                refused(
                  `${destination.label}.outer is port ${named} on ${nameOf(service.computer)}; reach it at ${destination.label}.outer:${named}.`,
                ),
              )
            return service.computer
          }
          const computer = people.find(
            (candidate) => candidate.outerName === destination.label,
          )
          if (computer === undefined)
            return yield* Effect.fail(
              refused(
                `${hostname} is neither one of your computers nor a service this Space names.`,
              ),
            )
          return computer.computerId
        })
        if (
          target === here.computerId &&
          (yield* gatewayListenerPorts).includes(port)
        )
          return yield* Effect.fail(refused(gatewayPortRefusal(port)))
        if (!listsPort(computers, target, port))
          return yield* Effect.fail(refused(notListedRefusal(hostname, port)))
        if (input.reserve !== undefined && !input.reserve())
          return yield* Effect.fail(
            refused("The private connection limit was reached."),
          )
        if (target === here.computerId)
          return yield* dialLoopbackService(hostname, port)
        const pair = paired.find(
          (candidate) => candidate.peer.computerId === target,
        )
        if (pair === undefined || !peerDial.known(pair))
          return yield* Effect.fail(
            new PrivateNetworkError({
              code: "transport",
              message: `${hostname} is on a computer this computer is not paired with, so Outer cannot reach it from here.`,
            }),
          )
        const authorization = yield* computerKey.authorization(pair).pipe(
          Effect.mapError(
            () =>
              new PrivateNetworkError({
                code: "transport",
                message: `This computer could not sign its request to ${pair.peer.displayName} for ${hostname}.`,
              }),
          ),
        )
        const open = (agreed: number) =>
          peerDial.attempt(pair, (target) =>
            openComputerServiceStream({
              target,
              authorization,
              protocol: peerProtocolHeaders(agreed),
              hostname,
              computer: pair.peer.displayName,
              space: input.spaceId,
              ...(input.taskId === undefined ? {} : { task: input.taskId }),
              port,
            }),
          )
        const asked = peerProtocolInUse(database, pair.peer.computerId)
        return yield* open(asked).pipe(
          Effect.catchTag("ComputerServiceProtocolRefused", (refused) =>
            Effect.gen(function* () {
              const answer = yield* HttpClient.HttpClient.pipe(
                Effect.flatMap((http) =>
                  peerDial.execute(
                    http,
                    pair,
                    HttpClientRequest.get(COMPUTER_SERVICE_STREAM_PATH, {
                      headers: {
                        ...peerProtocolHeaders(asked),
                        authorization,
                      },
                    }),
                    { eachRouteWithin: "5 seconds" },
                  ),
                ),
                Effect.provide(FetchHttpClient.layer),
                Effect.option,
              )
              if (Option.isSome(answer))
                yield* heardPeerProtocol({
                  database,
                  peerComputerId: pair.peer.computerId,
                  status: answer.value.status,
                  headers: answer.value.headers,
                  body: answer.value.text,
                }).pipe(Effect.ignore)
              const shared = peerProtocolInUse(database, pair.peer.computerId)
              return yield* shared === asked ||
              !peerHeard(database, pair.peer.computerId)
                ? Effect.fail(
                    computerServiceUnreachable(
                      refused.hostname,
                      refused.computer,
                    ),
                  )
                : open(shared)
            }),
          ),
          Effect.catchTag("PeerUnreachable", () =>
            Effect.fail(
              computerServiceUnreachable(hostname, pair.peer.displayName),
            ),
          ),
          Effect.catchTag("ComputerServiceProtocolRefused", (refused) =>
            Effect.fail(
              computerServiceUnreachable(refused.hostname, refused.computer),
            ),
          ),
        )
      })
    const placePort: ComputerServicesApi["placePort"] = (input) =>
      Effect.gen(function* () {
        const failed = (message: string) =>
          placeError({ code: "transport_failed", message })
        const { paired } = yield* ourComputers.pipe(
          Effect.mapError((cause) => failed(cause.message)),
        )
        const pair = paired.find(
          (candidate) => candidate.peer.computerId === input.computerId,
        )
        if (pair === undefined || !peerDial.known(pair))
          return yield* failed(
            "The Task's place is on a computer this computer cannot reach.",
          )
        if (!peerHeard(database, input.computerId))
          return yield* failed(
            peerGapSentence(database, {
              computerId: input.computerId,
              name: pair.peer.displayName,
            }) ??
              `${pair.peer.displayName} has not been heard from since this computer started, so the Task's port cannot be carried yet.`,
          )
        const authorization = yield* computerKey
          .authorization(pair)
          .pipe(
            Effect.mapError(() =>
              failed(
                `This computer could not sign its request to ${pair.peer.displayName}.`,
              ),
            ),
          )
        return yield* peerDial
          .attempt(pair, (target) =>
            openPlacePortStream({
              target,
              authorization,
              protocol: peerProtocolHeaders(
                peerProtocolInUse(database, pair.peer.computerId),
              ),
              computer: pair.peer.displayName,
              space: input.spaceId,
              task: input.taskId,
              place: input.placeId,
              port: input.port,
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              "_tag" in cause && cause._tag === "PlaceError"
                ? cause
                : failed(
                    `${pair.peer.displayName} is not reachable right now, so its Task's port cannot be opened from here.`,
                  ),
            ),
          )
      })
    return ComputerServices.of({
      placePort,
      named: (spaceId) =>
        listed(spaceId).pipe(
          Effect.map((computers) =>
            computers.flatMap((computer) =>
              Object.entries(computer.names ?? {}).map(([name, port]) => ({
                name,
                port,
              })),
            ),
          ),
        ),
      personNames: (personId) =>
        Effect.gen(function* () {
          const { computers: people } = yield* ourComputers
          const found = new Map<string, Set<number>>()
          const add = (label: string, port: number) =>
            found.set(label, (found.get(label) ?? new Set()).add(port))
          for (const spaceId of yield* ownedSpaces(personId))
            for (const computer of yield* listed(spaceId)) {
              for (const [name, port] of Object.entries(computer.names ?? {}))
                add(name, port)
              const holder = people.find(
                (candidate) => candidate.computerId === computer.computer,
              )
              if (holder !== undefined)
                for (const port of computer.ports) add(holder.outerName, port)
            }
          return [...found].map(([label, ports]) => ({
            label,
            ports: [...ports].toSorted((left, right) => left - right),
          }))
        }).pipe(
          Effect.orElseSucceed(
            (): ReadonlyArray<{
              readonly label: string
              readonly ports: ReadonlyArray<number>
            }> => [],
          ),
        ),
      route: ({ spaceId, taskId, hostname, port, reserve }) =>
        Effect.gen(function* () {
          const destination = outerComputerDestination(hostname)
          if (destination === null) return Option.none<Duplex>()
          return Option.some(
            yield* reachIn({
              spaceId,
              taskId,
              hostname,
              port,
              destination,
              reserve,
            }),
          )
        }),
      reachAsPerson: ({ personId, hostname, port }) =>
        Effect.gen(function* () {
          const destination = outerComputerDestination(hostname)
          if (destination === null || destination.kind === "this_computer")
            return yield* Effect.fail(
              refused(
                `${hostname} is not a name Outer gives on this computer.`,
              ),
            )
          const { computers: people } = yield* ourComputers
          const computerNamed = (label: string) =>
            people.find((computer) => computer.outerName === label)?.computerId
          for (const spaceId of yield* ownedSpaces(personId))
            if (
              covers({
                computers: yield* listed(spaceId),
                label: destination.label,
                port,
                computerNamed,
              })
            )
              return yield* reachIn({
                spaceId,
                taskId: undefined,
                hostname,
                port,
                destination,
                reserve: undefined,
              })
          return yield* Effect.fail(
            refused(
              `Port ${port} on ${hostname} is not one of your Spaces' computer services. Only the computer's owner can list it, in privateNetwork.computers of a Space's space.json.`,
            ),
          )
        }),
    })
  }),
)
