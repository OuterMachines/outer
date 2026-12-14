import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import { accountInviteLink } from "@outer/gate/contracts/account-invite"
import { ComputerContinuitySchema } from "@outer/gate/contracts/computer-pairing"
import {
  deviceAppConnectLink,
  devicePairingLink,
} from "@outer/gate/contracts/device-pairing"
import { Context, Effect, Schema, type Scope } from "effect"

import {
  type DevicePairing,
  type DevicePairingKind,
  DevicePairingKindSchema,
  type DevicePairingProgress,
  DevicePairingProgressSchema,
  DevicePairingSchema,
  type DeviceAddress,
  type ComputerPatch,
  type ComputersPairing,
  ComputerPatchSchema,
  type ComputersPairingCommand,
  ComputersPairingCommandSchema,
  ComputersRecordSchema,
  type ComputersRecordEncoded,
  type ComputersSchedulingPatch,
  ComputersSchedulingPatchSchema,
} from "#internal/computers-contract"

export const OuterClientComputersUnavailable = Schema.TaggedStruct(
  "OuterClientComputersUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals([
      "computers-unavailable",
      "computer-not-found",
      "pairing-refused",
    ]),
    message: Schema.optional(Schema.String),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientComputersUnavailable =
  typeof OuterClientComputersUnavailable.Type

export const computersUnavailable = (
  reason: OuterClientComputersUnavailable["reason"],
  message?: string,
): OuterClientComputersUnavailable => ({
  _tag: "OuterClientComputersUnavailable",
  version: 1,
  reason,
  ...(message === undefined ? {} : { message }),
  redacted: true,
})

/**
 * The client's execution computers: an observed record of the computers it can run
 * work on, per-computer settings, scheduling, and pairing computers and phones.
 * A fixture Layer and the Gateway-backed computers data implement it.
 */
export interface OuterClientComputersService {
  readonly observeContinuity?: (input: {
    readonly taskId: string | undefined
    readonly publish: ResourceObserverPublisher<
      typeof ComputerContinuitySchema.Encoded | null
    >
  }) => Effect.Effect<void, OuterClientComputersUnavailable, Scope.Scope>
  readonly observe: (input: {
    readonly overviewOnly: boolean
    readonly publish: ResourceObserverPublisher<ComputersRecordEncoded>
  }) => Effect.Effect<void, OuterClientComputersUnavailable, Scope.Scope>
  readonly updateComputer: (input: {
    readonly computerId: string
    readonly patch: ComputerPatch
  }) => Effect.Effect<void, OuterClientComputersUnavailable>
  readonly updateScheduling: (input: {
    readonly patch: ComputersSchedulingPatch
  }) => Effect.Effect<void, OuterClientComputersUnavailable>
  readonly pair: (
    command: ComputersPairingCommand,
  ) => Effect.Effect<void, OuterClientComputersUnavailable>
  readonly makePairing: (
    kind: DevicePairingKind,
    card?: { readonly interactionRequestId: string },
  ) => Effect.Effect<DevicePairing, OuterClientComputersUnavailable>
  readonly pairingProgress: (
    pairingId: string,
    computerId?: string,
  ) => Effect.Effect<DevicePairingProgress, OuterClientComputersUnavailable>
  readonly pairingChanges?: Effect.Effect<
    Effect.Effect<void>,
    never,
    Scope.Scope
  >
}

const PROGRESS_INTERVAL_WITHOUT_EVENTS = "1500 millis"
const PROGRESS_INTERVAL_ON_ANOTHER_COMPUTER = "3 seconds"

export const devicePairingChanges = (
  service: OuterClientComputersService,
  computerId?: string,
) =>
  computerId !== undefined
    ? Effect.succeed(Effect.sleep(PROGRESS_INTERVAL_ON_ANOTHER_COMPUTER))
    : (service.pairingChanges ??
      Effect.succeed(Effect.sleep(PROGRESS_INTERVAL_WITHOUT_EVENTS)))

export class OuterClientComputers extends Context.Service<
  OuterClientComputers,
  OuterClientComputersService
>()("@outer/client/internal/OuterClientComputers") {}

const OuterComputersFolderInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  overviewOnly: Schema.optionalKey(Schema.Boolean),
})

const ComputerKeySchema = Schema.Literals(["computers", "computers-overview"])

const APP_ORDER = {
  "pinned-certificate": 0,
  "public-certificate": 1,
  none: 2,
} satisfies Readonly<Record<DeviceAddress["trust"], number>>

const BROWSER_ORDER = {
  "public-certificate": 0,
  none: 1,
  "pinned-certificate": 2,
} satisfies Readonly<Record<DeviceAddress["trust"], number>>

const ordered = (
  addresses: ReadonlyArray<DeviceAddress>,
  order: Readonly<Record<DeviceAddress["trust"], number>>,
) => addresses.toSorted((left, right) => order[left.trust] - order[right.trust])

const browserAddresses = (addresses: ReadonlyArray<DeviceAddress>) =>
  ordered(
    addresses.filter((address) => address.trust !== "pinned-certificate"),
    BROWSER_ORDER,
  )

const hostOf = (origin: string) => origin.replace(/^[a-z]+:\/\//u, "")

const labelled = (addresses: ReadonlyArray<DeviceAddress>) =>
  addresses.map((address) => ({
    id: address.origin,
    label:
      addresses.filter((other) => other.label === address.label).length > 1
        ? `${address.label} (${hostOf(address.origin)})`
        : address.label,
    address: address.origin,
    encrypted: address.trust !== "none",
  }))

export const networkAddressRows = (
  pairing: Pick<ComputersPairing, "addresses">,
) => labelled(pairing.addresses)

const appAddresses = (
  pairing: Pick<ComputersPairing, "addresses" | "certificateSha256">,
) => ({
  gateways: ordered(pairing.addresses, APP_ORDER).map(
    (address) => address.origin,
  ),
  pin: pairing.addresses.some(
    (address) => address.trust === "pinned-certificate",
  )
    ? pairing.certificateSha256
    : null,
})

export const accountInviteRoutes = (
  pairing: Pick<ComputersPairing, "addresses">,
  code: string,
) =>
  labelled(browserAddresses(pairing.addresses)).map((route) => ({
    ...route,
    code,
    link: accountInviteLink({ origin: route.address, code }),
  }))

export const deviceConnectRoutes = (
  pairing: Pick<ComputersPairing, "addresses" | "certificateSha256">,
  devicePairing: Pick<DevicePairing, "kind" | "code">,
) => {
  const browser = browserAddresses(pairing.addresses)
  const app = appAddresses(pairing)
  const appLink = deviceAppConnectLink({ code: devicePairing.code, ...app })
  return labelled(
    browser.length > 0 ? browser : ordered(pairing.addresses, APP_ORDER),
  ).map((route) => {
    const join = devicePairingLink({
      origin: route.address,
      kind: "computer",
      code: devicePairing.code,
      ...app,
    })
    return devicePairing.kind === "client"
      ? {
          ...route,
          code: appLink,
          link:
            browser.length > 0
              ? devicePairingLink({
                  origin: route.address,
                  kind: "client",
                  code: devicePairing.code,
                })
              : appLink,
          appLink,
        }
      : { ...route, code: join, link: join, appLink: null }
  })
}

export const OuterComputersResource = Resource.define({
  id: "outer.computers.record",
  input: OuterComputersFolderInputSchema,
  value: ComputersRecordSchema,
  failure: OuterClientComputersUnavailable,
  requires: [OuterClientComputers] as const,
  key: {
    codec: ComputerKeySchema,
    select: (
      input: typeof OuterComputersFolderInputSchema.Type,
    ): typeof ComputerKeySchema.Type =>
      input.overviewOnly ? "computers-overview" : "computers",
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterComputersFolderInputSchema.Type
    readonly key: typeof ComputerKeySchema.Type
    readonly publish: ResourceObserverPublisher<ComputersRecordEncoded>
  }): Effect.Effect<
    void,
    OuterClientComputersUnavailable,
    OuterClientComputers | Scope.Scope
  > =>
    Effect.gen(function* () {
      const computers = yield* OuterClientComputers
      yield* computers.observe({
        overviewOnly: input.input.overviewOnly === true,
        publish: input.publish,
      })
    }),
})

const ContinuityInput = Schema.Struct({
  taskId: Schema.optional(Schema.NonEmptyString),
})

export const ComputerContinuityResource = Resource.define({
  id: "outer.computers.continuity",
  input: ContinuityInput,
  value: Schema.NullOr(ComputerContinuitySchema),
  failure: OuterClientComputersUnavailable,
  requires: [OuterClientComputers] as const,
  key: {
    codec: Schema.String,
    select: (input: typeof ContinuityInput.Type) => input.taskId ?? "",
  },
  mode: "observer",
  refreshOn: "none",
  acquire: ({
    input,
    publish,
  }: {
    readonly input: typeof ContinuityInput.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof ComputerContinuitySchema.Encoded | null
    >
  }): Effect.Effect<
    void,
    OuterClientComputersUnavailable,
    OuterClientComputers | Scope.Scope
  > =>
    Effect.gen(function* () {
      const computers = yield* OuterClientComputers
      if (computers.observeContinuity !== undefined)
        return yield* computers.observeContinuity({
          taskId: input.taskId,
          publish,
        })
      yield* publish.initial(null)
      yield* publish.drain
      return yield* Effect.never
    }),
})

const ComputersFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("computers-update-failure"),
  reason: Schema.Literals([
    "computers-unavailable",
    "computer-not-found",
    "pairing-refused",
  ]),
  message: Schema.optional(Schema.String),
  redacted: Schema.Literal(true),
})
const ComputersSuccessSchema = Schema.Struct({ version: Schema.Literal(1) })
const diagnostics = {
  codec: Schema.Struct({ redacted: Schema.Literal(true) }),
  map: () => ({ redacted: true as const }),
}
const mapFailure = (failure: OuterClientComputersUnavailable) =>
  ({
    version: 1,
    _tag: "computers-update-failure",
    reason: failure.reason,
    ...(failure.message === undefined ? {} : { message: failure.message }),
    redacted: true,
  }) as const

export const ComputerUpdateAction = Action.define({
  id: "computers.computer.update",
  input: Schema.Struct({
    version: Schema.Literal(1),
    computerId: Schema.String.check(Schema.isMinLength(1)),
    patch: ComputerPatchSchema,
  }),
  success: ComputersSuccessSchema,
  failure: ComputersFailureSchema,
  requires: [OuterClientComputers],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "The computer could not be updated." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const computers = yield* OuterClientComputers
      yield* computers
        .updateComputer({ computerId: input.computerId, patch: input.patch })
        .pipe(Effect.mapError(mapFailure))
      return { version: 1 as const }
    }),
})

export const ComputersSchedulingUpdateAction = Action.define({
  id: "computers.scheduling.update",
  input: Schema.Struct({
    version: Schema.Literal(1),
    patch: ComputersSchedulingPatchSchema,
  }),
  success: ComputersSuccessSchema,
  failure: ComputersFailureSchema,
  requires: [OuterClientComputers],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "Scheduling could not be updated." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const computers = yield* OuterClientComputers
      yield* computers
        .updateScheduling({ patch: input.patch })
        .pipe(Effect.mapError(mapFailure))
      return { version: 1 as const }
    }),
})

export const ComputersPairingAction = Action.define({
  id: "computers.pairing",
  input: Schema.Struct({
    version: Schema.Literal(1),
    command: ComputersPairingCommandSchema,
  }),
  success: ComputersSuccessSchema,
  failure: ComputersFailureSchema,
  requires: [OuterClientComputers],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label: failure.message ?? "That did not work. Try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const computers = yield* OuterClientComputers
      yield* computers.pair(input.command).pipe(Effect.mapError(mapFailure))
      return { version: 1 as const }
    }),
})

export const DevicePairingMakeAction = Action.define({
  id: "computers.device-pairing.make",
  input: Schema.Struct({
    version: Schema.Literal(1),
    kind: DevicePairingKindSchema,
  }),
  success: Schema.Struct({
    version: Schema.Literal(1),
    pairing: DevicePairingSchema,
  }),
  failure: ComputersFailureSchema,
  requires: [OuterClientComputers],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure) => ({
      label: failure.message ?? "A code could not be made. Try again.",
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const computers = yield* OuterClientComputers
      const pairing = yield* computers
        .makePairing(input.kind)
        .pipe(Effect.mapError(mapFailure))
      return { version: 1 as const, pairing }
    }),
})

const DevicePairingProgressInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  pairingId: Schema.String,
  computerId: Schema.optional(Schema.String.check(Schema.isMinLength(1))),
})

export const DevicePairingProgressResource = Resource.define({
  id: "outer.computers.device-pairing.progress",
  input: DevicePairingProgressInputSchema,
  value: DevicePairingProgressSchema,
  failure: OuterClientComputersUnavailable,
  requires: [OuterClientComputers] as const,
  key: {
    codec: Schema.String,
    select: (input: typeof DevicePairingProgressInputSchema.Type) =>
      input.pairingId,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof DevicePairingProgressInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<
      typeof DevicePairingProgressSchema.Encoded
    >
  }): Effect.Effect<
    void,
    OuterClientComputersUnavailable,
    OuterClientComputers | Scope.Scope
  > =>
    Effect.gen(function* () {
      if (input.key === "") {
        yield* input.publish.initial({
          pairingId: "",
          status: "waiting",
          added: null,
        })
        yield* input.publish.drain
        return yield* Effect.never
      }
      const computers = yield* OuterClientComputers
      const computerId = input.input.computerId
      const changed = yield* devicePairingChanges(computers, computerId)
      let progress = yield* computers.pairingProgress(input.key, computerId)
      yield* input.publish.initial(progress)
      yield* input.publish.drain
      while (progress.status === "waiting") {
        yield* changed
        progress = yield* computers.pairingProgress(input.key, computerId)
        yield* input.publish.live(progress)
      }
      return yield* Effect.never
    }),
})
