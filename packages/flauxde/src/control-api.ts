import { Data, Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import type { ScriptedModelControls } from "#flauxde/server"
import { CacheControlSchema } from "#flauxde/cache-reuse"
import { CONTROL_PATH } from "#flauxde/endpoints"
import { ScriptActionSchema, ScriptRulesSchema } from "#flauxde/script"

const CONTROL_BODY_MAX_BYTES = 4_194_304

const ScriptBodySchema = Schema.Struct({
  actions: Schema.Array(ScriptActionSchema),
})
const RulesBodySchema = Schema.Struct({ rules: ScriptRulesSchema })
const HoldBodySchema = Schema.Struct({
  enabled: Schema.Boolean,
  silent: Schema.optional(Schema.Boolean),
})
const RespondBodySchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
  actions: Schema.optional(Schema.Array(ScriptActionSchema)),
})
const StreamOpenBodySchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
  actions: Schema.optional(Schema.Array(ScriptActionSchema)),
  emit: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1024 })),
  ),
})
const StreamNextBodySchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
  count: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1024 })),
  ),
})
const StreamFinishBodySchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
})
const StreamCutBodySchema = Schema.Struct({
  requestId: Schema.NonEmptyString,
  error: Schema.optional(Schema.Boolean),
})

class ControlRefused extends Data.TaggedError("ControlRefused")<{
  readonly status: number
  readonly message: string
}> {}

type Decodable = Schema.Top & { readonly DecodingServices: never }

const body =
  <S extends Decodable>(schema: S) =>
  (request: HttpServerRequest.HttpServerRequest) =>
    request.json.pipe(
      Effect.provideService(
        HttpServerRequest.MaxBodySize,
        BigInt(CONTROL_BODY_MAX_BYTES),
      ),
      Effect.flatMap(Schema.decodeUnknownEffect(schema)),
      Effect.mapError(
        (cause) => new ControlRefused({ status: 400, message: String(cause) }),
      ),
    )

const refused = (error: { readonly _tag: string; readonly message: string }) =>
  new ControlRefused({
    status: error._tag === "ScriptedResponseRefused" ? 409 : 400,
    message: error.message,
  })

const answered = <
  E extends { readonly _tag: string; readonly message: string },
>(
  work: Effect.Effect<HttpServerResponse.HttpServerResponse, E>,
) =>
  work.pipe(
    Effect.catch((error) => {
      const refusal = error instanceof ControlRefused ? error : refused(error)
      return Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: { message: refusal.message } },
          { status: refusal.status },
        ),
      )
    }),
  )

const done = HttpServerResponse.empty({ status: 204 })

export function controlRoutes(controls: ScriptedModelControls) {
  const read = (path: string, value: Effect.Effect<object>) =>
    HttpRouter.add(
      "GET",
      `${CONTROL_PATH}/${path}`,
      Effect.map(value, (json) => HttpServerResponse.jsonUnsafe(json)),
    )
  const write = <
    S extends Decodable,
    E extends { readonly _tag: string; readonly message: string },
  >(
    path: string,
    schema: S,
    run: (input: S["Type"]) => Effect.Effect<void, E>,
  ) =>
    HttpRouter.add(
      "POST",
      `${CONTROL_PATH}/${path}`,
      (request: HttpServerRequest.HttpServerRequest) =>
        answered(
          body(schema)(request).pipe(Effect.flatMap(run), Effect.as(done)),
        ),
    )
  const writeJson = <
    S extends Decodable,
    E extends { readonly _tag: string; readonly message: string },
  >(
    path: string,
    schema: S,
    run: (input: S["Type"]) => Effect.Effect<object, E>,
  ) =>
    HttpRouter.add(
      "POST",
      `${CONTROL_PATH}/${path}`,
      (request: HttpServerRequest.HttpServerRequest) =>
        answered(
          body(schema)(request).pipe(
            Effect.flatMap(run),
            Effect.map((json) => HttpServerResponse.jsonUnsafe(json)),
          ),
        ),
    )
  return Layer.mergeAll(
    read("health", Effect.succeed({ ok: true })),
    read(
      "requests",
      Effect.map(controls.requests, (requests) => ({ requests })),
    ),
    read(
      "arrivals",
      Effect.all({
        arrivals: controls.arrivals,
        forgotten: controls.arrivalsForgotten,
      }),
    ),
    read(
      "pending",
      Effect.map(controls.pending, (pending) => ({ pending })),
    ),
    read(
      "unanswered",
      Effect.map(controls.unanswered, (unanswered) => ({ unanswered })),
    ),
    read(
      "streams",
      Effect.map(controls.streams, (streams) => ({ streams })),
    ),
    write("script", ScriptBodySchema, ({ actions }) =>
      controls.script(actions),
    ),
    write("rules", RulesBodySchema, ({ rules }) => controls.rules(rules)),
    write("hold", HoldBodySchema, ({ enabled, silent }) =>
      controls.hold(enabled, silent),
    ),
    write("cache", CacheControlSchema, (config) => controls.cache(config)),
    write("respond", RespondBodySchema, (input) => controls.respond(input)),
    writeJson("stream/open", StreamOpenBodySchema, (input) =>
      controls.streamOpen(input),
    ),
    writeJson("stream/next", StreamNextBodySchema, (input) =>
      controls.streamNext(input),
    ),
    writeJson("stream/finish", StreamFinishBodySchema, (input) =>
      controls.streamFinish(input),
    ),
    writeJson("stream/cut", StreamCutBodySchema, (input) =>
      controls.streamCut(input),
    ),
    HttpRouter.add("POST", `${CONTROL_PATH}/release`, () =>
      Effect.as(controls.release, done),
    ),
  )
}
