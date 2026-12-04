import { Effect, Option, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"

export const GATEWAY_START_FAILURE_FILE_ENV = "OUTER_GATEWAY_START_FAILURE_FILE"

const GatewayStartFailureSchema = Schema.Struct({
  code: Schema.String,
  message: Schema.Trim.check(Schema.isMinLength(1)),
})
export type GatewayStartFailure = Schema.Schema.Type<
  typeof GatewayStartFailureSchema
>

const GatewayStartFailureJson = Schema.fromJsonString(GatewayStartFailureSchema)

const DATA_REFUSAL_CODES: ReadonlySet<string> = new Set([
  "substrate_current_schema_refused",
  "substrate_current_schema_update_failed",
])

export const gatewayRefusedItsData = (failure: GatewayStartFailure) =>
  DATA_REFUSAL_CODES.has(failure.code)

const failureCode = (error: unknown) =>
  Predicate.hasProperty(error, "code") && Predicate.isString(error.code)
    ? error.code
    : Predicate.hasProperty(error, "_tag") && Predicate.isString(error._tag)
      ? error._tag
      : "unknown"

export const gatewayStartFailureMessage = (
  error: unknown,
): Option.Option<string> =>
  Predicate.hasProperty(error, "message") && Predicate.isString(error.message)
    ? Option.some(error.message)
    : Option.none()

export function recordGatewayStartFailure(input: {
  readonly error: unknown
  readonly message: string
}) {
  return Effect.gen(function* () {
    const target = process.env[GATEWAY_START_FAILURE_FILE_ENV]?.trim()
    if (!target) return
    const fileSystem = yield* FileSystem
    const encoded = yield* Schema.encodeEffect(GatewayStartFailureJson)({
      code: failureCode(input.error),
      message: input.message,
    })
    yield* fileSystem.writeFileString(target, encoded, { mode: 0o600 })
  }).pipe(Effect.ignore)
}

export function readGatewayStartFailure(target: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    if (!(yield* fileSystem.exists(target))) return Option.none()
    const text = yield* fileSystem.readFileString(target)
    return Option.some(
      yield* Schema.decodeUnknownEffect(GatewayStartFailureJson)(text),
    )
  }).pipe(Effect.orElseSucceed(() => Option.none<GatewayStartFailure>()))
}

export function clearGatewayStartFailure(target: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    yield* fileSystem.remove(target, { force: true })
  }).pipe(Effect.ignore)
}
