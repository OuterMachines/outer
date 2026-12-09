import { Resource, type ResourceObserverPublisher } from "@outer/constellation"
import { Context, Effect, Layer, Schema, type Scope } from "effect"

import { ImageSelectionSchema } from "@outer/gate/contracts/images"
import type { ClientGatewayFetch } from "#internal/gateway-request"

type ImageSelection = typeof ImageSelectionSchema.Type

export const OuterClientImageServicesUnavailable = Schema.TaggedStruct(
  "OuterClientImageServicesUnavailable",
  {
    version: Schema.Literal(1),
    redacted: Schema.Literal(true),
  },
)
export type OuterClientImageServicesUnavailable =
  typeof OuterClientImageServicesUnavailable.Type

export const imageServicesUnavailable =
  (): OuterClientImageServicesUnavailable => ({
    _tag: "OuterClientImageServicesUnavailable",
    version: 1,
    redacted: true,
  })

export interface OuterClientImageServicesService {
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<ImageSelection>
  }) => Effect.Effect<void, OuterClientImageServicesUnavailable, Scope.Scope>
}

export class OuterClientImageServices extends Context.Service<
  OuterClientImageServices,
  OuterClientImageServicesService
>()("@outer/client/internal/OuterClientImageServices") {}

export const OuterImageServicesResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  refreshKey: Schema.optional(Schema.String),
})

export const OuterImageServicesResource = Resource.define({
  id: "outer.images.selection",
  input: OuterImageServicesResourceInputSchema,
  value: ImageSelectionSchema,
  failure: OuterClientImageServicesUnavailable,
  requires: [OuterClientImageServices] as const,
  key: {
    codec: Schema.String,
    select: (input) => `images:${input.refreshKey ?? ""}`,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterImageServicesResourceInputSchema.Type
    readonly key: string
    readonly publish: ResourceObserverPublisher<ImageSelection>
  }): Effect.Effect<
    void,
    OuterClientImageServicesUnavailable,
    OuterClientImageServices | Scope.Scope
  > =>
    Effect.gen(function* () {
      yield* (yield* OuterClientImageServices).observe({
        publish: input.publish,
      })
    }),
})

export const ImageServicesResultSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("success"),
    selection: ImageSelectionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    failure: OuterClientImageServicesUnavailable,
  }),
])
export type ImageServicesResult = typeof ImageServicesResultSchema.Type

export type ImageServicesCommand = { readonly kind: "list" }

export const makeImageServicesLayer = (
  invoke: (command: ImageServicesCommand) => Promise<ImageServicesResult>,
) =>
  Layer.succeed(OuterClientImageServices, {
    observe: ({ publish }) =>
      Effect.gen(function* () {
        const result = yield* Effect.tryPromise(() =>
          invoke({ kind: "list" }),
        ).pipe(
          Effect.timeout("2 minutes"),
          Effect.flatMap(Schema.decodeUnknownEffect(ImageServicesResultSchema)),
          Effect.mapError(imageServicesUnavailable),
        )
        if (result.kind === "failed") return yield* Effect.fail(result.failure)
        yield* publish.initial(result.selection)
        yield* publish.drain
        return yield* Effect.never
      }),
  })

const imagesPath = "/gateway/v1/internal/users/me/images"

export const makeImageServicesGatewayCommand =
  (input: { readonly request: ClientGatewayFetch }) =>
  (_command: ImageServicesCommand): Effect.Effect<ImageServicesResult> =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise((signal) =>
        input.request({ method: "GET", path: imagesPath, signal }),
      )
      if (response.status < 200 || response.status >= 300)
        return yield* Effect.fail(imageServicesUnavailable())
      const result = yield* Schema.decodeUnknownEffect(
        Schema.Struct({
          ok: Schema.Literal(true),
          data: ImageSelectionSchema,
        }),
      )(response.body)
      return { kind: "success" as const, selection: result.data }
    }).pipe(
      Effect.timeout("25 seconds"),
      Effect.catch(() =>
        Effect.succeed({
          kind: "failed" as const,
          failure: imageServicesUnavailable(),
        }),
      ),
    )
