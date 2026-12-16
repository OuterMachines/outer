import {
  HAND_OVER_PERMISSION,
  OUTSIDE_SANDBOX_PERMISSION,
} from "@outer/gate/contracts/place-server"
import { managedCap } from "@outer/gate/contracts/managed-policy"
import { runsAsItsOwner } from "@outer/gate/contracts/space-places"
import {
  checkedPlaceComputer,
  TaskPlaceAuthority,
  type TaskPlaceCheck,
} from "#outer/execution-host/task-place"
import { reviewedPlaceOf } from "#outer/execution-host/reviewed-place"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { parentTaskIdOf } from "#outer/task/core/task-parent"
import {
  type TemporaryScratchScope,
  askedCommandsText,
  commandPermission,
  commandSummary,
  rememberCommandPrefixes,
} from "#outer/execution-host/command-permissions"
import type { SpaceThreadAskRequest } from "@outer/gate/contracts/space-thread"
import {
  approvedForProgram,
  programCommandGrant,
  type ProgramCommandReview,
} from "#outer/runtime/services/program-command-review"
import { personRef } from "@outer/gate/contracts/context-identity"
import { placeCannot } from "@outer/gate/contracts/space-places"
import {
  approvedBashByReviewerInTaskTree,
  reviewablePayload,
  reviewedRequestOf,
} from "#outer/task/core/request-review"
import { sha256Hex } from "#outer/crypto/hash"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { RequestTaskService } from "#outer/task/core/request-task"
import {
  spacePlacePermission,
  type SpaceRules,
} from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  approvedForTask,
  requestExpiresAt,
  requestWaitSpan,
} from "#outer/task/persistence/request-task-projection"
import {
  recordAnsweredCall,
  reviewedCall,
  scoreReusedCall,
  type ReviewScoreScope,
} from "#outer/runtime/services/review-scores"
import { canonicalJson } from "@outer/utils/canonical-json"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  changesOnlyOwnPlaces,
  spacePermissionWidenings,
} from "#outer/spaces/space-permission-widenings"
import { SpaceRulesService } from "#outer/spaces/services/space-rules-service"
import { spaceStanding } from "#outer/spaces/space-standing"
import {
  foreignWidenings,
  withPlacePermission,
} from "#outer/spaces/space-place-permissions"
import { TaskQueryService } from "#outer/task/queries/service"
import type { ToolAnnotations } from "@outer/gate/contracts/callable-admission"
import { toolCallNeedsApproval } from "@outer/services/tool"
import type { HarnessApproval } from "@outer/gate/contracts/space-place-permission"
import { type GatewayEventBusApi } from "@outer/gate"
import {
  type GatewayRecord,
  GatewayRecordSchema,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import {
  InteractionDelivery,
  InteractionPresentationOption,
} from "@outer/services/interaction"
import {
  ProviderStorageBlobGetInputSchema as RuntimeProviderStorageBlobGetInputSchema,
  ProviderStorageBlobPutBytesInputSchema as RuntimeProviderStorageBlobPutBytesInputSchema,
  ProviderStorageBlobPutInputSchema as RuntimeProviderStorageBlobPutInputSchema,
  ProviderStorageKvGetInputSchema as RuntimeProviderStorageKvGetInputSchema,
  ProviderStorageKvListInputSchema as RuntimeProviderStorageKvListInputSchema,
  ProviderStorageKvSetInputSchema as RuntimeProviderStorageKvSetInputSchema,
  RuntimeProviderStorageService,
  type RuntimeProviderStorageServiceApi,
} from "@outer/services/provider-storage"
import {
  Clock,
  type Context,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect"
import { PluginHostHttp } from "#outer/egress/plugin-host-http"
import { pluginOwnAccountSecret } from "#outer/plugins/plugin-accounts"
import { OuterUsersRepository } from "#outer/users/repository"
import { PlaceHostBroker } from "#outer/execution-host/host-broker-service"
import {
  type RuntimeChannelRecord,
  OuterChannelRepository,
  type OuterChannelRepositoryApi,
} from "#outer/runtime/channel-repository"
import type { TaskAuthorityContext } from "#outer/task/authority/context"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import {
  PROVIDER_STORAGE_SCOPE,
  TaskProviderStorageService,
  type TaskProviderStorageServiceApi,
} from "#outer/task/providers/storage"
import { createRuntimeEvent } from "#outer/runtime/events"
import {
  type PluginArtifactHostCallInput,
  PluginArtifactHostCallService,
} from "#outer/runtime/services/plugin-runtime/artifact-host"
import * as Crypto from "@outer/utils/crypto"

const UnknownRecordSchema = GatewayRecordSchema
const isGatewayRecord = Schema.is(GatewayRecordSchema)
const isString = Schema.is(Schema.String)
const bashReviewPermits = makeKeyedPermits()

export const OuterPermissionAuthorizeInputSchema = Schema.Struct({
  personId: Schema.String,
  permission: Schema.String,
  patterns: Schema.Array(Schema.String),
  requestId: Schema.optional(Schema.String),
  title: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
  scope: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(Schema.Number),
  metadata: Schema.optional(UnknownRecordSchema),
  delivery: Schema.optional(InteractionDelivery),
  options: Schema.optional(
    Schema.mutable(Schema.Array(InteractionPresentationOption)),
  ),
  place: Schema.optional(
    Schema.Struct({
      placeId: Schema.String,
      computerId: Schema.String,
      name: Schema.String,
      asks: Schema.optional(
        Schema.Literals(["ask_for_approval", "approve_for_me"]),
      ),
    }),
  ),
})

export type OuterPermissionAuthorizeInput = Schema.Schema.Type<
  typeof OuterPermissionAuthorizeInputSchema
>

type OuterPermissionAuthorization = {
  readonly allowed: boolean
  readonly message?: string
  readonly outsideSandbox?: true
}

class PermissionRequestDeliveryError extends Data.TaggedError(
  "PermissionRequestDeliveryError",
)<{ readonly requestId: string; readonly message: string }> {}

const PermissionSelectionSchema = Schema.Struct({
  optionId: Schema.Literals([
    "approve",
    "approve_script",
    "approve_task",
    "approve_remember",
    "deny",
    "reject",
  ]),
  message: Schema.optional(Schema.String),
})

function stringField(record: Readonly<GatewayRecord> | undefined, key: string) {
  const value = record?.[key]
  return isString(value) && value.trim() ? value.trim() : undefined
}

function recordFieldValue(
  value: GatewayUnknownValue,
): GatewayRecord | undefined {
  return isGatewayRecord(value) ? value : undefined
}

function messageFromUnknown(value: GatewayUnknownValue): string {
  return value instanceof Error ? value.message : String(value)
}

function permissionDenied(message: string): OuterPermissionAuthorization {
  return { allowed: false, message }
}

function channelOwnsJid(input: {
  readonly channel: RuntimeChannelRecord
  readonly chatJid: string
}): boolean {
  const prefixes = input.channel.jidPrefixes
    .map((prefix) => prefix.trim())
    .filter(Boolean)
  if (prefixes.length > 0) {
    return prefixes.some((prefix) => input.chatJid.startsWith(prefix))
  }
  return input.chatJid.startsWith(`${input.channel.id}:`)
}

function validatePermissionDelivery(input: {
  readonly channels: OuterChannelRepositoryApi
  readonly eventBus: GatewayEventBusApi
  readonly personId: string
  readonly requestId: string
  readonly delivery: InteractionDelivery
  readonly source: string
}) {
  return Effect.gen(function* () {
    const delivery = input.delivery
    if (delivery.kind !== "channel") return yield* Effect.void
    const channel = yield* input.channels.getChannel({
      personId: input.personId,
      channelId: delivery.channelId,
    })
    const reason = !channel
      ? `channel "${delivery.channelId}" is not registered`
      : !channel.capabilities.includes("interactions")
        ? `channel "${delivery.channelId}" does not support interactions`
        : !channelOwnsJid({ channel, chatJid: delivery.chatJid })
          ? `channel "${delivery.channelId}" does not own chat "${delivery.chatJid}"`
          : null
    if (!reason) return yield* Effect.void
    yield* input.eventBus.publish(
      createRuntimeEvent({
        personId: input.personId,
        type: "runtime.interaction.delivery_failed",
        source: input.source,
        requestId: input.requestId,
        chatJid: delivery.chatJid,
        properties: {
          requestId: input.requestId,
          kind: "permission",
          reason,
        },
      }),
    )
    return yield* new PermissionRequestDeliveryError({
      requestId: input.requestId,
      message: `The permission request could not be delivered: ${reason}`,
    })
  })
}

type TaskProviderStorageAuthorityInput = Omit<
  Parameters<TaskProviderStorageServiceApi["kvGet"]>[0],
  "key"
>

function taskProviderStorageAuthority(input: {
  readonly context?: GatewayRecord
  readonly runtimeScope: {
    readonly pluginId: string
    readonly serviceId: string
    readonly personId: string
    readonly spaceId?: string
    readonly scope: "user" | "space"
    readonly namespace?: string
  }
  readonly rawInput?: GatewayUnknownValue
}): TaskProviderStorageAuthorityInput | null {
  const context = input.context
  const rawInput = recordFieldValue(input.rawInput)
  const taskId = stringField(context, "taskId")
  const attemptId = stringField(context, "attemptId")
  const providerId =
    stringField(context, "providerId") ?? stringField(rawInput, "providerId")
  const spaceId =
    stringField(context, "spaceId") ?? input.runtimeScope.spaceId?.trim()
  if (!taskId || !attemptId || !providerId || !spaceId) return null
  const scope =
    stringField(context, "providerStorageScope") === "task"
      ? "task"
      : input.runtimeScope.scope
  const authorityScope =
    stringField(context, "providerStorageAuthorityScope") ??
    stringField(context, "authorityScope") ??
    stringField(rawInput, "authorityScope") ??
    `${PROVIDER_STORAGE_SCOPE}:${providerId}:${input.runtimeScope.serviceId}:${scope}`
  const grantedScopes: ReadonlyArray<string> = []
  const evidenceIds: ReadonlyArray<string> = []
  const authorityContext: TaskAuthorityContext = {
    taskId,
    attemptId,
    subjects: [
      { kind: "task", taskId },
      { kind: "space", spaceId },
      { kind: "provider_code", providerId },
      { kind: "attempt", taskId, attemptId },
    ],
    grantRefs: evidenceIds.map((evidenceId) => ({
      evidenceId,
      taskId,
      kind: "receipt" as const,
    })),
  }
  return {
    providerId,
    pluginId: input.runtimeScope.pluginId,
    serviceId: input.runtimeScope.serviceId,
    personId: input.runtimeScope.personId,
    profileId: stringField(context, "profileId"),
    spaceId,
    taskId,
    attemptId,
    scope,
    namespace: input.runtimeScope.namespace,
    authorityScope,
    authorityContext,
    grantedScopes,
  }
}

function assertBoundProviderStorageScope(
  hostCall: PluginArtifactHostCallInput,
  decoded: {
    readonly pluginId: string
    readonly personId: string
    readonly scope: "user" | "space"
    readonly spaceId?: string
  },
) {
  const caller = hostCall.identity
  if (caller === undefined) {
    return Effect.fail(
      new Error(
        "Provider storage host calls require verified caller identity.",
      ),
    )
  }
  if (decoded.pluginId !== caller.pluginId) {
    return Effect.fail(
      new Error(
        `Provider storage plugin mismatch: caller "${caller.pluginId}" cannot access plugin "${decoded.pluginId}".`,
      ),
    )
  }
  if (caller.authority.kind === "gateway") {
    return Effect.fail(
      new Error(
        "Provider storage host calls require a person-scoped or space-scoped authority.",
      ),
    )
  }
  const ownerPrincipal = caller.authority.ownerPrincipal
  if (
    ownerPrincipal === undefined ||
    ownerPrincipal.kind !== "context_identity"
  ) {
    return Effect.fail(
      new Error(
        "Provider storage host calls require a person-scoped or space-scoped authority.",
      ),
    )
  }
  if (decoded.personId !== ownerPrincipal.contextIdentityId) {
    return Effect.fail(
      new Error(
        "Provider storage person mismatch: caller cannot access another person's storage.",
      ),
    )
  }
  if (
    caller.authority.kind === "space" &&
    decoded.scope === "space" &&
    decoded.spaceId !== caller.authority.spaceId
  ) {
    return Effect.fail(
      new Error(
        "Provider storage space mismatch: caller cannot access another Space's storage.",
      ),
    )
  }
  if (
    caller.authority.kind === "owner" &&
    decoded.scope === "space" &&
    decoded.spaceId !== undefined
  ) {
    return Effect.fail(
      new Error(
        "User-scoped plugin authority cannot access space-scoped provider storage.",
      ),
    )
  }
  return Effect.void
}

function handlePermissionHostCall(input: {
  readonly providerStorage: Option.Option<RuntimeProviderStorageServiceApi>
  readonly taskProviderStorage: Option.Option<TaskProviderStorageServiceApi>
  readonly hostCall: PluginArtifactHostCallInput
}) {
  return Effect.gen(function* () {
    switch (`${input.hostCall.capability}.${input.hostCall.operation}`) {
      case "provider.storage.kvGet": {
        const decoded = yield* Schema.decodeUnknownEffect(
          RuntimeProviderStorageKvGetInputSchema,
        )(input.hostCall.input)
        yield* assertBoundProviderStorageScope(input.hostCall, decoded)
        const taskAuthority = taskProviderStorageAuthority({
          context: input.hostCall.context,
          runtimeScope: decoded,
          rawInput: input.hostCall.input,
        })
        if (taskAuthority) {
          if (Option.isNone(input.taskProviderStorage)) {
            return yield* Effect.fail(
              new Error("Task provider storage host calls are unavailable."),
            )
          }
          const result = yield* input.taskProviderStorage.value.kvGet({
            ...taskAuthority,
            key: decoded.key,
          })
          return result.value
        }
        if (Option.isNone(input.providerStorage)) {
          return yield* Effect.fail(
            new Error("Provider storage host calls are unavailable."),
          )
        }
        return yield* input.providerStorage.value.kvGet(decoded)
      }
      case "provider.storage.kvSet": {
        const decoded = yield* Schema.decodeUnknownEffect(
          RuntimeProviderStorageKvSetInputSchema,
        )(input.hostCall.input)
        yield* assertBoundProviderStorageScope(input.hostCall, decoded)
        const taskAuthority = taskProviderStorageAuthority({
          context: input.hostCall.context,
          runtimeScope: decoded,
          rawInput: input.hostCall.input,
        })
        if (taskAuthority) {
          if (Option.isNone(input.taskProviderStorage)) {
            return yield* Effect.fail(
              new Error("Task provider storage host calls are unavailable."),
            )
          }
          yield* input.taskProviderStorage.value.kvSet({
            ...taskAuthority,
            key: decoded.key,
            value: decoded.value,
          })
          return undefined
        }
        if (Option.isNone(input.providerStorage)) {
          return yield* Effect.fail(
            new Error("Provider storage host calls are unavailable."),
          )
        }
        return yield* input.providerStorage.value.kvSet(decoded)
      }
      case "provider.storage.kvDelete": {
        const decoded = yield* Schema.decodeUnknownEffect(
          RuntimeProviderStorageKvGetInputSchema,
        )(input.hostCall.input)
        yield* assertBoundProviderStorageScope(input.hostCall, decoded)
        const taskAuthority = taskProviderStorageAuthority({
          context: input.hostCall.context,
          runtimeScope: decoded,
          rawInput: input.hostCall.input,
        })
        if (taskAuthority) {
          if (Option.isNone(input.taskProviderStorage)) {
            return yield* Effect.fail(
              new Error("Task provider storage host calls are unavailable."),
            )
          }
          yield* input.taskProviderStorage.value.kvDelete({
            ...taskAuthority,
            key: decoded.key,
          })
          return undefined
        }
        if (Option.isNone(input.providerStorage)) {
          return yield* Effect.fail(
            new Error("Provider storage host calls are unavailable."),
          )
        }
        return yield* input.providerStorage.value.kvDelete(decoded)
      }
      case "provider.storage.kvList": {
        const decoded = yield* Schema.decodeUnknownEffect(
          RuntimeProviderStorageKvListInputSchema,
        )(input.hostCall.input)
        yield* assertBoundProviderStorageScope(input.hostCall, decoded)
        const taskAuthority = taskProviderStorageAuthority({
          context: input.hostCall.context,
          runtimeScope: decoded,
          rawInput: input.hostCall.input,
        })
        if (taskAuthority) {
          if (Option.isNone(input.taskProviderStorage)) {
            return yield* Effect.fail(
              new Error("Task provider storage host calls are unavailable."),
            )
          }
          const result = yield* input.taskProviderStorage.value.kvList({
            ...taskAuthority,
            ...(decoded.prefix !== undefined ? { prefix: decoded.prefix } : {}),
          })
          return result.entries
        }
        if (Option.isNone(input.providerStorage)) {
          return yield* Effect.fail(
            new Error("Provider storage host calls are unavailable."),
          )
        }
        return yield* input.providerStorage.value.kvList(decoded)
      }
      case "provider.storage.blobPut": {
        const decoded = yield* Schema.decodeUnknownEffect(
          RuntimeProviderStorageBlobPutInputSchema,
        )(input.hostCall.input)
        yield* assertBoundProviderStorageScope(input.hostCall, decoded)
        const taskAuthority = taskProviderStorageAuthority({
          context: input.hostCall.context,
          runtimeScope: decoded,
          rawInput: input.hostCall.input,
        })
        if (taskAuthority) {
          if (Option.isNone(input.taskProviderStorage)) {
            return yield* Effect.fail(
              new Error("Task provider storage host calls are unavailable."),
            )
          }
          const result = yield* input.taskProviderStorage.value.blobPut({
            ...taskAuthority,
            content: decoded.content,
            ...(decoded.mediaType ? { mediaType: decoded.mediaType } : {}),
          })
          return {
            contentAddress: result.contentAddress,
            bytes: result.bytes,
            ...(result.mediaType ? { mediaType: result.mediaType } : {}),
          }
        }
        if (Option.isNone(input.providerStorage)) {
          return yield* Effect.fail(
            new Error("Provider storage host calls are unavailable."),
          )
        }
        return yield* input.providerStorage.value.blobPut(decoded)
      }
      case "provider.storage.blobGet": {
        const decoded = yield* Schema.decodeUnknownEffect(
          RuntimeProviderStorageBlobGetInputSchema,
        )(input.hostCall.input)
        yield* assertBoundProviderStorageScope(input.hostCall, decoded)
        const taskAuthority = taskProviderStorageAuthority({
          context: input.hostCall.context,
          runtimeScope: decoded,
          rawInput: input.hostCall.input,
        })
        if (taskAuthority) {
          if (Option.isNone(input.taskProviderStorage)) {
            return yield* Effect.fail(
              new Error("Task provider storage host calls are unavailable."),
            )
          }
          const result = yield* input.taskProviderStorage.value.blobGet({
            ...taskAuthority,
            contentAddress: decoded.contentAddress,
          })
          return result.content
        }
        if (Option.isNone(input.providerStorage)) {
          return yield* Effect.fail(
            new Error("Provider storage host calls are unavailable."),
          )
        }
        return yield* input.providerStorage.value.blobGet(decoded)
      }
      case "provider.storage.blobPutBytes": {
        const decoded = yield* Schema.decodeUnknownEffect(
          RuntimeProviderStorageBlobPutBytesInputSchema,
        )(input.hostCall.input)
        yield* assertBoundProviderStorageScope(input.hostCall, decoded)
        const taskAuthority = taskProviderStorageAuthority({
          context: input.hostCall.context,
          runtimeScope: decoded,
          rawInput: input.hostCall.input,
        })
        if (taskAuthority) {
          if (Option.isNone(input.taskProviderStorage)) {
            return yield* Effect.fail(
              new Error("Task provider storage host calls are unavailable."),
            )
          }
          const result = yield* input.taskProviderStorage.value.blobPutBytes({
            ...taskAuthority,
            content: decoded.content,
            ...(decoded.mediaType ? { mediaType: decoded.mediaType } : {}),
          })
          return {
            contentAddress: result.contentAddress,
            bytes: result.bytes,
            ...(result.mediaType ? { mediaType: result.mediaType } : {}),
          }
        }
        if (Option.isNone(input.providerStorage)) {
          return yield* Effect.fail(
            new Error("Provider storage host calls are unavailable."),
          )
        }
        return yield* input.providerStorage.value.blobPutBytes(decoded)
      }
      case "provider.storage.blobGetBytes": {
        const decoded = yield* Schema.decodeUnknownEffect(
          RuntimeProviderStorageBlobGetInputSchema,
        )(input.hostCall.input)
        yield* assertBoundProviderStorageScope(input.hostCall, decoded)
        const taskAuthority = taskProviderStorageAuthority({
          context: input.hostCall.context,
          runtimeScope: decoded,
          rawInput: input.hostCall.input,
        })
        if (taskAuthority) {
          if (Option.isNone(input.taskProviderStorage)) {
            return yield* Effect.fail(
              new Error("Task provider storage host calls are unavailable."),
            )
          }
          const result = yield* input.taskProviderStorage.value.blobGetBytes({
            ...taskAuthority,
            contentAddress: decoded.contentAddress,
          })
          return result.content
        }
        if (Option.isNone(input.providerStorage)) {
          return yield* Effect.fail(
            new Error("Provider storage host calls are unavailable."),
          )
        }
        return yield* input.providerStorage.value.blobGetBytes(decoded)
      }
      default:
        return yield* Effect.fail(
          new Error(
            `Unsupported permission host call ${input.hostCall.capability}.${input.hostCall.operation}.`,
          ),
        )
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof Error
        ? cause
        : new Error(messageFromUnknown(cause), { cause }),
    ),
  )
}

type AccountSecretServices = Effect.Services<
  ReturnType<typeof pluginOwnAccountSecret>
>

function pluginAccountSecretCall(
  hostCall: PluginArtifactHostCallInput,
  services: Context.Context<AccountSecretServices>,
) {
  const caller = hostCall.identity
  const owner =
    caller === undefined || caller.authority.kind === "gateway"
      ? undefined
      : caller.authority.ownerPrincipal
  return caller === undefined || owner?.kind !== "context_identity"
    ? Effect.fail(
        new Error(
          "Only a plugin acting for a person reads that person's accounts.",
        ),
      )
    : pluginOwnAccountSecret({
        pluginId: caller.pluginId,
        personId: owner.contextIdentityId,
        request: hostCall.input,
      }).pipe(
        Effect.mapError((cause) => new Error(cause.message)),
        Effect.provide(services),
      )
}

const outerPermissionPluginCellHostCallServiceBaseLayer = Layer.effect(
  PluginArtifactHostCallService,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto

    const providerStorage = yield* Effect.serviceOption(
      RuntimeProviderStorageService,
    )
    const taskProviderStorage = yield* Effect.serviceOption(
      TaskProviderStorageService,
    )
    const pluginHostHttp = yield* Effect.serviceOption(PluginHostHttp)
    const users = yield* Effect.serviceOption(OuterUsersRepository)
    const placeHostBroker = yield* Effect.serviceOption(PlaceHostBroker)
    const serviceContext = yield* Effect.context()
    const accountServices = yield* Effect.context<AccountSecretServices>()
    return PluginArtifactHostCallService.of({
      handle: (hostCall) =>
        Effect.gen(function* () {
          return yield* (
            hostCall.capability === "host.http" &&
            hostCall.operation === "fetch" &&
            hostCall.identity !== undefined &&
            Option.isSome(pluginHostHttp)
              ? Effect.gen(function* () {
                  const caller = hostCall.identity!
                  const owner =
                    caller.authority.kind === "gateway"
                      ? undefined
                      : caller.authority.ownerPrincipal
                  const login =
                    owner?.kind === "context_identity" && Option.isSome(users)
                      ? yield* users.value.loginOfPerson(
                          owner.contextIdentityId,
                        )
                      : null
                  return yield* pluginHostHttp.value.fetch({
                    request: hostCall.input,
                    caller,
                    ...(owner?.kind === "context_identity" &&
                    login?.status === "active"
                      ? {
                          credentialOwner: {
                            personId: owner.contextIdentityId,
                            ownerPrincipal: owner,
                          },
                        }
                      : {}),
                  })
                })
              : hostCall.capability === "host.accounts" &&
                  hostCall.operation === "secret"
                ? pluginAccountSecretCall(hostCall, accountServices)
                : hostCall.capability === "host.place"
                  ? Option.isSome(placeHostBroker) && hostCall.placeAdmission
                    ? placeHostBroker.value.handle({
                        operation: hostCall.operation,
                        request: hostCall.input,
                        admission: hostCall.placeAdmission,
                      })
                    : Effect.fail(
                        new Error("Trusted place host control is unavailable."),
                      )
                  : handlePermissionHostCall({
                      providerStorage,
                      taskProviderStorage,
                      hostCall,
                    }).pipe(Effect.provideService(Crypto.Crypto, crypto))
          ).pipe(Effect.provide(serviceContext))
        }),
    })
  }),
)

export const outerPermissionPluginCellHostCallServiceLayer =
  outerPermissionPluginCellHostCallServiceBaseLayer

const TOOL_CALL_PERMISSIONS: ReadonlySet<string> = new Set(["mcp", "tool"])

export function checkedPlaceSettings(input: {
  readonly spaceId: string
  readonly check: TaskPlaceCheck
}) {
  return Effect.gen(function* () {
    const authority = yield* TaskPlaceAuthority
    const computer = yield* checkedPlaceComputer(authority, input.check)
    const spaceRules = yield* (yield* SpaceRulesStore)
      .current(input.spaceId)
      .pipe(
        Effect.map((view): SpaceRules | null => view.file),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed(null),
        ),
      )
    return {
      computer,
      spaceRules,
      settings: spacePlacePermission({
        rules: spaceRules,
        placeId: input.check.choice.placeId,
        computer,
        declared: input.check.declaration ?? undefined,
        cap: managedCap(input.check.managedPolicy, input.check.declaration),
      }),
    }
  })
}

export function attemptPlacePermission(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const placeCheck = yield* (yield* TaskPlaceAuthority).checkAttempt({
      taskId: input.taskId,
      attemptId: input.attemptId,
    })
    if (placeCheck === null || placeCheck.refusal !== null)
      return {
        kind: "refused" as const,
        message:
          placeCheck?.refusal?.message ?? "The Task's place is unavailable.",
      }
    return {
      kind: "resolved" as const,
      placeCheck,
      place: placeCheck.choice,
      ...(yield* checkedPlaceSettings({
        spaceId: input.spaceId,
        check: placeCheck,
      })),
    }
  })
}

export function placePermission(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly placeId: string
  readonly computerId: string
}) {
  return Effect.gen(function* () {
    const placeCheck = yield* (yield* TaskPlaceAuthority)
      .checkTask(input.taskId, {
        placeId: input.placeId,
        host: { computerId: input.computerId },
        source: "chosen",
      })
      .pipe(Effect.orElseSucceed(() => null))
    if (placeCheck === null || placeCheck.refusal !== null)
      return {
        kind: "refused" as const,
        message:
          placeCheck?.refusal?.message ??
          `The ${input.placeId} place is unavailable to this Task.`,
      }
    return {
      kind: "resolved" as const,
      placeCheck,
      place: placeCheck.choice,
      ...(yield* checkedPlaceSettings({
        spaceId: input.spaceId,
        check: placeCheck,
      })),
    }
  })
}

export function attemptManagedPolicy(input: { readonly spaceId: string }) {
  return TaskPlaceAuthority.use((authority) =>
    authority.managedPolicyOf(input.spaceId),
  )
}

export function attemptHarnessApproval(input: {
  readonly taskId: string
  readonly attemptId: string
  readonly spaceId: string
}) {
  return attemptPlacePermission(input).pipe(
    Effect.map((resolved): HarnessApproval | undefined =>
      resolved.kind === "refused"
        ? undefined
        : {
            choice: resolved.settings.choice,
            sandbox:
              resolved.placeCheck.managedPolicy?.limits.commandSandbox ===
                "workspace_write" &&
              resolved.placeCheck.declaration !== null &&
              resolved.placeCheck.declaration !== undefined &&
              runsAsItsOwner(resolved.placeCheck.declaration)
                ? "workspace_write"
                : (resolved.placeCheck.declaration?.commandSandbox ?? "none"),
            commandNetwork: resolved.placeCheck.commandNetwork,
          },
    ),
  )
}

export type OuterPermissionReview = {
  readonly requirePerson?: true
  readonly full?: true
  readonly reuseLag?: number
  readonly context?: { readonly [key: string]: Schema.Json }
  readonly note?: string
  readonly taskApproval?: string
  readonly approvalScope?: string
}

function fileAccess(permission: string) {
  switch (permission) {
    case "read":
      return "read" as const
    case "edit":
    case "write":
      return "edit" as const
    default:
      return undefined
  }
}

function askedFile(path: string) {
  const trimmed = path.length > 1 ? path.replace(/\/+$/u, "") : path
  const slash = trimmed.lastIndexOf("/")
  const name = trimmed.slice(slash + 1)
  const parent = trimmed.slice(0, Math.max(slash, 0))
  const folder = parent.slice(parent.lastIndexOf("/") + 1)
  return {
    path,
    name: name.length === 0 ? trimmed : name,
    ...(folder.length === 0 ? {} : { folder }),
  }
}

function askedRequest(input: {
  readonly permission: string
  readonly patterns: readonly [string, ...Array<string>]
  readonly asked: ReadonlyArray<{
    readonly source: string
    readonly parts: ReadonlyArray<string>
  }>
  readonly command: boolean
  readonly outside: boolean
  readonly note: string | undefined
}) {
  return Effect.gen(function* () {
    const access = fileAccess(input.permission)
    if (access !== undefined)
      return input.patterns.every((pattern) => pattern.startsWith("/"))
        ? ({
            kind: "files",
            access,
            files: [
              askedFile(input.patterns[0]),
              ...input.patterns.slice(1).map(askedFile),
            ],
          } satisfies SpaceThreadAskRequest)
        : undefined
    if (!input.command) return undefined
    const described = (source: string) =>
      input.note !== undefined && input.patterns.length === 1
        ? Effect.succeed(input.note)
        : commandSummary({
            source,
            asked:
              input.asked.find((entry) => entry.source === source)?.parts ?? [],
          })
    const [first, ...rest] = input.patterns
    const commands = [
      { command: first, summary: yield* described(first) },
      ...(yield* Effect.forEach(rest, (source) =>
        described(source).pipe(
          Effect.map((summary) => ({ command: source, summary })),
        ),
      )),
    ] as const
    return {
      kind: "commands",
      commands,
      ...(input.outside ? { outsideSandbox: true as const } : {}),
    } satisfies SpaceThreadAskRequest
  })
}

export function authorizeOuterPermission(input: {
  readonly eventBus: GatewayEventBusApi
  readonly request: OuterPermissionAuthorizeInput
  readonly program?: ProgramCommandReview
  readonly annotations?: ToolAnnotations
  readonly reusesReviewsOf?: string
  readonly review?: OuterPermissionReview
  readonly scratch?: TemporaryScratchScope
  readonly asksAlways?: boolean
  readonly onApproved?: (grant: {
    readonly requestTaskId: string
    readonly optionId:
      | "approve"
      | "approve_task"
      | "approve_remember"
      | "approve_script"
  }) => void
}) {
  return Effect.gen(function* () {
    const request = yield* Schema.decodeUnknownEffect(
      OuterPermissionAuthorizeInputSchema,
    )(input.request)
    const permission = request.permission.trim()
    if (permission.length === 0)
      return permissionDenied("Permission name is required.")
    const patterns = [
      ...new Set(
        request.patterns
          .map((pattern) => pattern.trim())
          .filter((pattern) => pattern.length > 0),
      ),
    ]
    if (patterns.length === 0)
      return permissionDenied("Permission patterns are required.")
    const metadata = request.metadata ?? {}
    const taskId = stringField(metadata, "taskId")
    if (!taskId)
      return permissionDenied("Permission requests require an admitted Task.")
    const found = yield* (yield* TaskQueryService).getTask(taskId)
    if (
      Option.isNone(found) ||
      found.value.identity.personId !== request.personId
    )
      return permissionDenied(
        "The permission request does not belong to this Task's author.",
      )
    const task = found.value
    const attemptId = stringField(metadata, "attemptId")
    const attempt = latestOwnAttempt(task)
    if (
      !attemptId ||
      attempt?.execution.attemptRef.attemptId !== attemptId ||
      task.settlement?.lifecycle === "terminal" ||
      attempt.settlement?.lifecycle === "terminal"
    )
      return permissionDenied(
        "Permission requests require the current active Attempt.",
      )
    if (Option.isSome(yield* reviewedRequestOf(task)))
      return permissionDenied("A request reviewer cannot perform actions.")
    const shell = permission === "bash" || permission === "shell"
    const handOver = permission === HAND_OVER_PERMISSION
    const outside = permission === OUTSIDE_SANDBOX_PERMISSION
    const command = shell || outside
    const reviewedByHarness = metadata.reviewedByHarness === true
    const calledPlace = request.place
    const resolved =
      calledPlace === undefined
        ? yield* attemptPlacePermission({
            taskId,
            attemptId: attempt.attemptId,
            spaceId: task.spaceRef.spaceId,
          })
        : yield* placePermission({
            taskId,
            spaceId: task.spaceRef.spaceId,
            placeId: calledPlace.placeId,
            computerId: calledPlace.computerId,
          })
    if (resolved.kind === "refused") return permissionDenied(resolved.message)
    const { placeCheck, place, computer, spaceRules, settings } = resolved
    const refusedHere = placeCannot(
      placeCheck.declaration ?? null,
      command ? ["commands"] : ["tools"],
    )
    if (refusedHere !== undefined) return permissionDenied(refusedHere.sentence)
    if (permission === "network" && !placeCheck.commandNetwork)
      return permissionDenied(
        "Web access is off for this place, so its commands do not reach the network.",
      )
    if (permission === "network" && placeCheck.network === "locked")
      return permissionDenied(
        "The place's network setting forbids internet access.",
      )
    const spaceId = task.spaceRef.spaceId
    const currentRules = (yield* SpaceRulesStore).current(spaceId).pipe(
      Effect.map((view): SpaceRules | null => view.file),
      Effect.catchIf(
        (cause) => cause.code === "rules_missing",
        () => Effect.succeed(null),
      ),
    )
    const permissionIn = (rules: SpaceRules | null) =>
      spacePlacePermission({
        rules,
        placeId: place.placeId,
        computer,
        declared: placeCheck.declaration ?? undefined,
        cap: managedCap(placeCheck.managedPolicy, placeCheck.declaration),
      })
    const ownerAsks = calledPlace?.asks
    const choice = ownerAsks ?? settings.choice
    const commandDecision = command
      ? yield* commandPermission({
          commands: patterns,
          settings,
          ...(input.scratch === undefined ? {} : { scratch: input.scratch }),
        })
      : null
    const requirePerson = input.review?.requirePerson === true
    const fullReview = requirePerson || input.review?.full === true
    const decidedByHarness =
      metadata.decidedByHarness === true &&
      !fullReview &&
      calledPlace === undefined &&
      !TOOL_CALL_PERMISSIONS.has(permission) &&
      permission !== "network"
    const askedText =
      commandDecision === null
        ? patterns.join(", ")
        : askedCommandsText({
            commands: patterns,
            asked: commandDecision.asked,
          })
    const callRunsUnasked =
      !fullReview &&
      TOOL_CALL_PERMISSIONS.has(permission) &&
      input.annotations !== undefined &&
      !toolCallNeedsApproval(input.annotations)
    const unconfinedCommand =
      command &&
      placeCheck.managedPolicy?.limits.commandSandbox !== "workspace_write"
    const allowCommand = (): OuterPermissionAuthorization =>
      unconfinedCommand
        ? { allowed: true, outsideSandbox: true }
        : { allowed: true }
    if (ownerAsks !== undefined && callRunsUnasked) return { allowed: true }
    if (ownerAsks === undefined && input.asksAlways !== true && !handOver) {
      if (commandDecision !== null) {
        if (commandDecision.decision === "forbidden")
          return permissionDenied(
            `Permission denied: a place command rule forbids ${askedText}.`,
          )
        if (outside) {
          if (choice === "full_access" && commandDecision.decision === "allow")
            return allowCommand()
        } else if (
          (commandDecision.decision === "allow" ||
            (decidedByHarness && !commandDecision.byRule)) &&
          (!fullReview || (choice === "full_access" && !requirePerson))
        )
          return commandDecision.decision === "allow"
            ? allowCommand()
            : ({ allowed: true } satisfies OuterPermissionAuthorization)
      } else if (
        decidedByHarness ||
        choice === "full_access" ||
        callRunsUnasked
      )
        return { allowed: true }
      if (
        choice === "full_access" &&
        !(requirePerson && commandDecision?.decision === "allow")
      )
        return permissionDenied(
          "Full access asks no one, so a command a Space command rule asks about is refused.",
        )
    }
    if (
      !handOver &&
      !fullReview &&
      (yield* (yield* RequestTaskService).takeHeldApproval({
        taskId,
        attemptId: attempt.attemptId,
        placeId: place.placeId,
        computerId: computer,
        spaceId: task.identity.spaceId,
        rootId: task.rootRef.taskId,
        personId: task.identity.personId,
        parentTaskId: task.place?.parentWorkspace ?? parentTaskIdOf(task),
        declarationKey:
          stringField(task.origin.metadata, "taskLabel") ??
          task.declaration?.key,
        permission,
        patterns,
        onTaken: (held) => input.onApproved?.(held),
      }))
    )
      return allowCommand()
    if (
      !handOver &&
      !fullReview &&
      (yield* approvedForTask({
        database: yield* SqliteGatewayDatabase,
        taskId,
        placeId: place.placeId,
        computerId: computer,
        spaceId: task.identity.spaceId,
        rootId: task.rootRef.taskId,
        personId: task.identity.personId,
        permission,
        patterns,
      }))
    )
      return allowCommand()
    const commandScope =
      input.program &&
      shell &&
      !fullReview &&
      !outside &&
      !reviewedByHarness &&
      !input.asksAlways &&
      ownerAsks === undefined &&
      choice === "ask_for_approval" &&
      patterns.length === 1 &&
      spaceRules !== null
        ? {
            program: input.program,
            personId: request.personId,
            taskId,
            attemptId,
            spaceId,
            placeId: place.placeId,
            computerId: computer,
            deadlineAt: attempt.execution.deadlineAt,
            policy: canonicalJson([
              settings,
              placeCheck.declaration ?? null,
              placeCheck.managedPolicy ?? null,
            ]),
            rules: canonicalJson(spaceRules),
            permission,
            patterns,
          }
        : undefined
    const scriptGrant = commandScope
      ? yield* programCommandGrant(commandScope)
      : undefined
    if (
      commandScope &&
      scriptGrant &&
      (yield* approvedForProgram(commandScope, scriptGrant))
    )
      return allowCommand()
    const author = personRef(request.personId)
    const now = yield* Clock.currentTimeMillis
    const remaining =
      attempt.execution.deadlineAt === null
        ? undefined
        : Date.parse(attempt.execution.deadlineAt) - now
    if (
      remaining !== undefined &&
      (!Number.isFinite(remaining) || remaining <= 0)
    )
      return permissionDenied("The asking Attempt has expired.")
    const timeoutMs =
      remaining === undefined
        ? request.timeoutMs
        : request.timeoutMs === undefined
          ? remaining
          : Math.min(remaining, request.timeoutMs)
    const createdAt = new Date(now).toISOString()
    const requestId =
      request.requestId ??
      `place-permission:${yield* (yield* Crypto.Crypto).randomUUIDv4}`
    const remembered = (
      rules: SpaceRules,
      prefixes: ReadonlyArray<ReadonlyArray<string>>,
    ) => {
      const current = permissionIn(rules)
      const additions = prefixes.filter(
        (prefix) =>
          !current.commandRules.some(
            (rule) =>
              rule.decision === "allow" &&
              canonicalJson(rule.prefix) === canonicalJson(prefix),
          ),
      )
      return additions.length === 0
        ? null
        : withPlacePermission(rules, {
            placeId: place.placeId,
            computer,
            choice: current.choice,
            commandRules: [
              ...current.commandRules,
              ...additions.map((prefix) => ({
                prefix,
                decision: "allow" as const,
              })),
            ],
          })
    }
    const mayRemember = (rules: SpaceRules) =>
      Effect.gen(function* () {
        if (placeCheck.managedPolicy?.limits.rememberCommandRules === false)
          return false
        const standing = yield* spaceStanding(yield* SqliteGatewayDatabase, {
          spaceId,
          contextIdentityId: author.contextIdentityId,
        })
        if (standing === null) return false
        if (!standing.administers)
          return yield* changesOnlyOwnPlaces({
            spaceId,
            rules,
            person: author,
            files: [],
          })
        const widened = yield* spacePermissionWidenings({
          spaceId,
          rules,
        })
        return foreignWidenings({ widened, actor: author }).length === 0
      })
    const shellPrefixes = shell
      ? yield* rememberCommandPrefixes(
          input.scratch === undefined
            ? { commands: patterns, settings }
            : { commands: patterns, settings, scratch: input.scratch },
        )
      : []
    const proposedRules =
      spaceRules === null ? null : remembered(spaceRules, shellPrefixes)
    const commandPrefixes =
      !fullReview &&
      proposedRules !== null &&
      (yield* mayRemember(proposedRules))
        ? shellPrefixes
        : []
    const delivery = request.delivery ?? {
      kind: "app" as const,
      taskId,
      attemptId,
    }
    const source = request.source ?? "permission_interaction_requester"
    yield* validatePermissionDelivery({
      channels: yield* OuterChannelRepository,
      eventBus: input.eventBus,
      personId: request.personId,
      requestId,
      delivery,
      source,
    })
    const payloadMetadata: GatewayRecord = {
      ...metadata,
      spaceId: task.identity.spaceId,
      taskId,
      attemptId,
      placeId: place.placeId,
      placeComputer: computer,
    }
    const optionResolution: GatewayRecord = { approve: { outcome: "grant" } }
    delete payloadMetadata.scriptGrant
    delete payloadMetadata.bashApprovalScope
    if (scriptGrant) {
      payloadMetadata.scriptGrant = scriptGrant
      optionResolution.approve_script = { outcome: "grant" }
    }
    if (!fullReview) optionResolution.approve_task = { outcome: "grant" }
    if (commandPrefixes.length > 0)
      optionResolution.approve_remember = { outcome: "grant", persist: "space" }
    optionResolution.deny = { outcome: "reject" }
    const note = input.review?.note
    const fence = "`".repeat(
      Math.max(
        3,
        ...[...askedText.matchAll(/`+/gu)].map((run) => run[0].length + 1),
      ),
    )
    const noted = (text: string) =>
      note === undefined ? text : `${fence}\n${askedText}\n${fence}\n${note}`
    const [firstPattern, ...morePatterns] = patterns
    const shownRequest =
      request.message === undefined && firstPattern !== undefined
        ? yield* askedRequest({
            permission,
            patterns: [firstPattern, ...morePatterns],
            asked: commandDecision?.asked ?? [],
            command,
            outside,
            note,
          })
        : undefined
    const presentation: GatewayRecord = {
      title:
        request.title ??
        (calledPlace === undefined || request.message === undefined
          ? "Permission requested"
          : `Permission requested in ${calledPlace.name}`),
      message:
        request.message ??
        noted(
          calledPlace === undefined
            ? `${permission}: ${askedText}`
            : `${permission} in ${calledPlace.name}: ${askedText}`,
        ),
    }
    if (calledPlace !== undefined)
      presentation.place = {
        placeId: calledPlace.placeId,
        computerId: calledPlace.computerId,
        message: request.message ?? noted(`${permission}: ${askedText}`),
      }
    if (shownRequest !== undefined) presentation.request = shownRequest
    presentation.options = handOver
      ? [
          { id: "approve", label: "Continue", style: "primary" },
          { id: "deny", label: "Stop", style: "danger" },
        ]
      : [
          { id: "approve", label: "Approve", style: "primary" },
          ...(scriptGrant
            ? [
                {
                  id: "approve_script",
                  label: "Approve for this script run",
                  style: "secondary",
                },
              ]
            : []),
          ...(fullReview
            ? []
            : [
                {
                  id: "approve_task",
                  label:
                    input.review?.taskApproval ??
                    (TOOL_CALL_PERMISSIONS.has(permission)
                      ? "Approve this tool for this Task"
                      : "Approve for this Task"),
                  style: "secondary",
                },
              ]),
          ...(commandPrefixes.length === 0
            ? []
            : [
                {
                  id: "approve_remember",
                  label: "Approve and remember these commands",
                  style: "secondary",
                },
              ]),
          { id: "deny", label: "Deny", style: "danger" },
        ]
    const payload: GatewayRecord = {
      addressee: { kind: "person", principals: [author] },
      permission,
      patterns,
      place: yield* reviewedPlaceOf({
        check: placeCheck,
        computerId: computer,
        personId: request.personId,
      }),
      metadata: payloadMetadata,
      delivery,
      presentation,
      optionResolution,
    }
    if (input.review?.context !== undefined)
      payload.context = input.review.context
    if (request.scope !== undefined) payload.scope = request.scope
    if (timeoutMs !== undefined)
      payload.expiresAt = new Date(now + timeoutMs).toISOString()
    const reviewed =
      choice === "approve_for_me" &&
      !reviewedByHarness &&
      !handOver &&
      !requirePerson
    const scope: ReviewScoreScope | undefined =
      input.reusesReviewsOf === undefined || fullReview
        ? undefined
        : {
            taskId,
            serverId: input.reusesReviewsOf,
            placeId: place.placeId,
            computerId: computer,
          }
    const reused =
      reviewed &&
      scope !== undefined &&
      Option.isSome(yield* reviewablePayload(payload).pipe(Effect.option))
        ? Option.some({
            scope,
            attemptId: attempt.attemptId,
            ...(yield* reviewedCall({
              scope,
              rootId: task.rootRef.taskId,
              attemptId: attempt.attemptId,
              ...(input.review?.reuseLag === undefined
                ? {}
                : { lag: input.review.reuseLag }),
            })),
          })
        : Option.none()
    if (Option.isSome(reused)) {
      payloadMetadata.reviewedCall = reused.value.call
      if (reused.value.approved) {
        if (reused.value.startScore)
          yield* scoreReusedCall({ ...reused.value, payload })
        return allowCommand()
      }
    }
    const reusableBashKeys =
      reviewed &&
      shell &&
      !outside &&
      !fullReview &&
      !input.asksAlways &&
      commandDecision !== null &&
      commandDecision.reusableKeys !== null &&
      commandDecision.reusableKeys.length > 0
        ? commandDecision.reusableKeys
        : null
    const bashReuse =
      reusableBashKeys === null
        ? undefined
        : {
            spaceId,
            rootId: task.rootRef.taskId,
            personId: request.personId,
            placeId: place.placeId,
            computerId: computer,
            rulesDigest: yield* sha256Hex([
              canonicalJson(settings.commandRules),
            ]),
            keys: reusableBashKeys,
            reviewerPluginId:
              spaceRules?.policies.executionDefaults?.permissionReviewer,
          }
    if (
      bashReuse !== undefined &&
      (yield* approvedBashByReviewerInTaskTree(bashReuse))
    )
      return allowCommand()
    const askAndAwait = Effect.gen(function* () {
      const asked = yield* (yield* TaskInteractionService).request({
        review: reviewed,
        requester: source,
        interaction: {
          id: requestId,
          personId: request.personId,
          kind: "permission",
          status: "pending",
          response: null,
          createdAt,
          updatedAt: createdAt,
          payload,
        },
        authorityContext: {
          permission,
          patterns,
          ...(request.scope === undefined ? {} : { scope: request.scope }),
        },
        syncEvent: createRuntimeEvent({
          personId: request.personId,
          type: "runtime.interaction.asked",
          source,
          requestId,
          spaceId: task.identity.spaceId,
          properties: {
            requestId,
            kind: "permission",
            taskId,
            attemptId,
            permission,
            patterns,
          },
        }),
      })
      const answered = yield* (yield* RequestTaskService)
        .awaitAnswer({
          requestTaskId: asked.requestTaskId,
          ...(timeoutMs === undefined ? {} : { timeoutMs }),
        })
        .pipe(
          Effect.map(Option.some),
          Effect.catchIf(
            (cause) => cause.expired,
            () => Effect.succeedNone,
          ),
        )
      if (Option.isNone(answered))
        return permissionDenied(
          `Nobody answered the request to approve this call within ${requestWaitSpan(Date.parse(requestExpiresAt({ payload, createdAt })) - now)}, so it did not run.`,
        )
      const answer = answered.value
      if (Option.isSome(reused))
        yield* recordAnsweredCall({
          ...reused.value,
          reviewTaskId: answer.reviewTaskId,
        })
      const selection = yield* Schema.decodeUnknownEffect(
        PermissionSelectionSchema,
      )(answer.response, { onExcessProperty: "error" })
      if (selection.optionId === "deny" || selection.optionId === "reject")
        return permissionDenied(
          selection.message ?? "The person denied this request.",
        )
      if (selection.optionId === "approve_script") {
        if (
          !commandScope ||
          !scriptGrant ||
          answer.answeredBy !== "person" ||
          (yield* programCommandGrant(commandScope))?.scope !==
            scriptGrant.scope ||
          !(yield* approvedForProgram(commandScope, scriptGrant))
        )
          return permissionDenied(
            "The program, permission or its limits changed. Ask again before running this command.",
          )
      }
      if (
        selection.optionId === "approve_remember" &&
        answer.answeredBy === "person" &&
        commandPrefixes.length > 0
      ) {
        const latest = yield* currentRules
        const rules =
          latest === null ? null : remembered(latest, commandPrefixes)
        if (rules !== null) {
          const committed = yield* (yield* SpaceRulesService).commit({
            personId: request.personId,
            spaceId,
            rules,
            author: { kind: "person" },
            operationId: `remember:${requestId}`,
          })
          if (
            !committed.applied &&
            committed.diagnostics.some(
              (diagnostic) => diagnostic.severity === "error",
            )
          )
            return permissionDenied(
              `The remembered command rule could not be added to the Space's permissions: ${committed.diagnostics
                .filter((diagnostic) => diagnostic.severity === "error")
                .map((diagnostic) => diagnostic.message)
                .join(" ")}`,
            )
        }
      }
      input.onApproved?.({
        requestTaskId: asked.requestTaskId,
        optionId: selection.optionId,
      })
      return allowCommand()
    })
    if (bashReuse !== undefined) {
      const lockKey = canonicalJson([
        bashReuse.spaceId,
        bashReuse.rootId,
        bashReuse.personId,
        bashReuse.placeId,
        bashReuse.computerId,
        bashReuse.rulesDigest,
        bashReuse.keys,
      ])
      return yield* bashReviewPermits.withPermit(
        lockKey,
        Effect.gen(function* () {
          if (yield* approvedBashByReviewerInTaskTree(bashReuse))
            return allowCommand()
          payloadMetadata.bashApprovalScope = {
            keys: bashReuse.keys,
            rulesDigest: bashReuse.rulesDigest,
          }
          return yield* askAndAwait
        }),
      )
    }
    return yield* askAndAwait
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning("Place authorization failed.", {
        cause: messageFromUnknown(cause),
      }).pipe(Effect.as(permissionDenied(messageFromUnknown(cause)))),
    ),
  )
}
