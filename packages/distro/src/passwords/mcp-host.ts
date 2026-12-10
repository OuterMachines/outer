import { SecretNameSchema } from "@outer/gate/contracts/account-settings"
import {
  PasswordApprovalFields,
  PasswordFieldNamesSchema,
  PasswordHolderSchema,
  PasswordKindSchema,
  PasswordScopeFields,
  passwordApprovalOf,
  passwordScopeOf,
  PasswordSiteSchema,
  PasswordSourceIdSchema,
  PasswordUsernameSchema,
} from "@outer/gate/contracts/passwords"
import { GatewayEventBus } from "@outer/gate"
import { Effect, Layer, Option, Redacted, Schema } from "effect"
import {
  McpHostRequestRefused,
  type McpHostJsonObject,
  type McpHostRequest,
  McpServerHostRequests,
} from "#outer/apps/mcp-host-requests"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { applicablePlace, type PluginScope } from "#outer/plugins/plugin-scope"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  type GatewayPluginArtifactRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { CellEgressSecretSwaps } from "#outer/egress/cell-egress-secret-swaps"
import { PasswordRefused, PasswordVault } from "#outer/passwords/vault-service"
import type {
  PlaceCopyServices,
  PlaceJudge,
} from "#outer/execution-host/task-places"
import { decodeFillParams, fillLogin } from "#outer/passwords/fill-login"
import { decodeUseParams, usePassword } from "#outer/passwords/use-password"
import { authorizeOuterPermission } from "#outer/runtime/services/permission-authorization"

const PASSWORD_HOST_METHODS = {
  list: "outer/passwords/list",
  save: "outer/passwords/save",
  fill: "outer/passwords/fill",
  use: "outer/passwords/use",
  request: "outer/passwords/request",
} as const

const PasswordServerSchema = Schema.Struct({
  serverId: Schema.Trim.check(Schema.isMinLength(1)),
  passwords: Schema.Literal(true),
})

const SaveParamsSchema = Schema.Struct({
  callId: Schema.String,
  site: PasswordSiteSchema,
  username: PasswordUsernameSchema,
  holder: Schema.optional(PasswordHolderSchema),
  sourceId: Schema.optional(PasswordSourceIdSchema),
  ...PasswordScopeFields,
  ...PasswordApprovalFields,
  fields: Schema.optional(PasswordFieldNamesSchema),
})

const RequestParamsSchema = Schema.Struct({
  callId: Schema.String,
  site: PasswordSiteSchema,
  username: Schema.optional(PasswordUsernameSchema),
  kind: PasswordKindSchema,
  holder: Schema.optional(PasswordHolderSchema),
  sourceId: Schema.optional(PasswordSourceIdSchema),
  ...PasswordScopeFields,
  ...PasswordApprovalFields,
  fields: Schema.optional(PasswordFieldNamesSchema),
  name: Schema.optional(SecretNameSchema),
})

const reply = (value: McpHostJsonObject) => value

const NO_OUTBOUND_CONNECTION =
  "This Task's place has no Outer outbound connection to swap the saved password into, so it was not used."

const refused = (code: string, message: string) =>
  new McpHostRequestRefused({ code, message })

const declaresPasswordServer = (
  source: GatewayPluginArtifactRuntimeSource,
  serverId: string,
) =>
  sourceProviderCapabilities(source, "managed_mcp_server").some((capability) =>
    Option.match(Schema.decodeUnknownOption(PasswordServerSchema)(capability), {
      onNone: () => false,
      onSome: (server) =>
        server.serverId.trim().toLowerCase() === serverId.toLowerCase(),
    }),
  )

function passwordServerAdmission(input: {
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly ownerPluginId: string | undefined
  readonly serverId: string
  readonly scope: PluginScope | null
}) {
  const owner = input.sources.find(
    (source) => source.pluginId === input.ownerPluginId,
  )
  if (owner === undefined || !declaresPasswordServer(owner, input.serverId))
    return Option.some(
      refused(
        "invalid_request",
        "This tool server may not use saved passwords.",
      ),
    )
  const place = applicablePlace(owner.pinnedIn ?? [], {
    scope: input.scope,
    person: input.scope?.persons[0] ?? null,
  })
  if (place?.grants.passwords !== true)
    return Option.some(
      refused(
        "not_granted",
        `You have not let ${owner.pluginId} use saved passwords here, so nothing was read from the vault.`,
      ),
    )
  return Option.none<McpHostRequestRefused>()
}

const decode = <A, I>(schema: Schema.Codec<A, I>, params: McpHostJsonObject) =>
  Schema.decodeUnknownEffect(schema)(params, {
    onExcessProperty: "error",
  }).pipe(
    Effect.mapError(() =>
      refused(
        "invalid_request",
        "The password request's arguments are not valid.",
      ),
    ),
  )

export const passwordMcpHostRequestsLayer = Layer.effect(
  McpServerHostRequests,
  Effect.gen(function* () {
    const vault = yield* PasswordVault
    const swaps = yield* CellEgressSecretSwaps
    const tasks = yield* TaskQueryService
    const eventBus = yield* GatewayEventBus
    const copyServices = yield* Effect.context<PlaceCopyServices>()
    const services = yield* Effect.context<
      | Effect.Services<
          | ReturnType<typeof listActiveGatewayPluginRuntimeSourcesForUser>
          | ReturnType<typeof authorizeOuterPermission>
        >
      | TaskQueryService
    >()
    const admitted = (request: McpHostRequest) =>
      Effect.gen(function* () {
        const task = yield* tasks.getTask(request.caller.taskId)
        const scope = Option.isNone(task)
          ? null
          : yield* pluginScopeForSpace({
              spaceId: task.value.spaceRef.spaceId,
              personId: request.personId,
            })
        const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
          request.personId,
          { scope },
        )
        return {
          refusal: passwordServerAdmission({
            sources,
            ownerPluginId: request.ownerPluginId,
            serverId: request.serverId,
            scope,
          }),
          sources,
          spaceId: Option.isNone(task)
            ? undefined
            : task.value.spaceRef.spaceId,
        }
      }).pipe(
        Effect.orElseSucceed(() => ({
          refusal: Option.some(
            refused(
              "unavailable",
              "Saved passwords could not be reached on this computer just now.",
            ),
          ),
          sources: [],
          spaceId: undefined,
        })),
      )
    const placeAuthorizer =
      (
        request: McpHostRequest,
        toolName: string,
        spaceId: string | undefined,
      ): PlaceJudge["authorize"] =>
      (asked) =>
        authorizeOuterPermission({
          eventBus,
          request: {
            personId: request.personId,
            permission: asked.permission,
            patterns: [...asked.patterns],
            source: toolName,
            metadata: {
              taskId: request.caller.taskId,
              attemptId: request.caller.attemptId,
              ...(spaceId === undefined ? {} : { spaceId }),
              toolName,
            },
            place: {
              placeId: asked.place.placeId,
              computerId: asked.place.computerId,
              name: asked.place.spoken,
            },
          },
        }).pipe(
          Effect.map((decision) =>
            decision.message === undefined
              ? { allowed: decision.allowed }
              : { allowed: decision.allowed, message: decision.message },
          ),
          Effect.provide(services),
          Effect.orElseSucceed(() => ({
            allowed: false,
            message: `${asked.place.name}'s rules could not decide on this call.`,
          })),
        )
    const handle = (request: McpHostRequest) =>
      Effect.gen(function* () {
        const admission = yield* admitted(request)
        if (Option.isSome(admission.refusal))
          return yield* admission.refusal.value
        const taskId = request.caller.taskId
        switch (request.method) {
          case PASSWORD_HOST_METHODS.list:
            return reply({ entries: yield* vault.list(taskId) })
          case PASSWORD_HOST_METHODS.save: {
            const params = yield* decode(SaveParamsSchema, request.params)
            return reply(
              yield* vault.saveNewForTask({
                taskId,
                attemptId: request.caller.attemptId,
                holder: params.holder ?? "space",
                site: params.site,
                username: params.username,
                scope: passwordScopeOf(params),
                fields: params.fields,
                ...passwordApprovalOf(params),
                sourceId: params.sourceId,
              }),
            )
          }
          case PASSWORD_HOST_METHODS.fill: {
            const params = yield* decodeFillParams(request.params)
            const filled = yield* fillLogin({
              request,
              params,
              sources: admission.sources,
              services: copyServices,
              authorize: placeAuthorizer(
                request,
                "fill_login",
                admission.spaceId,
              ),
              open: (fields, use) =>
                vault.use({
                  taskId,
                  useId: request.callId,
                  site: params.site,
                  username: params.username,
                  purpose: "fill",
                  fields: fields.length === 0 ? undefined : fields,
                  use: (entry, secret, values) =>
                    use({
                      username: entry.username,
                      values: {
                        ...Redacted.value(values),
                        username: entry.username,
                        password: Redacted.value(secret),
                      },
                    }).pipe(Effect.map((result) => ({ entry, result }))),
                }),
            })
            return reply({
              site: filled.site,
              place: filled.place,
              tools: filled.tools,
              filled: filled.filled,
              answers: filled.answers,
            })
          }
          case PASSWORD_HOST_METHODS.use: {
            const params = yield* decodeUseParams(request.params)
            const used = yield* usePassword({
              request,
              params,
              services: copyServices,
              authorize: placeAuthorizer(
                request,
                "use_password",
                admission.spaceId,
              ),
              open: (use) =>
                vault.use({
                  taskId,
                  useId: request.callId,
                  site: params.site,
                  username: params.username,
                  purpose: "use",
                  optionalFields: ["session_token"],
                  use: (entry, secret, fields) =>
                    use({
                      kind: entry.kind,
                      username: entry.username,
                      secret: Redacted.value(secret),
                      sessionToken: Redacted.value(fields).session_token,
                    }).pipe(Effect.map((ran) => ({ entry, ran }))),
                }),
              swap: (use) =>
                Effect.gen(function* () {
                  if (!(yield* swaps.hasLaunch(taskId)))
                    return yield* refused(
                      "needs_this_computer",
                      NO_OUTBOUND_CONNECTION,
                    )
                  return yield* vault.use({
                    taskId,
                    useId: request.callId,
                    site: params.site,
                    username: params.username,
                    purpose: "use",
                    optionalFields: ["session_token"],
                    use: (entry, secret, fields) =>
                      entry.kind === "aws_sigv4"
                        ? swaps
                            .swapInAwsSigV4({
                              taskId,
                              site: entry.site,
                              accessKeyId: entry.username,
                              secretAccessKey: secret,
                              ...(Redacted.value(fields).session_token ===
                              undefined
                                ? {}
                                : {
                                    sessionToken: Redacted.make(
                                      Redacted.value(fields).session_token!,
                                    ),
                                  }),
                              ...passwordScopeOf(entry),
                            })
                            .pipe(
                              Effect.flatMap((swapped) =>
                                swapped === null
                                  ? Effect.fail(
                                      refused(
                                        "needs_this_computer",
                                        NO_OUTBOUND_CONNECTION,
                                      ),
                                    )
                                  : use({
                                      kind: "aws_sigv4",
                                      accessKeyId: swapped.accessKeyId,
                                      secretAccessKey: swapped.secretAccessKey,
                                      ...(swapped.sessionToken === undefined
                                        ? {}
                                        : {
                                            sessionToken: swapped.sessionToken,
                                          }),
                                    }),
                              ),
                              Effect.map((ran) => ({ entry, ran })),
                            )
                        : swaps
                            .swapIn({
                              taskId,
                              site: entry.site,
                              secret,
                              ...passwordScopeOf(entry),
                            })
                            .pipe(
                              Effect.flatMap((swapped) =>
                                swapped === null
                                  ? Effect.fail(
                                      refused(
                                        "needs_this_computer",
                                        NO_OUTBOUND_CONNECTION,
                                      ),
                                    )
                                  : use({
                                      kind: "header",
                                      placeholder: swapped.placeholder,
                                    }),
                              ),
                              Effect.map((ran) => ({ entry, ran })),
                            ),
                  })
                }),
            })
            return reply({
              entry: used.entry,
              place: used.place,
              swapped: used.swapped,
              exitCode: used.ran.exitCode,
              cutOff: used.ran.cutOff,
              stdout: used.ran.stdout,
              stderr: used.ran.stderr,
            })
          }
          case PASSWORD_HOST_METHODS.request: {
            const params = yield* decode(RequestParamsSchema, request.params)
            return reply(
              yield* vault.request({
                taskId,
                attemptId: request.caller.attemptId,
                site: params.site,
                username: params.username,
                kind: params.kind,
                holder: params.holder,
                scope: passwordScopeOf(params),
                fields: params.fields,
                name: params.name,
                ...passwordApprovalOf(params),
                sourceId: params.sourceId,
              }),
            )
          }
          default:
            return yield* refused(
              "invalid_request",
              `This host does not answer ${request.method}.`,
            )
        }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof PasswordRefused
            ? refused(cause.code, cause.message)
            : cause instanceof McpHostRequestRefused
              ? cause
              : refused(
                  "unavailable",
                  "Saved passwords could not be reached on this computer just now.",
                ),
        ),
        Effect.catchDefect(() =>
          Effect.logWarning(
            "A password host request failed unexpectedly; the tool call was refused.",
          ).pipe(
            Effect.andThen(
              Effect.fail(
                refused(
                  "unavailable",
                  "Saved passwords could not be reached on this computer just now.",
                ),
              ),
            ),
          ),
        ),
        Effect.provide(services),
      )
    return McpServerHostRequests.of({ handle })
  }),
)
