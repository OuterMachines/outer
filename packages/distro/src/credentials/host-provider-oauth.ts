import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { StreamingHash } from "@outer/services/streaming-hash"
import {
  HostOAuthFetch,
  makeHostOAuthHttp,
} from "#outer/credentials/host-oauth-http"
import { outerRuntimeRoots } from "#outer/runtime/storage-roots"
import type {
  PluginProviderOAuthCredentials,
  PluginProviderOAuthLoginCallbacks,
} from "@outer/authoring"
import {
  CredentialProviderCheckRefusal,
  type CredentialProviderOAuthRefusalReason,
  CredentialProviderOAuthRefusalReasonSchema,
  CredentialProviderOAuthRefusal,
  decodeCredentialProviderCheckRefusal,
  decodeCredentialProviderOAuthRefusal,
} from "@outer/services/provider-auth"
import { PluginCredentialOperationSchema } from "@outer/gate/contracts/plugin-host-declarations"
import {
  Cause,
  Data,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Schema,
} from "effect"
import { CommitIdentitySchema } from "@outer/gate/contracts/folder-commits"
import { sha256Hex } from "#outer/crypto/hash"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  ProductDistributionService,
  type ProductDistribution,
} from "#outer/distribution/product-distribution"
import { GatewayProviderOAuthCredentialSchema } from "#outer/gateway/http/types"
import {
  isBuiltInPluginArtifact,
  validatePluginArtifact,
} from "#outer/plugins/artifact-validator"
import {
  openPluginHostAdapter,
  pluginHostKey,
} from "#outer/runtime/services/plugin-runtime/plugin-hosts"
import * as Crypto from "@outer/utils/crypto"

const HOST_OAUTH_OPERATION_RECEIPT_SCHEMA_VERSION =
  "host-oauth-operation-receipt.v1" as const

const HostOAuthReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal(HOST_OAUTH_OPERATION_RECEIPT_SCHEMA_VERSION),
  operationId: Schema.String,
  adapterId: Schema.NullOr(Schema.String),
  artifactFingerprint: Schema.String,
  personId: Schema.String,
  providerId: Schema.String,
  operation: PluginCredentialOperationSchema,
  outcome: Schema.Literals([
    "credentials_acquired",
    "credentials_refreshed",
    "account_checked",
    "account_removed",
    "refused",
  ]),
  reason: Schema.NullOr(
    Schema.Literals([
      "unsupported_operation",
      "artifact_mismatch",
      "operation_failed",
      "cancelled",
      "timeout",
      "replay_refused",
      "route_refused",
      "response_too_large",
      "request_too_large",
      "authorization_denied",
      "authorization_expired",
      "rate_limited",
      "sign_in_unavailable",
      "refresh_refused",
      "check_refused",
    ]),
  ),
  completedAt: Schema.String,
})
type HostOAuthReceipt = typeof HostOAuthReceiptSchema.Type
export class HostOAuthOperationError extends Data.TaggedError(
  "HostOAuthOperationError",
)<{
  readonly message: string
  readonly receipt: HostOAuthReceipt
}> {}

const AuthInfoSchema = Schema.Struct({
  url: Schema.String,
  instructions: Schema.optional(Schema.String),
  form: Schema.optional(
    Schema.Record(Schema.String, Schema.String.check(Schema.isMaxLength(8192))),
  ),
})
const DeviceCodeSchema = Schema.Struct({
  userCode: Schema.String,
  verificationUri: Schema.String,
  intervalSeconds: Schema.optional(Schema.Number),
  expiresInSeconds: Schema.optional(Schema.Number),
})
const PromptSchema = Schema.Struct({
  message: Schema.String,
  placeholder: Schema.optional(Schema.String),
  allowEmpty: Schema.optional(Schema.Boolean),
})
const SelectPromptSchema = Schema.Struct({
  message: Schema.String,
  options: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String }),
  ),
})
const HostedFetchSchema = Schema.Struct({
  url: Schema.String,
  method: Schema.String,
  headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
  body: Schema.String,
})
const CredentialsSchema = Schema.Struct({
  ...GatewayProviderOAuthCredentialSchema.fields,
  type: Schema.optional(Schema.Literal("oauth")),
  refresh: Schema.String,
  expires: Schema.Number,
  scopes: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(256))).check(
      Schema.isMaxLength(256),
    ),
  ),
  commitIdentity: Schema.optional(CommitIdentitySchema),
})
const CheckResultSchema = Schema.Struct({
  identity: Schema.String.check(
    Schema.isTrimmed(),
    Schema.isMinLength(1),
    Schema.isMaxLength(256),
  ),
  label: Schema.optional(
    Schema.String.check(
      Schema.isTrimmed(),
      Schema.isMinLength(1),
      Schema.isMaxLength(256),
    ),
  ),
  scopes: Schema.optional(
    Schema.Array(Schema.String.check(Schema.isMaxLength(256))).check(
      Schema.isMaxLength(256),
    ),
  ),
  commitIdentity: Schema.optional(CommitIdentitySchema),
})
const maximumCredentialBytes = 64 * 1024
const refreshRefusedStatuses = new Set([400, 401, 403])
const isBareArtifactFingerprint = Schema.is(
  Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
)
const refusalMessages = {
  authorization_denied: "Sign-in was denied. Start again to try once more.",
  authorization_expired:
    "The sign-in code expired before it was approved. Start again for a new code.",
  rate_limited:
    "Too many sign-in attempts right now. Wait a minute, then start again.",
  sign_in_unavailable:
    "Device code sign-in is turned off for this account. Turn it on in the account's security settings, then start again.",
} satisfies Record<CredentialProviderOAuthRefusalReason, string>

const isRefusalReason = Schema.is(CredentialProviderOAuthRefusalReasonSchema)

function refusalMessage(reason: NonNullable<HostOAuthReceipt["reason"]>) {
  return isRefusalReason(reason)
    ? refusalMessages[reason]
    : "The enrolled host OAuth operation did not complete."
}

export type SignInRequest = {
  readonly scopes?: ReadonlyArray<string>
  readonly loginHint?: string
  readonly client?: { readonly id: string; readonly secret: string }
}

type SignInArgs = {
  scopes?: Array<string>
  loginHint?: string
  client?: { id: string; secret: string }
}

const signInArgs = (login: SignInRequest | undefined) => {
  const args: SignInArgs = {}
  if (login?.scopes !== undefined) args.scopes = [...login.scopes]
  if (login?.loginHint !== undefined) args.loginHint = login.loginHint
  if (login?.client !== undefined) args.client = { ...login.client }
  return args
}

type HostOAuthBinding = {
  readonly pluginId: string
  readonly artifactFingerprint: string
  readonly targetKind: "providerAuth" | "credentialProviderRegistry"
  readonly targetProviderId: string
  readonly subjectProviderId: string
  readonly personId: string
}

function enrollmentFor(
  distribution: ProductDistribution,
  binding: HostOAuthBinding,
  operation: HostOAuthReceipt["operation"],
) {
  return distribution.credentialOperationAdapters.find(
    (adapter) =>
      adapter.pluginId === binding.pluginId &&
      adapter.artifactFingerprint === binding.artifactFingerprint &&
      adapter.targetKind === binding.targetKind &&
      adapter.targetProviderId === binding.targetProviderId &&
      adapter.subjectProviderIds.includes(binding.subjectProviderId) &&
      adapter.operations.includes(operation),
  )
}

export function makeEnrolledHostOAuthAdapter(source: HostOAuthBinding) {
  const binding = {
    ...source,
    artifactFingerprint: isBareArtifactFingerprint(source.artifactFingerprint)
      ? `sha256:${source.artifactFingerprint}`
      : source.artifactFingerprint,
  }
  return Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const crypto = yield* Crypto.Crypto
    const streamingHash = yield* StreamingHash
    const hostFetch = yield* HostOAuthFetch
    const usedOperations = new Set<string>()
    const services = Layer.mergeAll(
      Layer.succeed(FileSystem.FileSystem, fs),
      Layer.succeed(Path.Path, path),
      Layer.succeed(Crypto.Crypto, crypto),
      Layer.succeed(StreamingHash, streamingHash),
    )

    const run = (request: {
      readonly operationId: string
      readonly operation: HostOAuthReceipt["operation"]
      readonly callbacks?: PluginProviderOAuthLoginCallbacks
      readonly credentials?: PluginProviderOAuthCredentials
      readonly secret?: string
      readonly fields?: Readonly<Record<string, string>>
      readonly identity?: string
      readonly signal?: AbortSignal
      readonly login?: SignInRequest
    }) =>
      Effect.gen(function* () {
        const signal = request.signal ?? request.callbacks?.signal
        const adapter = enrollmentFor(distribution, binding, request.operation)
        const receipt = (
          outcome: HostOAuthReceipt["outcome"],
          reason: HostOAuthReceipt["reason"],
        ) => ({
          schemaVersion: HOST_OAUTH_OPERATION_RECEIPT_SCHEMA_VERSION,
          operationId: request.operationId,
          adapterId: adapter?.adapterId ?? null,
          artifactFingerprint: binding.artifactFingerprint,
          personId: binding.personId,
          providerId: binding.subjectProviderId,
          operation: request.operation,
          outcome,
          reason,
          completedAt: new Date().toISOString(),
        })
        const publish = (completed: HostOAuthReceipt) =>
          Effect.gen(function* () {
            const receiptId = `host-oauth-receipt:${yield* sha256Hex([canonicalJson(completed)])}`
            yield* Effect.logInfo("host_credential_operation_completed", {
              receiptId,
              ...completed,
            })
            return receiptId
          }).pipe(Effect.provideService(Crypto.Crypto, crypto), Effect.orDie)
        const refuse = (
          reason: NonNullable<HostOAuthReceipt["reason"]>,
          message?: string,
        ) =>
          Effect.gen(function* () {
            const refused = receipt("refused", reason)
            yield* publish(refused)
            return yield* Effect.fail(
              new HostOAuthOperationError({
                message: message ?? refusalMessage(reason),
                receipt: refused,
              }),
            )
          })
        if (usedOperations.has(request.operationId))
          return yield* refuse("replay_refused")
        usedOperations.add(request.operationId)
        if (
          !binding.personId.trim() ||
          !adapter ||
          adapter.targetKind !== "credentialProviderRegistry"
        )
          return yield* refuse("unsupported_operation")
        const plugin = distribution.plugins.find(
          (candidate) =>
            candidate.packageName === adapter.pluginPackageName &&
            candidate.pluginJson.id === binding.pluginId &&
            `sha256:${candidate.integrity.artifactFingerprint}` ===
              binding.artifactFingerprint,
        )
        if (!plugin) return yield* refuse("artifact_mismatch")
        const validation = {
          builtIn: isBuiltInPluginArtifact({
            plugins: distribution.plugins,
            artifactFingerprint: plugin.integrity.artifactFingerprint,
          }),
        }
        if (signal?.aborted) return yield* refuse("cancelled")
        const routes =
          adapter.httpRoutes?.filter(
            (route) =>
              route.subjectProviderId === binding.subjectProviderId &&
              route.operation === request.operation,
          ) ?? []
        if (routes.length === 0) return yield* refuse("unsupported_operation")
        const controller = new AbortController()
        const http = yield* makeHostOAuthHttp({
          routes,
          signal: controller.signal,
          fetch: hostFetch,
        })
        const execute = Effect.gen(function* () {
          const cancel = () => controller.abort()
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              signal?.addEventListener("abort", cancel, {
                once: true,
              }),
            ),
            () =>
              Effect.sync(() => {
                controller.abort()
                signal?.removeEventListener("abort", cancel)
              }),
          )
          const raw = {
            manifest: yield* fs.readFileString(
              path.join(plugin.sourceRoot, "plugin.json"),
            ),
            contributions: yield* fs.readFileString(
              path.join(plugin.sourceRoot, "contributions.json"),
            ),
            integrity: yield* fs.readFileString(
              path.join(plugin.sourceRoot, "integrity.json"),
            ),
          }
          yield* validatePluginArtifact(
            {
              rootPath: plugin.sourceRoot,
              manifest: plugin.pluginJson,
              contributions: plugin.contributions,
              integrity: plugin.integrity,
              raw,
            },
            validation,
          ).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : refuse("artifact_mismatch"),
            ),
          )
          const cacheRoot = path.join(
            outerRuntimeRoots(path).storeRoot,
            "host-credential-adapters",
          )
          const artifactRoot = path.join(
            cacheRoot,
            plugin.integrity.artifactFingerprint,
          )
          yield* fs.makeDirectory(cacheRoot, { recursive: true, mode: 0o700 })
          if (!(yield* fs.exists(artifactRoot))) {
            const stagingRoot = yield* Effect.acquireRelease(
              fs.makeTempDirectory({
                directory: cacheRoot,
                prefix: ".staging-",
              }),
              (root) =>
                fs
                  .remove(root, { recursive: true, force: true })
                  .pipe(
                    Effect.catchCause((cause) =>
                      Cause.hasInterruptsOnly(cause)
                        ? Effect.interrupt
                        : Effect.logWarning(
                            "A sign-in's temporary folder was not removed.",
                            { cause },
                          ),
                    ),
                  ),
            )
            for (const [relativePath, integrity] of Object.entries(
              plugin.integrity.files,
            )) {
              const bytes = yield* fs.readFile(
                path.join(plugin.sourceRoot, relativePath),
              )
              if (
                bytes.byteLength !== integrity.bytes ||
                (yield* sha256Hex([bytes])) !== integrity.sha256
              )
                return yield* refuse("artifact_mismatch")
              const target = path.join(stagingRoot, relativePath)
              yield* fs.makeDirectory(path.dirname(target), {
                recursive: true,
                mode: 0o700,
              })
              yield* fs.writeFile(target, bytes)
            }
            yield* fs.writeFileString(
              path.join(stagingRoot, "integrity.json"),
              raw.integrity,
            )
            const publication = yield* fs
              .rename(stagingRoot, artifactRoot)
              .pipe(Effect.result)
            if (
              publication._tag === "Failure" &&
              !(yield* fs.exists(artifactRoot))
            )
              return yield* Effect.fail(publication.failure)
          }
          yield* validatePluginArtifact(
            {
              rootPath: artifactRoot,
              manifest: plugin.pluginJson,
              contributions: plugin.contributions,
              integrity: plugin.integrity,
              raw,
            },
            validation,
          ).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : refuse("artifact_mismatch"),
            ),
          )
          const entrypoint = path.resolve(
            artifactRoot,
            plugin.pluginJson.entrypoint,
          )
          const hosted = yield* Effect.acquireRelease(
            openPluginHostAdapter({
              key: pluginHostKey({
                target: { kind: "built", modulePath: entrypoint },
                artifactFingerprint: plugin.integrity.artifactFingerprint,
              }),
              pluginId: `${binding.pluginId} sign-in`,
              placement: "own",
              adapter: {
                kind: "credential-registry",
                modulePath: entrypoint,
                serviceId: adapter.targetProviderId,
                context: {
                  personId: binding.personId,
                  providerIds: [binding.subjectProviderId],
                  credentialProfiles: [],
                },
              },
            }),
            (opened) => opened.close,
          )
          const fetch = (args: GatewayUnknownValue) =>
            Effect.gen(function* () {
              const request =
                yield* Schema.decodeUnknownEffect(HostedFetchSchema)(args)
              const response = yield* Effect.tryPromise(() =>
                http.request(request.url, {
                  method: request.method,
                  headers: request.headers.map(([name, value]) => [
                    name,
                    value,
                  ]),
                  ...(request.body.length === 0
                    ? {}
                    : { body: Buffer.from(request.body, "base64") }),
                }),
              )
              const body = new Uint8Array(
                yield* Effect.tryPromise(() => response.arrayBuffer()),
              )
              return {
                status: response.status,
                statusText: response.statusText,
                headers: [...response.headers],
                body: Buffer.from(body).toString("base64"),
              }
            })
          const callbacks = request.callbacks
          const relay =
            <A>(
              schema: Schema.Codec<A, GatewayUnknownValue>,
              run: (
                offered: PluginProviderOAuthLoginCallbacks,
                input: A,
              ) =>
                | Promise<string | undefined | void>
                | string
                | undefined
                | void,
            ) =>
            (args: GatewayUnknownValue) =>
              Effect.gen(function* () {
                if (callbacks === undefined)
                  return yield* Effect.fail(
                    new Error("The sign-in offers no callbacks."),
                  )
                const input = yield* Schema.decodeUnknownEffect(schema)(args)
                const answered = yield* Effect.tryPromise(async () =>
                  run(callbacks, input),
                )
                return Predicate.isString(answered) ? answered : null
              })
          const hostedCall =
            request.operation === "account.check"
              ? request.secret === undefined
                ? yield* refuse("unsupported_operation")
                : hosted.call({
                    method: "check",
                    args: {
                      providerId: binding.subjectProviderId,
                      secret: request.secret,
                      fields: { ...request.fields },
                    },
                    callbacks: { fetch },
                    signal: controller.signal,
                  })
              : request.operation === "account.remove"
                ? request.secret === undefined || request.identity === undefined
                  ? yield* refuse("unsupported_operation")
                  : hosted.call({
                      method: "remove",
                      args: {
                        providerId: binding.subjectProviderId,
                        secret: request.secret,
                        identity: request.identity,
                      },
                      callbacks: { fetch },
                      signal: controller.signal,
                    })
                : request.operation === "oauth.login"
                  ? callbacks === undefined
                    ? yield* refuse("unsupported_operation")
                    : hosted.call({
                        method: "login",
                        args: {
                          providerId: binding.subjectProviderId,
                          callbacks: Object.entries(callbacks).flatMap(
                            ([name, value]) =>
                              Predicate.isFunction(value) ? [name] : [],
                          ),
                          ...(callbacks.returnUrl === undefined
                            ? {}
                            : { returnUrl: callbacks.returnUrl }),
                          ...signInArgs(request.login),
                        },
                        callbacks: {
                          fetch,
                          onAuth: relay(AuthInfoSchema, (offered, info) =>
                            offered.onAuth(
                              info.form === undefined
                                ? info
                                : { ...info, form: { ...info.form } },
                            ),
                          ),
                          onReturn: relay(Schema.Null, (offered) =>
                            offered.onReturn?.(),
                          ),
                          onDeviceCode: relay(
                            DeviceCodeSchema,
                            (offered, info) => offered.onDeviceCode(info),
                          ),
                          onPrompt: relay(PromptSchema, (offered, prompt) =>
                            offered.onPrompt(prompt),
                          ),
                          onManualCodeInput: relay(Schema.Null, (offered) =>
                            offered.onManualCodeInput?.(),
                          ),
                          onSelect: relay(
                            SelectPromptSchema,
                            (offered, prompt) =>
                              offered.onSelect({
                                message: prompt.message,
                                options: prompt.options.map((option) => ({
                                  ...option,
                                })),
                              }),
                          ),
                        },
                        signal: controller.signal,
                      })
                  : request.credentials === undefined
                    ? yield* refuse("unsupported_operation")
                    : hosted.call({
                        method: "refresh",
                        args: {
                          providerId: binding.subjectProviderId,
                          credentials: request.credentials,
                          ...(request.login?.client === undefined
                            ? {}
                            : { client: { ...request.login.client } }),
                        },
                        callbacks: { fetch },
                        signal: controller.signal,
                      })
          const answer = yield* hostedCall.pipe(
            Effect.catchTag("PluginHostCallFailed", (failure) =>
              Option.match(decodeCredentialProviderOAuthRefusal(failure.data), {
                onSome: (refused) =>
                  Effect.fail(
                    new CredentialProviderOAuthRefusal({
                      reason: refused.reason,
                      ...(refused.message === undefined ||
                      refused.message.trim().length === 0
                        ? {}
                        : { message: refused.message.trim() }),
                    }),
                  ),
                onNone: () =>
                  Option.match(
                    decodeCredentialProviderCheckRefusal(failure.data),
                    {
                      onSome: (refused) =>
                        Effect.fail(
                          new CredentialProviderCheckRefusal({
                            message: refused.message,
                          }),
                        ),
                      onNone: () =>
                        failure.data.unsupported === true
                          ? refuse("unsupported_operation")
                          : Effect.fail(new Error(failure.message)),
                    },
                  ),
              }),
            ),
          )
          if (request.operation === "account.remove") {
            const completed = receipt("account_removed", null)
            const receiptId = yield* publish(completed)
            return {
              kind: "removed" as const,
              receipt: completed,
              receiptId,
            }
          }
          if (request.operation === "account.check") {
            const checked =
              yield* Schema.decodeUnknownEffect(CheckResultSchema)(answer)
            const completed = receipt("account_checked", null)
            const receiptId = yield* publish(completed)
            return {
              kind: "checked" as const,
              checked,
              receipt: completed,
              receiptId,
            }
          }
          const credentials = answer
          const decoded =
            yield* Schema.decodeUnknownEffect(CredentialsSchema)(credentials)
          if (
            new TextEncoder().encode(JSON.stringify(decoded)).byteLength >
            maximumCredentialBytes
          )
            return yield* refuse("operation_failed")
          const completed = receipt(
            request.operation === "oauth.login"
              ? "credentials_acquired"
              : "credentials_refreshed",
            null,
          )
          const receiptId = yield* publish(completed)
          return {
            kind: "signed_in" as const,
            credentials: decoded,
            receipt: completed,
            receiptId,
          }
        }).pipe(Effect.scoped, Effect.timeout(`${adapter.timeoutMs} millis`))
        const cancelled = signal
          ? Effect.callback<never, HostOAuthOperationError>((resume) => {
              const cancel = () => resume(refuse("cancelled"))
              signal.addEventListener("abort", cancel, { once: true })
              if (signal.aborted) cancel()
              return Effect.sync(() =>
                signal.removeEventListener("abort", cancel),
              )
            })
          : Effect.never
        return yield* Effect.raceFirst(execute, cancelled).pipe(
          Effect.catchCause(
            (
              cause,
            ): Effect.Effect<
              never,
              HostOAuthOperationError | CredentialProviderCheckRefusal
            > => {
              if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
              const error = cause.reasons.find(
                (reason) => reason._tag === "Fail",
              )
              if (
                error?._tag === "Fail" &&
                error.error instanceof HostOAuthOperationError
              )
                return Effect.fail(error.error)
              if (
                error?._tag === "Fail" &&
                error.error instanceof CredentialProviderCheckRefusal
              ) {
                const checkRefusal = error.error
                const refused = receipt("refused", "check_refused")
                return publish(refused).pipe(
                  Effect.andThen(Effect.fail(checkRefusal)),
                )
              }
              const refusal =
                error?._tag === "Fail"
                  ? decodeCredentialProviderOAuthRefusal(error.error)
                  : Option.none()
              if (Option.isSome(refusal) && !signal?.aborted)
                return refuse(
                  refusal.value.reason,
                  refusal.value.message?.trim() || undefined,
                )
              return Effect.all([http.refusal, http.answered]).pipe(
                Effect.flatMap(([httpRefusal, answered]) =>
                  refuse(
                    signal?.aborted
                      ? "cancelled"
                      : error?._tag === "Fail" &&
                          Cause.isTimeoutError(error.error)
                        ? "timeout"
                        : (httpRefusal ??
                          (request.operation === "oauth.refresh" &&
                          refreshRefusedStatuses.has(answered ?? 0)
                            ? "refresh_refused"
                            : "operation_failed")),
                  ),
                ),
              )
            },
          ),
        )
      }).pipe(Effect.provide(services))

    type Operated = Effect.Success<ReturnType<typeof run>>
    const signedIn = (result: Operated) =>
      result.kind === "signed_in"
        ? Effect.succeed(result)
        : Effect.die(new Error("A sign-in gave no credentials."))
    return {
      run,
      login: (
        callbacks: PluginProviderOAuthLoginCallbacks,
        login?: SignInRequest,
      ) =>
        crypto.randomUUIDv4.pipe(
          Effect.flatMap((operationId) =>
            run({
              operationId,
              operation: "oauth.login",
              callbacks,
              ...(login === undefined ? {} : { login }),
            }),
          ),
          Effect.flatMap(signedIn),
        ),
      refresh: (
        credentials: PluginProviderOAuthCredentials,
        login?: SignInRequest,
      ) =>
        crypto.randomUUIDv4.pipe(
          Effect.flatMap((operationId) =>
            run({
              operationId,
              operation: "oauth.refresh",
              credentials,
              ...(login === undefined ? {} : { login }),
            }),
          ),
          Effect.flatMap(signedIn),
        ),
      check: (secret: string, fields: Readonly<Record<string, string>>) =>
        crypto.randomUUIDv4.pipe(
          Effect.flatMap((operationId) =>
            run({ operationId, operation: "account.check", secret, fields }),
          ),
          Effect.flatMap((result) =>
            result.kind === "checked"
              ? Effect.succeed(result)
              : Effect.die(new Error("An account check gave credentials.")),
          ),
        ),
      remove: (secret: string, identity: string) =>
        crypto.randomUUIDv4.pipe(
          Effect.flatMap((operationId) =>
            run({ operationId, operation: "account.remove", secret, identity }),
          ),
          Effect.asVoid,
        ),
    }
  })
}
