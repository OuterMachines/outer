import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  ComputerSetupOverviewSchema,
  type ComputerSetupOverview,
} from "@outer/gate/contracts/computer-setup"
import { RUNTIME_EVENT_COMPUTER_SETUP_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import {
  Context,
  Effect,
  Layer,
  Queue,
  Redacted,
  Schema,
  type Scope,
} from "effect"

import type { ClientGatewayFetch } from "#internal/gateway-request"
import type { SocketReadsSource } from "#internal/records-changed"

export const OuterClientComputerSetupUnavailable = Schema.TaggedStruct(
  "OuterClientComputerSetupUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["computer-setup-unavailable"]),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientComputerSetupUnavailable =
  typeof OuterClientComputerSetupUnavailable.Type

export const computerSetupUnavailable =
  (): OuterClientComputerSetupUnavailable => ({
    _tag: "OuterClientComputerSetupUnavailable",
    version: 1,
    reason: "computer-setup-unavailable",
    redacted: true,
  })

const ComputerSetupChangeSchema = Schema.Union([
  Schema.Struct({
    action: Schema.Literals(["install", "remove", "retry"]),
    computerId: Schema.String,
  }),
  Schema.Struct({ action: Schema.Literals(["every_computer", "only_chosen"]) }),
])

export type ComputerSetupCommand =
  | { readonly kind: "read" }
  | {
      readonly kind: "change"
      readonly pluginId: string
      readonly change: typeof ComputerSetupChangeSchema.Type
    }
  | {
      readonly kind: "password"
      readonly pluginId: string
      readonly computerId: string
      readonly password: string
    }

export type ComputerSetupResult =
  | { readonly kind: "success"; readonly overview: ComputerSetupOverview }
  | { readonly kind: "refused"; readonly message: string }
  | {
      readonly kind: "failed"
      readonly failure: OuterClientComputerSetupUnavailable
    }

export interface OuterClientComputerSetupService {
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<ComputerSetupOverview>
  }) => Effect.Effect<void, OuterClientComputerSetupUnavailable, Scope.Scope>
  readonly send: (
    command: Exclude<ComputerSetupCommand, { readonly kind: "read" }>,
  ) => Effect.Effect<void, { readonly message: string }>
}

export class OuterClientComputerSetup extends Context.Service<
  OuterClientComputerSetup,
  OuterClientComputerSetupService
>()("@outer/client/internal/OuterClientComputerSetup") {}

const OVERVIEW_KEY = "computer-setup" as const

export const OuterComputerSetupResource = Resource.define({
  id: "outer.computer-setup",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  value: ComputerSetupOverviewSchema,
  failure: OuterClientComputerSetupUnavailable,
  requires: [OuterClientComputerSetup] as const,
  key: {
    codec: Schema.Literal(OVERVIEW_KEY),
    select: () => OVERVIEW_KEY,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly version: 1 }
    readonly key: typeof OVERVIEW_KEY
    readonly publish: ResourceObserverPublisher<ComputerSetupOverview>
  }): Effect.Effect<
    void,
    OuterClientComputerSetupUnavailable,
    OuterClientComputerSetup | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* (yield* OuterClientComputerSetup).observe({
        publish: input.publish,
      })
    }),
})

const FailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("computer-setup-failure"),
  message: Schema.String,
})
const SuccessSchema = Schema.Struct({ version: Schema.Literal(1) })
const failurePresentation = {
  codec: Schema.Struct({ label: Schema.String }),
  map: (failure: typeof FailureSchema.Type) => ({ label: failure.message }),
}
const diagnostics = {
  codec: Schema.Struct({ redacted: Schema.Literal(true) }),
  map: () => ({ redacted: true as const }),
}
const toFailure = (cause: { readonly message: string }) => ({
  version: 1 as const,
  _tag: "computer-setup-failure" as const,
  message: cause.message,
})

export const ComputerSetupChangeAction = Action.define({
  id: "computer-setup.change",
  input: Schema.Struct({
    version: Schema.Literal(1),
    pluginId: Schema.String,
    change: ComputerSetupChangeSchema,
  }),
  success: SuccessSchema,
  failure: FailureSchema,
  requires: [OuterClientComputerSetup],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientComputerSetup)
        .send({
          kind: "change",
          pluginId: input.pluginId,
          change: input.change,
        })
        .pipe(Effect.mapError(toFailure))
      return { version: 1 as const }
    }),
})

export const ComputerSetupPasswordAction = Action.define({
  id: "computer-setup.password",
  input: Schema.Struct({
    version: Schema.Literal(1),
    pluginId: Schema.String,
    computerId: Schema.String,
    password: Schema.Redacted(Schema.String),
  }),
  success: SuccessSchema,
  failure: FailureSchema,
  requires: [OuterClientComputerSetup],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientComputerSetup)
        .send({
          kind: "password",
          pluginId: input.pluginId,
          computerId: input.computerId,
          password: Redacted.value(input.password),
        })
        .pipe(Effect.mapError(toFailure))
      return { version: 1 as const }
    }),
})

export interface ComputerSetupLiveSource extends SocketReadsSource {
  readonly subscribe: (
    listener: (event: {
      readonly type: string
      readonly properties?: unknown
    }) => void,
  ) => () => void
  readonly subscribeResumed: (listener: () => void) => () => void
}

const COMPUTER_SETUP_EVENTS: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_COMPUTER_SETUP_CHANGED,
  "fleet.computer_added",
  "fleet.computer_removed",
])

const CHANGES_SETTLE = "100 millis"

const AccountConfigurationUpdatedSchema = Schema.Struct({
  scope: Schema.Literal("user"),
})

const computerSetupMayHaveChanged = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  COMPUTER_SETUP_EVENTS.has(event.type) ||
  (event.type === "runtime.configuration.updated" &&
    Schema.is(AccountConfigurationUpdatedSchema)(event.properties))

export const makeComputerSetupLayer = (
  invoke: (command: ComputerSetupCommand) => Promise<ComputerSetupResult>,
  live?: ComputerSetupLiveSource,
) =>
  Layer.effect(
    OuterClientComputerSetup,
    Effect.gen(function* () {
      const watchers = new Set<Queue.Queue<void>>()
      const changed = () => {
        for (const watcher of watchers) Queue.offerUnsafe(watcher, undefined)
      }
      if (live !== undefined) {
        const releaseEvents = live.subscribe((event) => {
          if (computerSetupMayHaveChanged(event)) changed()
        })
        const releaseResumed = live.subscribeResumed(changed)
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            releaseEvents()
            releaseResumed()
          }),
        )
      }
      const subscribers = new Set<
        ResourceObserverPublisher<ComputerSetupOverview>
      >()
      const call = (command: ComputerSetupCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("3 minutes"),
          Effect.catch(() =>
            Effect.succeed({
              kind: "failed",
              failure: computerSetupUnavailable(),
            } satisfies ComputerSetupResult),
          ),
        )
      const publishAll = (overview: ComputerSetupOverview) =>
        Effect.forEach(subscribers, (subscriber) => subscriber.live(overview), {
          discard: true,
        })
      return {
        observe: ({ publish }) =>
          Effect.gen(function* () {
            const changes = yield* Effect.acquireRelease(
              Queue.dropping<void>(1).pipe(
                Effect.tap((watcher) =>
                  Effect.sync(() => watchers.add(watcher)),
                ),
              ),
              (watcher) => Effect.sync(() => watchers.delete(watcher)),
            )
            const first = yield* call({ kind: "read" })
            if (first.kind !== "success")
              return yield* Effect.fail(computerSetupUnavailable())
            yield* publish.initial(first.overview)
            yield* publish.drain
            subscribers.add(publish)
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                subscribers.delete(publish)
              }),
            )
            for (;;) {
              yield* Queue.take(changes)
              yield* Effect.sleep(CHANGES_SETTLE)
              yield* Queue.clear(changes)
              const next = yield* call({ kind: "read" })
              if (next.kind === "success") yield* publish.live(next.overview)
            }
          }),
        send: (command) =>
          call(command).pipe(
            Effect.flatMap((result) =>
              result.kind === "success"
                ? publishAll(result.overview)
                : Effect.fail({
                    message:
                      result.kind === "refused"
                        ? result.message
                        : "That could not be done. Try again.",
                  }),
            ),
          ),
      } satisfies OuterClientComputerSetupService
    }),
  )

const path = "/gateway/v1/internal/users/me/computer-setup"

const OverviewResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: ComputerSetupOverviewSchema,
})
const RefusalSchema = Schema.Struct({
  error: Schema.Struct({ message: Schema.String }),
})

export const makeComputerSetupGatewayCommand =
  (input: { readonly request: ClientGatewayFetch }) =>
  (command: ComputerSetupCommand): Effect.Effect<ComputerSetupResult> =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise((signal) =>
        input.request(
          command.kind === "read"
            ? { method: "GET", path, signal }
            : command.kind === "change"
              ? {
                  method: "POST",
                  path: `${path}/${encodeURIComponent(command.pluginId)}`,
                  body: command.change,
                  signal,
                }
              : {
                  method: "POST",
                  path: `${path}/${encodeURIComponent(command.pluginId)}/password`,
                  body: {
                    computerId: command.computerId,
                    password: command.password,
                  },
                  signal,
                },
        ),
      )
      if (response.status === 400) {
        const refusal = Schema.decodeUnknownOption(RefusalSchema)(response.body)
        return {
          kind: "refused" as const,
          message:
            refusal._tag === "Some"
              ? refusal.value.error.message
              : "That could not be done. Try again.",
        }
      }
      if (response.status < 200 || response.status >= 300)
        return {
          kind: "failed" as const,
          failure: computerSetupUnavailable(),
        }
      const decoded = yield* Schema.decodeUnknownEffect(OverviewResponseSchema)(
        response.body,
      )
      return { kind: "success" as const, overview: decoded.data }
    }).pipe(
      Effect.timeout("3 minutes"),
      Effect.catch(() =>
        Effect.succeed({
          kind: "failed" as const,
          failure: computerSetupUnavailable(),
        }),
      ),
    )
