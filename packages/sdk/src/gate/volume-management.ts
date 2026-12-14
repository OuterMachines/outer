import {
  VolumeInputSchema,
  VolumeResultSchema,
  VolumeListSchema,
  type VolumeInput,
  type VolumeList,
  type VolumeResult,
} from "@outer/gate/contracts/volume"
import { Data, Effect, Schema } from "effect"
import {
  requestOuterGatewayInternalJson,
  type OuterGatewayTransportClient,
} from "#gate/gateway-client"

type Action = VolumeInput["action"]
type ForAction<
  A extends Action,
  V extends VolumeInput = VolumeInput,
> = V extends VolumeInput
  ? A extends V["action"]
    ? Omit<V, "protocol" | "action">
    : never
  : never
type Options<A extends Action> = { readonly folderId: string } & ForAction<A>
type Control<A extends Action, R extends VolumeResult> = (
  input: Options<A>,
) => Promise<R>
type Details = Extract<VolumeResult, { family: "volume" }>
type Result<K extends string> = Extract<VolumeResult, { kind: K }>
const details = (value: VolumeResult): value is Details => "family" in value
const replication = (value: VolumeResult): value is Result<"replication"> =>
  "kind" in value && value.kind === "replication"
const revoked = (value: VolumeResult): value is Result<"revoked"> =>
  "kind" in value && value.kind === "revoked"
const pending = (value: VolumeResult): value is Result<"pending"> =>
  "kind" in value && value.kind === "pending"
const review = (value: VolumeResult): value is Result<"manifest" | "piece"> =>
  "kind" in value && (value.kind === "manifest" || value.kind === "piece")
const discarded = (value: VolumeResult): value is Result<"discarded"> =>
  "kind" in value && value.kind === "discarded"
const progress = (
  value: VolumeResult,
): value is Result<"stage" | "published"> =>
  "kind" in value && (value.kind === "stage" || value.kind === "published")
const verified = (value: VolumeResult): value is Result<"verified"> =>
  "kind" in value && value.kind === "verified"
const status = (
  value: VolumeResult,
): value is Result<"stage" | "published" | "absent"> =>
  progress(value) || ("kind" in value && value.kind === "absent")
const ownerWrite = (
  value: VolumeResult,
): value is Result<"stage" | "published" | "verified" | "removed"> =>
  progress(value) ||
  verified(value) ||
  ("kind" in value && value.kind === "removed")
function matchesOperation(
  folderId: string,
  body: VolumeInput,
  result: VolumeResult,
) {
  switch (body.action) {
    case "register":
    case "rename":
      return (
        details(result) &&
        result.resource.id === folderId &&
        result.displayName === body.displayName &&
        (body.action === "register"
          ? result.registrationSource === (body.destination ?? result.here)
          : result.generation === body.generation)
      )
    case "revoke":
      return (
        revoked(result) &&
        result.operationId === body.operationId &&
        result.generation === body.generation
      )
    case "replicate":
    case "advance":
    case "move":
    case "abort":
      return (
        replication(result) &&
        result.move.operationId === body.operationId &&
        result.move.generation === body.generation &&
        (body.action !== "replicate" ||
          result.move.destination === body.destination)
      )
    default:
      return true
  }
}
class VolumeReplyMismatch extends Data.TaggedError("VolumeReplyMismatch")<{
  readonly action: string
}> {}
const exact = { onExcessProperty: "error" } as const
const volumeId = Schema.decodeUnknownEffect(
  Schema.String.check(Schema.isPattern(/^volume:[a-z0-9-]{16,80}$/u)),
)
const path = "/gateway/v1/internal/space-folders/"

export function ownerVolumes(gateway: OuterGatewayTransportClient) {
  const request = <A, I>(
    schema: Schema.Codec<A, I>,
    suffix: string,
    body?: VolumeInput,
  ) =>
    Effect.tryPromise({
      try: () =>
        requestOuterGatewayInternalJson(
          body
            ? { client: gateway, method: "POST", path: path + suffix, body }
            : { client: gateway, method: "GET", path: path + suffix },
        ),
      catch: (cause) => cause,
    }).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(
          Schema.Struct({ ok: Schema.Literal(true), data: schema }),
          exact,
        ),
      ),
      Effect.map((result) => result.data),
    )
  const send =
    <A extends Action, R extends VolumeResult>(
      action: A,
      accept: (value: VolumeResult) => value is R,
    ): Control<A, R> =>
    ({ folderId, ...input }: Options<A>) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const id = yield* volumeId(folderId)
          const operation = yield* Schema.decodeUnknownEffect(
            VolumeInputSchema,
            exact,
          )({ ...input, protocol: 1, action })
          const result = yield* request(
            VolumeResultSchema,
            encodeURIComponent(id) + "/volume",
            operation,
          )
          if ("_tag" in result) return yield* Effect.fail(result)
          if (!accept(result) || !matchesOperation(id, operation, result))
            return yield* Effect.fail(new VolumeReplyMismatch({ action }))
          return result
        }),
      )
  return {
    list: (): Promise<VolumeList> =>
      Effect.runPromise(request(VolumeListSchema, "volumes")),
    register: send("register", details),
    rename: send("rename", details),
    revoke: send("revoke", revoked),
    describe: (folderId: string): Promise<Details> =>
      send("describe", details)({ folderId }),
    replicate: send("replicate", replication),
    advance: send("advance", replication),
    move: send("move", replication),
    abort: send("abort", replication),
    moveAt: send("moveAt", replication),
    pending: send("pending", pending),
    review: send("review", review),
    discard: send("discard", discarded),
    uploads: {
      begin: send("begin", progress),
      put: send("put", verified),
      progress: send("progress", progress),
      accept: send("accept", progress),
      commit: send("commit", progress),
      cancel: send("cancel", progress),
      getCommit: send("getCommit", status),
      writeAtHost: send("writeAtHost", ownerWrite),
    },
  }
}
