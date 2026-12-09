import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import {
  type AppPlaceInSpace,
  AppPlacesInSpaceResultSchema,
  AppPlacesListResultSchema,
  AppPlacesPairResultSchema,
} from "@outer/gate/contracts/app-place"
import { Context, Effect, Layer, Option, Schema, type Scope } from "effect"

import type { ClientGatewayFetch } from "#internal/gateway-request"
import { OuterClientSpacePlugins } from "#space-plugins-data"

export const OuterClientAppPlacesUnavailable = Schema.TaggedStruct(
  "OuterClientAppPlacesUnavailable",
  {
    version: Schema.Literal(1),
    reason: Schema.Literals(["app-places-unavailable"]),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientAppPlacesUnavailable =
  typeof OuterClientAppPlacesUnavailable.Type

export const appPlacesUnavailable = (): OuterClientAppPlacesUnavailable => ({
  _tag: "OuterClientAppPlacesUnavailable",
  version: 1,
  reason: "app-places-unavailable",
  redacted: true,
})

export type AppPlacesList = typeof AppPlacesListResultSchema.Type
export type AppPlacesPairing = typeof AppPlacesPairResultSchema.Type

export type AppPlacesCommand =
  | { readonly kind: "list" }
  | { readonly kind: "space"; readonly space: string }
  | { readonly kind: "pair"; readonly pluginId: string }

export type AppPlacesResult =
  | { readonly kind: "list"; readonly list: AppPlacesList }
  | {
      readonly kind: "space"
      readonly places: ReadonlyArray<AppPlaceInSpace>
    }
  | { readonly kind: "pair"; readonly pairing: AppPlacesPairing }
  | { readonly kind: "refused"; readonly message: string }
  | {
      readonly kind: "failed"
      readonly failure: OuterClientAppPlacesUnavailable
    }

export interface OuterClientAppPlacesService {
  readonly list: Effect.Effect<AppPlacesList, OuterClientAppPlacesUnavailable>
  readonly inSpace: (
    space: string,
  ) => Effect.Effect<
    ReadonlyArray<AppPlaceInSpace>,
    OuterClientAppPlacesUnavailable
  >
  readonly pair: (
    pluginId: string,
  ) => Effect.Effect<AppPlacesPairing, { readonly message: string }>
  readonly changed: Effect.Effect<void>
  readonly readAgain: Effect.Effect<void>
}

export class OuterClientAppPlaces extends Context.Service<
  OuterClientAppPlaces,
  OuterClientAppPlacesService
>()("@outer/client/OuterClientAppPlaces") {}

const LIST_KEY = "app-places" as const
const READ_AGAIN = "4 seconds"

export const OuterAppPlacesResource = Resource.define({
  id: "outer.app-places",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  value: AppPlacesListResultSchema,
  failure: OuterClientAppPlacesUnavailable,
  requires: [OuterClientAppPlaces] as const,
  key: {
    codec: Schema.Literal(LIST_KEY),
    select: () => LIST_KEY,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly version: 1 }
    readonly key: typeof LIST_KEY
    readonly publish: ResourceObserverPublisher<AppPlacesList>
  }): Effect.Effect<
    void,
    OuterClientAppPlacesUnavailable,
    OuterClientAppPlaces | Scope.Scope
  > =>
    Effect.gen(function* () {
      const places = yield* OuterClientAppPlaces
      const same = Schema.toEquivalence(AppPlacesListResultSchema)
      let shown = yield* places.list
      yield* input.publish.initial(shown)
      yield* input.publish.drain
      for (;;) {
        yield* Effect.race(Effect.sleep(READ_AGAIN), places.changed)
        const next = yield* places.list.pipe(Effect.option)
        if (Option.isNone(next) || same(shown, next.value)) continue
        shown = next.value
        yield* input.publish.live(shown)
      }
    }),
})

const InSpaceSchema = AppPlacesInSpaceResultSchema.fields.places

export const OuterSpaceAppPlacesResource = Resource.define({
  id: "outer.app-places.space",
  input: Schema.Struct({ version: Schema.Literal(1), space: Schema.String }),
  value: InSpaceSchema,
  failure: OuterClientAppPlacesUnavailable,
  requires: [OuterClientAppPlaces] as const,
  key: {
    codec: Schema.String,
    select: ({ space }) => space,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: { readonly version: 1; readonly space: string }
    readonly key: string
    readonly publish: ResourceObserverPublisher<ReadonlyArray<AppPlaceInSpace>>
  }): Effect.Effect<
    void,
    OuterClientAppPlacesUnavailable,
    OuterClientAppPlaces | Scope.Scope
  > =>
    Effect.gen(function* () {
      const places = yield* OuterClientAppPlaces
      const same = Schema.toEquivalence(InSpaceSchema)
      const read = places.inSpace(input.input.space)
      let shown = yield* read
      yield* input.publish.initial(shown)
      yield* input.publish.drain
      for (;;) {
        yield* Effect.race(Effect.sleep(READ_AGAIN), places.changed)
        const next = yield* read.pipe(Effect.option)
        if (Option.isNone(next) || same(shown, next.value)) continue
        shown = next.value
        yield* input.publish.live(shown)
      }
    }),
})

const FailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("app-places-failure"),
  message: Schema.String,
})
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
  _tag: "app-places-failure" as const,
  message: cause.message,
})

export const AppPlacePairAction = Action.define({
  id: "app-places.pair",
  input: Schema.Struct({
    version: Schema.Literal(1),
    pluginId: Schema.String,
  }),
  success: AppPlacesPairResultSchema,
  failure: FailureSchema,
  requires: [OuterClientAppPlaces],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      return yield* (yield* OuterClientAppPlaces)
        .pair(input.pluginId)
        .pipe(Effect.mapError(toFailure))
    }),
})

const PlacesSettingSchema = Schema.Struct({
  places: Schema.optional(Schema.Array(Schema.String)),
})

export const AppPlaceAttachAction = Action.define({
  id: "app-places.attach",
  input: Schema.Struct({
    version: Schema.Literal(1),
    pluginId: Schema.String,
    placeId: Schema.String,
    computerId: Schema.String,
    space: Schema.String,
    attached: Schema.Boolean,
  }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: FailureSchema,
  requires: [OuterClientSpacePlugins, OuterClientAppPlaces],
  concurrency: { policy: "serialize" },
  diagnostics,
  failurePresentation,
  run: ({ input }) =>
    Effect.gen(function* () {
      const spacePlugins = yield* OuterClientSpacePlugins
      const unsaved = (cause: { readonly message: string | null }) =>
        toFailure({
          message:
            cause.message ??
            "That Space's settings could not be changed. Try again from the Space's plugin settings.",
        })
      const read = yield* spacePlugins
        .command({ kind: "read", space: input.space })
        .pipe(Effect.mapError(unsaved))
      const settings = read.plugins.find(
        (plugin) => plugin.pluginId === input.pluginId,
      )?.settings
      const current = Option.match(
        Schema.decodeUnknownOption(PlacesSettingSchema)(settings ?? {}),
        { onNone: () => [], onSome: (decoded) => decoded.places ?? [] },
      )
      const entry = `${input.placeId}@${input.computerId}`
      const kept = current.filter(
        (placeId) => placeId !== input.placeId && placeId !== entry,
      )
      const places = input.attached ? [...kept, entry] : kept
      yield* spacePlugins
        .command({
          kind: "change",
          space: input.space,
          pluginId: input.pluginId,
          change: { kind: "settings", values: { places } },
        })
        .pipe(Effect.mapError(unsaved))
      yield* (yield* OuterClientAppPlaces).readAgain
      return { version: 1 as const }
    }),
})

export const makeAppPlacesLayer = (
  invoke: (command: AppPlacesCommand) => Promise<AppPlacesResult>,
) =>
  Layer.effect(
    OuterClientAppPlaces,
    Effect.gen(function* () {
      const nudges = new Set<() => void>()
      const readAgain = Effect.sync(() => {
        for (const nudge of nudges) nudge()
      })
      const call = (command: AppPlacesCommand) =>
        Effect.tryPromise(() => invoke(command)).pipe(
          Effect.timeout("1 minute"),
          Effect.catch(() =>
            Effect.succeed({
              kind: "failed",
              failure: appPlacesUnavailable(),
            } satisfies AppPlacesResult),
          ),
        )
      return {
        list: call({ kind: "list" }).pipe(
          Effect.flatMap((result) =>
            result.kind === "list"
              ? Effect.succeed(result.list)
              : Effect.fail(appPlacesUnavailable()),
          ),
        ),
        inSpace: (space) =>
          call({ kind: "space", space }).pipe(
            Effect.flatMap((result) =>
              result.kind === "space"
                ? Effect.succeed(result.places)
                : Effect.fail(appPlacesUnavailable()),
            ),
          ),
        pair: (pluginId) =>
          call({ kind: "pair", pluginId }).pipe(
            Effect.flatMap((result) =>
              result.kind === "pair"
                ? Effect.succeed(result.pairing)
                : Effect.fail({
                    message:
                      result.kind === "refused"
                        ? result.message
                        : "Pairing could not start. Try again.",
                  }),
            ),
            Effect.tap(() => readAgain),
          ),
        readAgain,
        changed: Effect.callback<void>((resume) => {
          const nudge = () => resume(Effect.void)
          nudges.add(nudge)
          return Effect.sync(() => {
            nudges.delete(nudge)
          })
        }),
      } satisfies OuterClientAppPlacesService
    }),
  )

const listPath = "/gateway/v1/internal/users/me/app-places"
const pairPath = "/gateway/v1/internal/users/me/app-places/pair"
const spacePath = (space: string) =>
  `/gateway/v1/internal/users/me/app-places/spaces/${encodeURIComponent(space)}`

const RefusalSchema = Schema.Struct({
  error: Schema.Struct({ message: Schema.String }),
})

export const makeAppPlacesGatewayCommand =
  (input: { readonly request: ClientGatewayFetch }) =>
  (command: AppPlacesCommand): Effect.Effect<AppPlacesResult> =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise((signal) =>
        input.request(
          command.kind === "list"
            ? { method: "GET", path: listPath, signal }
            : command.kind === "space"
              ? { method: "GET", path: spacePath(command.space), signal }
              : {
                  method: "POST",
                  path: pairPath,
                  body: { pluginId: command.pluginId },
                  signal,
                },
        ),
      )
      if (response.status === 400)
        return {
          kind: "refused" as const,
          message: Option.match(
            Schema.decodeUnknownOption(RefusalSchema)(response.body),
            {
              onNone: () => "That could not be done. Try again.",
              onSome: (refusal) => refusal.error.message,
            },
          ),
        }
      if (response.status < 200 || response.status >= 300)
        return { kind: "failed" as const, failure: appPlacesUnavailable() }
      if (command.kind === "list") {
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            ok: Schema.Literal(true),
            data: AppPlacesListResultSchema,
          }),
        )(response.body)
        return { kind: "list" as const, list: decoded.data }
      }
      if (command.kind === "space") {
        const decoded = yield* Schema.decodeUnknownEffect(
          Schema.Struct({
            ok: Schema.Literal(true),
            data: AppPlacesInSpaceResultSchema,
          }),
        )(response.body)
        return { kind: "space" as const, places: decoded.data.places }
      }
      const decoded = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ok: Schema.Literal(true),
          data: AppPlacesPairResultSchema,
        }),
      )(response.body)
      return { kind: "pair" as const, pairing: decoded.data }
    }).pipe(
      Effect.timeout("1 minute"),
      Effect.catch(() =>
        Effect.succeed({
          kind: "failed" as const,
          failure: appPlacesUnavailable(),
        }),
      ),
    )
