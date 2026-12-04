import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  FleetHostedNetworkSchema,
  FleetProvisioningOperationSchema,
} from "@outer/gate/contracts/fleet-provisioning"
import { Context, Effect, Layer, Schema, type Scope } from "effect"

import { RECORDS_CHANGED_HOSTED_SETUP_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import type { ClientGatewayFetch } from "#internal/gateway-request"
import {
  type LiveChangeSource,
  type LiveEvent,
  personRecordsChanged,
  watchLiveChanges,
} from "#internal/records-changed"

export const OuterClientHostedSetupUnavailable = Schema.TaggedStruct(
  "OuterClientHostedSetupUnavailable",
  {
    version: Schema.Literal(1),
    message: Schema.String,
  },
)
export type OuterClientHostedSetupUnavailable =
  typeof OuterClientHostedSetupUnavailable.Type

const NOT_CONNECTED =
  "Hosted computers are unavailable while this Outer is not connected."

export const hostedSetupUnavailable = (
  message: string = NOT_CONNECTED,
): OuterClientHostedSetupUnavailable => ({
  _tag: "OuterClientHostedSetupUnavailable",
  version: 1,
  message,
})

const SizeSchema = Schema.Literals(["default", "s", "m", "l"])
const ChoiceSchema = Schema.Struct({
  value: Schema.String,
  label: Schema.String,
})

export const HostedSetupChoicesSchema = Schema.Struct({
  providers: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      label: Schema.String,
      pluginId: Schema.NullOr(Schema.String),
      regions: Schema.Array(ChoiceSchema),
      currentRegions: Schema.Array(Schema.String),
      sizes: Schema.Array(
        Schema.Struct({ value: SizeSchema, label: Schema.String }),
      ),
      image: Schema.NullOr(
        Schema.Struct({
          description: Schema.String,
          placeholder: Schema.NullOr(Schema.String),
        }),
      ),
      accountHeld: Schema.Boolean,
    }),
  ),
  networks: Schema.Array(FleetHostedNetworkSchema),
})
export type HostedSetupChoices = typeof HostedSetupChoicesSchema.Type

export const HostedSetupOperationSchema = FleetProvisioningOperationSchema
export type HostedSetupOperation = typeof HostedSetupOperationSchema.Type

export const HostedSetupStartSchema = Schema.Struct({
  name: Schema.String,
  providerId: Schema.String,
  region: Schema.String,
  size: SizeSchema,
  imageRef: Schema.String,
  networkId: Schema.String,
  joinWith: Schema.Literals(["sign_in", "credential"]),
  credential: Schema.String,
})

export const HostedComputerSchema = Schema.Struct({
  providerId: Schema.String,
  computerId: Schema.String,
  region: Schema.String,
  size: SizeSchema,
  imageRef: Schema.String,
  state: Schema.String,
  createdAt: Schema.String,
})
export type HostedComputer = typeof HostedComputerSchema.Type
export type HostedSetupStart = typeof HostedSetupStartSchema.Type

export type HostedSetupCommand =
  | { readonly kind: "choices" }
  | { readonly kind: "computers" }
  | { readonly kind: "operations" }
  | { readonly kind: "operation"; readonly operationId: string }
  | { readonly kind: "start"; readonly start: HostedSetupStart }
  | { readonly kind: "destroy"; readonly computerId: string }

export type HostedSetupAnswer =
  | { readonly kind: "choices"; readonly choices: HostedSetupChoices }
  | {
      readonly kind: "computers"
      readonly computers: ReadonlyArray<HostedComputer>
    }
  | {
      readonly kind: "operations"
      readonly operations: ReadonlyArray<HostedSetupOperation>
    }
  | { readonly kind: "operation"; readonly operation: HostedSetupOperation }
  | { readonly kind: "destroyed" }
  | { readonly kind: "refused"; readonly message: string }

export interface OuterClientHostedSetupService {
  readonly choices: Effect.Effect<
    HostedSetupChoices,
    OuterClientHostedSetupUnavailable
  >
  readonly computers: Effect.Effect<
    ReadonlyArray<HostedComputer>,
    OuterClientHostedSetupUnavailable
  >
  readonly operations: Effect.Effect<
    ReadonlyArray<HostedSetupOperation>,
    OuterClientHostedSetupUnavailable
  >
  readonly observe: (input: {
    readonly operationId: string
    readonly publish: ResourceObserverPublisher<HostedSetupOperation>
  }) => Effect.Effect<void, OuterClientHostedSetupUnavailable, Scope.Scope>
  readonly start: (
    start: HostedSetupStart,
  ) => Effect.Effect<HostedSetupOperation, { readonly message: string }>
  readonly destroy: (
    computerId: string,
  ) => Effect.Effect<void, { readonly message: string }>
}

export class OuterClientHostedSetup extends Context.Service<
  OuterClientHostedSetup,
  OuterClientHostedSetupService
>()("@outer/client/internal/OuterClientHostedSetup") {}

export const HostedSetupChoicesResource = Resource.define({
  id: "outer.hosted-setup-choices",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  value: HostedSetupChoicesSchema,
  failure: OuterClientHostedSetupUnavailable,
  requires: [OuterClientHostedSetup] as const,
  key: {
    codec: Schema.String,
    select: () => "choices",
  },
  mode: "request",
  refreshOn: "none",
  acquire: (_input: {
    readonly input: { readonly version: 1 }
    readonly key: string
  }): Effect.Effect<
    HostedSetupChoices,
    OuterClientHostedSetupUnavailable,
    OuterClientHostedSetup | Scope.Scope
  > =>
    Effect.gen(function* () {
      return yield* (yield* OuterClientHostedSetup).choices
    }),
})

export const HostedComputersResource = Resource.define({
  id: "outer.hosted-computers",
  input: Schema.Struct({
    version: Schema.Literal(1),
    refreshKey: Schema.String,
  }),
  value: Schema.Array(HostedComputerSchema),
  failure: OuterClientHostedSetupUnavailable,
  requires: [OuterClientHostedSetup] as const,
  key: {
    codec: Schema.String,
    select: (input) => input.refreshKey,
  },
  mode: "request",
  refreshOn: "none",
  acquire: (_input: {
    readonly input: { readonly version: 1; readonly refreshKey: string }
    readonly key: string
  }): Effect.Effect<
    ReadonlyArray<HostedComputer>,
    OuterClientHostedSetupUnavailable,
    OuterClientHostedSetup | Scope.Scope
  > =>
    Effect.gen(function* () {
      return yield* (yield* OuterClientHostedSetup).computers
    }),
})

export const HostedSetupOperationsResource = Resource.define({
  id: "outer.hosted-setup-operations",
  input: Schema.Struct({
    version: Schema.Literal(1),
    refreshKey: Schema.String,
  }),
  value: Schema.Array(HostedSetupOperationSchema),
  failure: OuterClientHostedSetupUnavailable,
  requires: [OuterClientHostedSetup] as const,
  key: {
    codec: Schema.String,
    select: (input) => input.refreshKey,
  },
  mode: "request",
  refreshOn: "none",
  acquire: (_input: {
    readonly input: { readonly version: 1; readonly refreshKey: string }
    readonly key: string
  }): Effect.Effect<
    ReadonlyArray<HostedSetupOperation>,
    OuterClientHostedSetupUnavailable,
    OuterClientHostedSetup | Scope.Scope
  > =>
    Effect.gen(function* () {
      return yield* (yield* OuterClientHostedSetup).operations
    }),
})

export const HostedSetupOperationResource = Resource.define({
  id: "outer.hosted-setup-operation",
  input: Schema.Struct({
    version: Schema.Literal(1),
    operationId: Schema.String,
  }),
  value: HostedSetupOperationSchema,
  failure: OuterClientHostedSetupUnavailable,
  requires: [OuterClientHostedSetup] as const,
  key: {
    codec: Schema.String,
    select: (input) => input.operationId,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly version: 1; readonly operationId: string }
    readonly key: string
    readonly publish: ResourceObserverPublisher<HostedSetupOperation>
  }): Effect.Effect<
    void,
    OuterClientHostedSetupUnavailable,
    OuterClientHostedSetup | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* (yield* OuterClientHostedSetup).observe({
        operationId: input.input.operationId,
        publish: input.publish,
      })
    }),
})

const StartFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("hosted-setup-failure"),
  message: Schema.String,
})

export const HostedSetupStartAction = Action.define({
  id: "hosted-setup.start",
  input: Schema.Struct({
    version: Schema.Literal(1),
    start: HostedSetupStartSchema,
  }),
  success: Schema.Struct({
    version: Schema.Literal(1),
    operationId: Schema.String,
  }),
  failure: StartFailureSchema,
  requires: [OuterClientHostedSetup],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true as const }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure: typeof StartFailureSchema.Type) => ({
      label: failure.message,
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const operation = yield* (yield* OuterClientHostedSetup)
        .start(input.start)
        .pipe(
          Effect.mapError((cause) => ({
            version: 1 as const,
            _tag: "hosted-setup-failure" as const,
            message: cause.message,
          })),
        )
      return { version: 1 as const, operationId: operation.operationId }
    }),
})

const DestroyFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("hosted-computer-destroy-failure"),
  message: Schema.String,
})

export const HostedComputerDestroyAction = Action.define({
  id: "hosted-setup.destroy",
  input: Schema.Struct({
    version: Schema.Literal(1),
    computerId: Schema.String,
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: DestroyFailureSchema,
  requires: [OuterClientHostedSetup],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true as const }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure: typeof DestroyFailureSchema.Type) => ({
      label: failure.message,
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientHostedSetup).destroy(input.computerId).pipe(
        Effect.mapError((cause) => ({
          version: 1 as const,
          _tag: "hosted-computer-destroy-failure" as const,
          message: cause.message,
        })),
      )
      return { version: 1 as const }
    }),
})

const ENDED: ReadonlySet<string> = new Set([
  "paired",
  "failed",
  "timed_out",
  "cancelled",
])

const READ_EVERY_WITHOUT_EVENTS = "2 seconds"

const hostedSetupChanged = (event: LiveEvent) =>
  personRecordsChanged(event, RECORDS_CHANGED_HOSTED_SETUP_SUBJECT) ||
  event.type === "fleet.computer_added"

export const makeHostedSetupLayer = (
  invoke: (command: HostedSetupCommand) => Promise<HostedSetupAnswer>,
  live?: LiveChangeSource,
) =>
  Layer.succeed(OuterClientHostedSetup, {
    computers: Effect.tryPromise(() => invoke({ kind: "computers" })).pipe(
      Effect.mapError(() => hostedSetupUnavailable()),
      Effect.flatMap((answer) =>
        answer.kind === "computers"
          ? Effect.succeed(answer.computers)
          : Effect.fail(
              hostedSetupUnavailable(
                answer.kind === "refused" ? answer.message : undefined,
              ),
            ),
      ),
    ),
    operations: Effect.tryPromise(() => invoke({ kind: "operations" })).pipe(
      Effect.mapError(() => hostedSetupUnavailable()),
      Effect.flatMap((answer) =>
        answer.kind === "operations"
          ? Effect.succeed(answer.operations)
          : Effect.fail(
              hostedSetupUnavailable(
                answer.kind === "refused" ? answer.message : undefined,
              ),
            ),
      ),
    ),
    choices: Effect.tryPromise(() => invoke({ kind: "choices" })).pipe(
      Effect.mapError(() => hostedSetupUnavailable()),
      Effect.flatMap((answer) =>
        answer.kind === "choices"
          ? Effect.succeed(answer.choices)
          : Effect.fail(
              hostedSetupUnavailable(
                answer.kind === "refused" ? answer.message : undefined,
              ),
            ),
      ),
    ),
    observe: ({ operationId, publish }) =>
      Effect.gen(function* () {
        const read = Effect.tryPromise(() =>
          invoke({ kind: "operation", operationId }),
        ).pipe(
          Effect.mapError(() => hostedSetupUnavailable()),
          Effect.flatMap((answer) =>
            answer.kind === "operation"
              ? Effect.succeed(answer.operation)
              : Effect.fail(
                  hostedSetupUnavailable(
                    answer.kind === "refused" ? answer.message : undefined,
                  ),
                ),
          ),
        )
        const changed =
          live === undefined
            ? Effect.sleep(READ_EVERY_WITHOUT_EVENTS)
            : yield* watchLiveChanges(live, hostedSetupChanged)
        let shown = yield* read
        yield* publish.initial(shown)
        yield* publish.drain
        while (!ENDED.has(shown.state)) {
          yield* changed
          const next = yield* read.pipe(Effect.option)
          if (next._tag === "None") continue
          if (JSON.stringify(next.value) === JSON.stringify(shown)) continue
          shown = next.value
          yield* publish.live(shown)
        }
        return yield* Effect.never
      }),
    start: (start) =>
      Effect.tryPromise(() => invoke({ kind: "start", start })).pipe(
        Effect.mapError(() => ({
          message: "The hosted computer could not be set up. Try again.",
        })),
        Effect.flatMap((answer) =>
          answer.kind === "operation"
            ? Effect.succeed(answer.operation)
            : Effect.fail({
                message:
                  answer.kind === "refused"
                    ? answer.message
                    : "The hosted computer could not be set up. Try again.",
              }),
        ),
      ),
    destroy: (computerId) =>
      Effect.tryPromise(() => invoke({ kind: "destroy", computerId })).pipe(
        Effect.mapError(() => ({
          message: "The hosted computer could not be deleted. Try again.",
        })),
        Effect.flatMap((answer) =>
          answer.kind === "destroyed"
            ? Effect.void
            : Effect.fail({
                message:
                  answer.kind === "refused"
                    ? answer.message
                    : "The hosted computer could not be deleted. Try again.",
              }),
        ),
      ),
  } satisfies OuterClientHostedSetupService)

const ProvidersResponseSchema = Schema.Struct({
  data: Schema.Struct({
    providers: Schema.Array(
      Schema.Struct({
        providerId: Schema.String,
        providerKind: Schema.String,
        displayName: Schema.String,
        capabilities: Schema.optional(
          Schema.Struct({ regions: Schema.Array(Schema.String) }),
        ),
        pluginId: Schema.optional(Schema.String),
        setup: Schema.optional(
          Schema.Struct({
            regions: Schema.optional(Schema.Array(ChoiceSchema)),
            sizes: Schema.optional(
              Schema.Array(
                Schema.Struct({ value: SizeSchema, label: Schema.String }),
              ),
            ),
            image: Schema.optional(
              Schema.Struct({
                description: Schema.String,
                placeholder: Schema.optional(Schema.String),
              }),
            ),
          }),
        ),
        credential: Schema.optional(
          Schema.Struct({
            providerId: Schema.String,
            label: Schema.String,
            held: Schema.Boolean,
          }),
        ),
      }),
    ),
    networks: Schema.Array(FleetHostedNetworkSchema),
  }),
})
const OperationResponseSchema = Schema.Struct({
  data: HostedSetupOperationSchema,
})
const OperationsResponseSchema = Schema.Struct({
  data: Schema.Struct({ operations: Schema.Array(HostedSetupOperationSchema) }),
})
const ComputersResponseSchema = Schema.Struct({
  data: Schema.Struct({
    computers: Schema.Array(
      Schema.Struct({
        providerId: Schema.String,
        computerId: Schema.String,
        host: Schema.Struct({
          region: Schema.String,
          size: SizeSchema,
          imageRef: Schema.String,
          observedState: Schema.String,
          createdAt: Schema.String,
        }),
      }),
    ),
  }),
})
const RefusalSchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})

const UNREAD = "Hosted computers could not be read. Try again."

const refusedOf = (body: unknown) => ({
  kind: "refused" as const,
  message: Schema.decodeUnknownOption(RefusalSchema)(body).pipe((decoded) =>
    decoded._tag === "Some" ? decoded.value.data.message : UNREAD,
  ),
})

export const makeHostedSetupGatewayCommand =
  (input: { readonly request: ClientGatewayFetch }) =>
  (command: HostedSetupCommand): Effect.Effect<HostedSetupAnswer> =>
    Effect.gen(function* () {
      const send = (request: {
        readonly method: "GET" | "POST"
        readonly path: string
        readonly body?: unknown
      }) => Effect.tryPromise((signal) => input.request({ ...request, signal }))
      if (command.kind === "choices") {
        const response = yield* send({
          method: "GET",
          path: "/gateway/v1/internal/fleet/providers",
        })
        if (response.status < 200 || response.status >= 300)
          return refusedOf(response.body)
        const decoded = yield* Schema.decodeUnknownEffect(
          ProvidersResponseSchema,
        )(response.body)
        return {
          kind: "choices" as const,
          choices: {
            providers: decoded.data.providers.map((provider) => {
              const currentRegions = provider.capabilities?.regions ?? []
              const declared = provider.setup?.regions ?? []
              return {
                id: provider.providerId,
                label: provider.displayName,
                pluginId: provider.pluginId ?? null,
                regions: [
                  ...declared,
                  ...currentRegions
                    .filter(
                      (region) =>
                        !declared.some((choice) => choice.value === region),
                    )
                    .map((region) => ({ value: region, label: region })),
                ],
                currentRegions,
                sizes: provider.setup?.sizes ?? [],
                image:
                  provider.setup?.image === undefined
                    ? null
                    : {
                        description: provider.setup.image.description,
                        placeholder: provider.setup.image.placeholder ?? null,
                      },
                accountHeld: provider.credential?.held ?? true,
              }
            }),
            networks: decoded.data.networks,
          },
        }
      }
      if (command.kind === "computers") {
        const response = yield* send({
          method: "GET",
          path: "/gateway/v1/internal/fleet/computers",
        })
        if (response.status < 200 || response.status >= 300)
          return refusedOf(response.body)
        return {
          kind: "computers" as const,
          computers: (yield* Schema.decodeUnknownEffect(
            ComputersResponseSchema,
          )(response.body)).data.computers.map((computer) => ({
            providerId: computer.providerId,
            computerId: computer.computerId,
            region: computer.host.region,
            size: computer.host.size,
            imageRef: computer.host.imageRef,
            state: computer.host.observedState,
            createdAt: computer.host.createdAt,
          })),
        }
      }
      if (command.kind === "operations") {
        const response = yield* send({
          method: "GET",
          path: "/gateway/v1/internal/fleet/operations",
        })
        if (response.status < 200 || response.status >= 300)
          return refusedOf(response.body)
        return {
          kind: "operations" as const,
          operations: (yield* Schema.decodeUnknownEffect(
            OperationsResponseSchema,
          )(response.body)).data.operations,
        }
      }
      if (command.kind === "operation") {
        const response = yield* send({
          method: "GET",
          path: `/gateway/v1/internal/fleet/operations/${encodeURIComponent(command.operationId)}`,
        })
        if (response.status < 200 || response.status >= 300)
          return refusedOf(response.body)
        return {
          kind: "operation" as const,
          operation: (yield* Schema.decodeUnknownEffect(
            OperationResponseSchema,
          )(response.body)).data,
        }
      }
      if (command.kind === "destroy") {
        const response = yield* send({
          method: "POST",
          path: `/gateway/v1/internal/fleet/computers/${encodeURIComponent(command.computerId)}/destroy`,
          body: {},
        })
        if (response.status < 200 || response.status >= 300)
          return refusedOf(response.body)
        return { kind: "destroyed" as const }
      }
      const start = command.start
      if (start.joinWith === "credential") {
        const stored = yield* send({
          method: "POST",
          path: `/gateway/v1/internal/fleet/network-credentials/${encodeURIComponent(start.networkId)}`,
          body: { secretValue: start.credential },
        })
        if (stored.status < 200 || stored.status >= 300)
          return refusedOf(stored.body)
      }
      const response = yield* send({
        method: "POST",
        path: "/gateway/v1/internal/fleet/computers",
        body: {
          providerId: start.providerId,
          region: start.region,
          size: start.size,
          ...(start.imageRef.trim() === ""
            ? {}
            : { imageRef: start.imageRef.trim() }),
          displayName: start.name,
          networkOption: start.networkId,
          joinWith: start.joinWith,
        },
      })
      if (response.status < 200 || response.status >= 300)
        return refusedOf(response.body)
      return {
        kind: "operation" as const,
        operation: (yield* Schema.decodeUnknownEffect(OperationResponseSchema)(
          response.body,
        )).data,
      }
    }).pipe(
      Effect.timeout("1 minute"),
      Effect.catch(() =>
        Effect.succeed({ kind: "refused" as const, message: UNREAD }),
      ),
    )
