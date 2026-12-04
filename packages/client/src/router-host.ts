import { Context, Effect, Layer, Schema, Stream } from "effect"

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

const RoutePathnameSchema = Schema.String.check(
  Schema.makeFilter((pathname) =>
    pathname.startsWith("/") &&
    !pathname.includes("?") &&
    !pathname.includes("#") &&
    !pathname.includes("\\") &&
    !/[\u0000-\u001f\u007f]/u.test(pathname)
      ? undefined
      : "Expected a canonical absolute route pathname",
  ),
)

const RouteSearchSchema = Schema.String.check(
  Schema.makeFilter((search) =>
    (search === "" || search.startsWith("?")) &&
    !search.includes("#") &&
    !/[\u0000-\u001f\u007f]/u.test(search)
      ? undefined
      : "Expected an empty or canonical route search string",
  ),
)

export const OuterClientRouteDirectiveSchema = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeSafeIntegerSchema,
  disposition: Schema.Union([
    Schema.Struct({
      _tag: Schema.Literal("replace-route"),
      pathname: RoutePathnameSchema,
      search: RouteSearchSchema,
    }),
    Schema.Struct({
      _tag: Schema.Literal("refusal"),
      reason: Schema.Literals([
        "malformed-location",
        "unsupported-address",
        "retired-address",
      ]),
      redacted: Schema.Literal(true),
    }),
  ]),
})

export type OuterClientRouteDirective = Schema.Schema.Type<
  typeof OuterClientRouteDirectiveSchema
>

export const OuterClientRouteHostFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("route-host-failure"),
  reason: Schema.Literals([
    "directive-source-failed",
    "history-failed",
    "storage-failed",
    "listener-failed",
  ]),
  redacted: Schema.Literal(true),
})

export type OuterClientRouteHostFailure = Schema.Schema.Type<
  typeof OuterClientRouteHostFailureSchema
>

export type OuterClientWebDesktopRouteDirectiveSourceValue =
  | Readonly<{
      version: 1
      kind: "web"
    }>
  | Readonly<{
      version: 1
      kind: "desktop"
      initialDirective: Effect.Effect<
        OuterClientRouteDirective,
        OuterClientRouteHostFailure
      >
      directives: Stream.Stream<
        OuterClientRouteDirective,
        OuterClientRouteHostFailure
      >
      directivesInstalled: Effect.Effect<void, OuterClientRouteHostFailure>
    }>

export class OuterClientWebDesktopRouteDirectiveSource extends Context.Service<
  OuterClientWebDesktopRouteDirectiveSource,
  OuterClientWebDesktopRouteDirectiveSourceValue
>()("@outer/client/router-host/OuterClientWebDesktopRouteDirectiveSource") {}

const decodeDirectiveEffect = (directive: unknown) =>
  Schema.decodeUnknownEffect(OuterClientRouteDirectiveSchema, {
    onExcessProperty: "error",
  })(directive).pipe(
    Effect.mapError(() => routeHostFailure("directive-source-failed")),
  )

export const makeOuterClientWebRouteDirectiveSourceLayer: Layer.Layer<OuterClientWebDesktopRouteDirectiveSource> =
  Layer.succeed(
    OuterClientWebDesktopRouteDirectiveSource,
    Object.freeze({ version: 1, kind: "web" }),
  )

export const makeOuterClientDesktopRouteDirectiveSourceLayer = (input: {
  readonly initialDirective: Effect.Effect<
    OuterClientRouteDirective,
    OuterClientRouteHostFailure
  >
  readonly directives: Stream.Stream<
    OuterClientRouteDirective,
    OuterClientRouteHostFailure
  >
  readonly directivesInstalled: Effect.Effect<void, OuterClientRouteHostFailure>
}): Layer.Layer<OuterClientWebDesktopRouteDirectiveSource> =>
  Layer.succeed(
    OuterClientWebDesktopRouteDirectiveSource,
    Object.freeze({
      version: 1,
      kind: "desktop",
      initialDirective: input.initialDirective.pipe(
        Effect.flatMap(decodeDirectiveEffect),
      ),
      directives: input.directives.pipe(
        Stream.mapEffect(decodeDirectiveEffect),
      ),
      directivesInstalled: input.directivesInstalled,
    }),
  )

const routeHostFailure = (
  reason: OuterClientRouteHostFailure["reason"],
): OuterClientRouteHostFailure =>
  Object.freeze({
    version: 1,
    _tag: "route-host-failure",
    reason,
    redacted: true,
  })
