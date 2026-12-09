import type { ComputerSetupLiveSource } from "#computer-setup-data"
import { personComputersChanged } from "#internal/records-changed"
import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import { ComputerStorageReportSchema } from "@outer/gate/contracts/computer-setup"
import { Context, Effect, Layer, Schema, type Scope, Queue } from "effect"

import type { ClientGatewayFetch } from "#internal/gateway-request"

export const OuterClientComputerStorageUnavailable = Schema.TaggedStruct(
  "OuterClientComputerStorageUnavailable",
  {
    version: Schema.Literal(1),
    message: Schema.String,
  },
)
export type OuterClientComputerStorageUnavailable =
  typeof OuterClientComputerStorageUnavailable.Type

const NOT_CONNECTED =
  "Storage is unavailable while this Outer is not connected."

export const computerStorageUnavailable = (
  message: string = NOT_CONNECTED,
): OuterClientComputerStorageUnavailable => ({
  _tag: "OuterClientComputerStorageUnavailable",
  version: 1,
  message,
})

export const ComputerStorageResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("measured"),
    report: ComputerStorageReportSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("refused"), message: Schema.String }),
])
export type ComputerStorageResult = typeof ComputerStorageResultSchema.Type

export interface OuterClientComputerStorageService {
  readonly observe: (input: {
    readonly computerId: string
    readonly publish: ResourceObserverPublisher<ComputerStorageResult>
  }) => Effect.Effect<void, OuterClientComputerStorageUnavailable, Scope.Scope>
  readonly refresh: (
    computerId: string,
  ) => Effect.Effect<void, OuterClientComputerStorageUnavailable>
}

export class OuterClientComputerStorage extends Context.Service<
  OuterClientComputerStorage,
  OuterClientComputerStorageService
>()("@outer/client/internal/OuterClientComputerStorage") {}

export const ComputerStorageResource = Resource.define({
  id: "outer.computer-storage",
  input: Schema.Struct({
    version: Schema.Literal(1),
    computerId: Schema.String,
  }),
  value: ComputerStorageResultSchema,
  failure: OuterClientComputerStorageUnavailable,
  requires: [OuterClientComputerStorage] as const,
  key: {
    codec: Schema.String,
    select: (input) => input.computerId,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly version: 1; readonly computerId: string }
    readonly key: string
    readonly publish: ResourceObserverPublisher<ComputerStorageResult>
  }): Effect.Effect<
    void,
    OuterClientComputerStorageUnavailable,
    OuterClientComputerStorage | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* (yield* OuterClientComputerStorage).observe({
        computerId: input.input.computerId,
        publish: input.publish,
      })
    }),
})

const RefreshFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("computer-storage-failure"),
  message: Schema.String,
})

export const ComputerStorageRefreshAction = Action.define({
  id: "computer-storage.refresh",
  input: Schema.Struct({
    version: Schema.Literal(1),
    computerId: Schema.String,
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: RefreshFailureSchema,
  requires: [OuterClientComputerStorage],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true as const }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: (failure: typeof RefreshFailureSchema.Type) => ({
      label: failure.message,
    }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* (yield* OuterClientComputerStorage).refresh(input.computerId).pipe(
        Effect.mapError((cause) => ({
          version: 1 as const,
          _tag: "computer-storage-failure" as const,
          message: cause.message,
        })),
      )
      return { version: 1 as const }
    }),
})

export const makeComputerStorageLayer = (
  invoke: (input: {
    readonly computerId: string
    readonly refresh: boolean
  }) => Promise<ComputerStorageResult>,
  live?: ComputerSetupLiveSource,
) =>
  Layer.sync(OuterClientComputerStorage, () => {
    const subscribers = new Map<
      string,
      Set<ResourceObserverPublisher<ComputerStorageResult>>
    >()
    const read = (computerId: string, refresh: boolean) =>
      Effect.tryPromise(() => invoke({ computerId, refresh })).pipe(
        Effect.timeout("7 minutes"),
        Effect.mapError(() => computerStorageUnavailable()),
      )
    return {
      observe: ({ computerId, publish }) =>
        Effect.gen(function* () {
          const changes = yield* Queue.sliding<void>(1)
          const changed = () => {
            Queue.offerUnsafe(changes, undefined)
          }
          if (live !== undefined) {
            const release = live.subscribe((event) => {
              if (personComputersChanged(event)) changed()
            })
            const resume = live.subscribeResumed(changed)
            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                release()
                resume()
              }),
            )
          }
          const first = yield* read(computerId, false)
          yield* publish.initial(first)
          yield* publish.drain
          const held = subscribers.get(computerId) ?? new Set()
          subscribers.set(computerId, held)
          held.add(publish)
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              held.delete(publish)
            }),
          )
          if (
            live === undefined ||
            (first.kind === "measured" && first.report.thisComputer)
          )
            return yield* Effect.never
          for (;;) {
            yield* Queue.take(changes)
            yield* Effect.sleep("100 millis")
            yield* Queue.clear(changes)
            yield* read(computerId, false).pipe(
              Effect.flatMap((next) => publish.live(next)),
              Effect.ignore,
            )
          }
        }),
      refresh: (computerId) =>
        read(computerId, true).pipe(
          Effect.flatMap((result) =>
            result.kind === "refused"
              ? Effect.fail(computerStorageUnavailable(result.message))
              : Effect.forEach(
                  subscribers.get(computerId) ?? [],
                  (subscriber) => subscriber.live(result),
                  { discard: true },
                ),
          ),
        ),
    } satisfies OuterClientComputerStorageService
  })

const pathOf = (computerId: string) =>
  `/gateway/v1/internal/users/me/computer-storage/${encodeURIComponent(computerId)}`

const ReportResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: ComputerStorageReportSchema,
})
const RefusalSchema = Schema.Struct({
  data: Schema.Struct({ message: Schema.String }),
})

export const makeComputerStorageGatewayCommand =
  (input: { readonly request: ClientGatewayFetch }) =>
  (command: {
    readonly computerId: string
    readonly refresh: boolean
  }): Effect.Effect<ComputerStorageResult> =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise((signal) =>
        input.request({
          method: "GET",
          path: command.refresh
            ? `${pathOf(command.computerId)}?refresh=true`
            : pathOf(command.computerId),
          signal,
        }),
      )
      if (response.status === 400) {
        const refusal = Schema.decodeUnknownOption(RefusalSchema)(response.body)
        return {
          kind: "refused" as const,
          message:
            refusal._tag === "Some"
              ? refusal.value.data.message
              : "Storage could not be measured. Try again.",
        }
      }
      if (response.status < 200 || response.status >= 300)
        return {
          kind: "refused" as const,
          message: "Storage could not be measured. Try again.",
        }
      const decoded = yield* Schema.decodeUnknownEffect(ReportResponseSchema)(
        response.body,
      )
      return { kind: "measured" as const, report: decoded.data }
    }).pipe(
      Effect.timeout("7 minutes"),
      Effect.catch(() =>
        Effect.succeed({
          kind: "refused" as const,
          message: "Storage could not be measured. Try again.",
        }),
      ),
    )
