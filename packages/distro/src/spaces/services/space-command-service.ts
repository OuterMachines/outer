import { administeredCollectiveSpace } from "#outer/spaces/administered-collective-space"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { spaceOwnerLabel } from "#outer/users/person-label"
import {
  enableAgentHarnesses,
  ensureAgentHarnessModelGraphs,
} from "#outer/spaces/agent-harness-plugins"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  booleanField,
  nullableStringField,
  stringField,
} from "#outer/gateway/http/fields"
import {
  mcpServerResponse,
  toUserSpaceResponse,
} from "#outer/gateway/http/projections"
import { type RuntimeUserSpaceRecord } from "#outer/gateway/http/types"
import { forgetSpaceNameToMake } from "#outer/apps/repository"
import { OuterMcpRepository } from "#outer/mcp/repository"
import { capturedServices } from "#outer/effect/captured-services"
import { nowIso } from "#outer/shared/time"
import { SpaceCallableActivationService } from "#outer/spaces/callable-activation-service"
import { fittedSpaceAvatar } from "#outer/spaces/space-avatar"
import { SpaceWorkspaceDefinitionSchema } from "#outer/spaces/space-composition"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { writeCurrentPreparedSkillBinding } from "#outer/spaces/services/current-prepared-skill-registry"
import {
  buildProjectionData,
  resolveProjectionRuntime,
} from "#outer/spaces/services/space-projection-data"
import { mcpServersForSpace } from "#outer/spaces/services/space-projection-loaders"
import { publishSpaceProjectionChange } from "#outer/spaces/services/space-projection-publication"
import {
  mcpServerEnabledForSpace,
  spaceMcpServerLines,
} from "#outer/spaces/services/space-projection/mcp"
import {
  hasField,
  metadataRecord,
} from "#outer/spaces/services/space-projection/metadata"
import {
  installSpaceRules,
  SpaceRulesCommitError,
  withNewSpaceFolder,
  SpaceRulesService,
  type SpaceRulesServiceApi,
} from "#outer/spaces/services/space-rules-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { SpaceRuntimeModelDescriptorSchema } from "@outer/spaces"
import { type SpaceRules } from "@outer/gate/contracts/space-rules"
import { SpaceSpeakerIdentitySchema } from "@outer/gate/contracts/spaces"
import { createSpace, settleOwnerFolder } from "#outer/folders/space-folder"
import { agentExecutionDefaults } from "#outer/spaces/message-execution-setup"
import { accountSettingsForPerson } from "#outer/users/account-settings"
import { mountHeldSpaceUnder } from "#outer/spaces/designations"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import {
  type SpaceCreateInput,
  type SpaceMcpTaskServerInput,
  type SpaceModuleMutationResult,
  type SpaceModuleMutationsInput,
  type SpaceOperationContext,
  type SpaceSkillBindingInput,
  type SpaceUpdateInput,
} from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  SpacePlaceAttachments,
  withInitialSpacePlaces,
} from "#outer/execution-host/space-place-attachments"
import { setSpaceOwnPlace } from "#outer/execution-host/space-own-places"
import { SpaceCommandService } from "@outer/gate/contracts/spaces"
import { Context, Data, Effect, Layer, Option, Schema } from "effect"
import { SeatPlacement, whileSpaceIsMade } from "#outer/fleet/seat-placement"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_SPACE_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import { JournalReader } from "#outer/journal/read"
import { createRuntimeEvent } from "#outer/runtime/events"
import { publishToSpaceReaders } from "#outer/spaces/space-reader-events"
import { ProductPluginLifecycleService } from "#outer/plugins/product-plugins"

const NEW_SPACE_NAME = "New Space"
const NEW_SPACE_COLOR = "sky"
const SPACE_IDENTITY_FIELDS: ReadonlyArray<string> = [
  "displayName",
  "description",
  "spaceAvatar",
  "spaceColor",
]

const makeSpaceCommands = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const mounts = yield* SpaceMountRepository
  const callableActivation = yield* SpaceCallableActivationService
  const activate = (input: Parameters<typeof callableActivation.activate>[0]) =>
    afterSqliteTransactionCommit(
      callableActivation.activate(input).pipe(Effect.asVoid),
      database,
      JSON.stringify([
        "space-callable-activation",
        input.personId,
        input.spaceId,
      ]),
    )
  const reader = yield* JournalReader
  const eventBus = yield* Effect.serviceOption(GatewayEventBus)
  const announceSettingsChange = (space: {
    readonly spaceId: string
    readonly spaceSlug: string
  }) =>
    Option.match(eventBus, {
      onNone: () => Effect.void,
      onSome: (bus) =>
        afterSqliteTransactionCommit(
          publishToSpaceReaders({
            reader,
            bus,
            space,
            event: ({ personId, spaceId }) =>
              createRuntimeEvent({
                personId,
                type: RUNTIME_EVENT_SPACE_CHANGED,
                source: "space-settings",
                spaceId,
                properties: { spaceId },
              }),
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                `Space ${space.spaceSlug} settings were saved but their live update was not published.`,
                cause,
              ),
            ),
          ),
          database,
          `space-settings-changed:${space.spaceId}`,
        ),
    })
  const rulesService = yield* SpaceRulesService
  const rulesStore = yield* SpaceRulesStore
  const rulesMutationContext =
    yield* Effect.context<SpaceRulesMutationServices>()
  const update = (
    context: SpaceOperationContext,
    spaceSlug: string,
    input: SpaceUpdateInput,
  ) =>
    Effect.gen(function* () {
      const spaces = yield* OuterSpacesRepository
      const personId = context.actingPrincipal.contextIdentityId
      const actingPrincipal = context.actingPrincipal
      const current = yield* spaces.getUserSpace(actingPrincipal, spaceSlug)
      if (!current) return { space: null }
      const updated = {
        ...current,
        workspaceMode: hasField(input, "workspaceMode")
          ? yield* decodeSpaceWorkspaceMode(
              stringField(input, "workspaceMode", current.workspaceMode),
            )
          : current.workspaceMode,
        workingDirectory: hasField(input, "workingDirectory")
          ? nullableStringField(input, "workingDirectory")
          : current.workingDirectory,
        updatedAt: nowIso(),
      } satisfies RuntimeUserSpaceRecord
      const saved = yield* spaces.upsertUserSpace(actingPrincipal, updated)
      if (hasField(input, "workingDirectory"))
        yield* settleOwnerFolder({
          actor: actingPrincipal,
          spaceId: saved.id,
          previous: current.workingDirectory,
          next: updated.workingDirectory,
        })
      const settingsChanged = SPACE_IDENTITY_FIELDS.some((field) =>
        hasField(input, field),
      )
      const identityOnly =
        settingsChanged &&
        Object.keys(input).every((field) =>
          SPACE_IDENTITY_FIELDS.includes(field),
        )
      const runtimeChanged =
        hasField(input, "speakerIdentity") || hasField(input, "model")
      if (settingsChanged || runtimeChanged) {
        const view = yield* rulesStore.current(current.id)
        yield* failOnRulesCommitErrors(
          yield* rulesService
            .commit({
              personId,
              spaceId: current.id,
              rules: yield* rulesWithSpaceUpdate(view.file, input),
              author: { kind: "person" },
              base: { digest: view.revision.digest },
              refreshRuntime: runtimeChanged,
              ...(runtimeChanged
                ? {}
                : {
                    skipAmbientDiagnostics: true,
                    declarationsInBackground: true,
                  }),
            })
            .pipe(Effect.provide(rulesMutationContext)),
        )
      }
      yield* publishSpaceProjectionChange({
        personId,
        source: "space-command-service",
        scope: "space",
        spaceSlug,
        projection: { spaceId: current.id },
        areas: ["spaces", "capabilities"],
        reason: `space:${spaceSlug}:updated`,
      })
      if (!identityOnly)
        yield* activate({
          personId,
          spaceId: saved.id,
          reason: `space:${spaceSlug}:updated`,
        })
      if (settingsChanged)
        yield* announceSettingsChange({ spaceId: saved.id, spaceSlug })
      return {
        space: toUserSpaceResponse(
          (yield* spaces.getUserSpace(actingPrincipal, spaceSlug)) ?? saved,
        ),
      }
    })
  const updateContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof update>>>()
  const create = (context: SpaceOperationContext, input: SpaceCreateInput) =>
    Effect.suspend(() => {
      const spaceId = crypto.randomUUID()
      return whileSpaceIsMade(
        database,
        spaceId,
        makeSpace(context, input, spaceId),
      )
    })
  const makeSpace = (
    context: SpaceOperationContext,
    input: SpaceCreateInput,
    spaceId: string,
  ) =>
    Effect.gen(function* () {
      const productPlugins = yield* ProductPluginLifecycleService
      yield* productPlugins.requireAgentPlugins(input.agentPlugins ?? [])
      yield* productPlugins.requireSpacePlugins(input.spacePlugins ?? [])
      const displayName = stringField(input, "displayName", NEW_SPACE_NAME)
      const description = hasField(input, "description")
        ? nullableStringField(input, "description")
        : null
      const chosenAvatar = hasField(input, "spaceAvatar")
        ? nullableStringField(input, "spaceAvatar")
        : null
      const avatar =
        chosenAvatar === null ? null : yield* fittedSpaceAvatar(chosenAvatar)
      const color = hasField(input, "spaceColor")
        ? nullableStringField(input, "spaceColor")
        : NEW_SPACE_COLOR
      const agentId = input.agentId
      const agent =
        agentId === undefined
          ? undefined
          : (yield* accountSettingsForPerson(
              context.actingPrincipal.contextIdentityId,
            ).pipe(Effect.orElseSucceed(() => null)))?.agents?.[agentId]
      if (agentId !== undefined && agent === undefined)
        return yield* new SpaceModuleMutationRefused({
          message: `You have no agent named ${agentId}, so no Space was made.`,
        })
      const rules: SpaceRules = {
        name: displayName,
        description: description ?? undefined,
        avatar: avatar ?? undefined,
        color: color ?? undefined,
        settings: hasField(input, "settings")
          ? (metadataRecord(input.settings) ?? {})
          : {},
        intents: [],
        mcpServers: [],
        plugins: [],
        declarations: [],
        off: [],
        policies:
          agentId === undefined || agent === undefined
            ? {}
            : {
                executionDefaults: agentExecutionDefaults({ agentId, agent }),
              },
        permissions: [],
      }
      const places = yield* Effect.serviceOption(SpacePlaceAttachments)
      const initial = Option.isSome(places)
        ? yield* withInitialSpacePlaces(rules, context.actingPrincipal).pipe(
            Effect.provideService(SpacePlaceAttachments, places.value),
          )
        : { rules, own: [] }
      const offeredPlaces = yield* rulesService.offeredPlaces(initial.rules)
      const runtime = yield* resolveProjectionRuntime(context)
      const actingPrincipal = context.actingPrincipal
      const spaces = yield* OuterSpacesRepository
      const freeSlug = spaces
        .listUserSpaces(actingPrincipal)
        .pipe(
          Effect.map((listed) =>
            createSpaceSlug(
              input,
              new Set([
                ...runtime.plan.spaceModules.map((module) => module.space.slug),
                ...listed.map((space) => space.slug),
              ]),
              NEW_SPACE_NAME,
            ),
          ),
        )
      return yield* withNewSpaceFolder(
        {
          actor: actingPrincipal,
          space: { id: spaceId, slug: yield* freeSlug },
          rules: initial.rules,
        },
        (made) =>
          withSqliteTransaction(
            Effect.gen(function* () {
              const createdAt = nowIso()
              const personId = actingPrincipal.contextIdentityId
              const slug = yield* freeSlug
              const workspaceMode = yield* decodeSpaceWorkspaceMode(
                stringField(input, "workspaceMode", "shared"),
              )
              const workingDirectory = hasField(input, "workingDirectory")
                ? nullableStringField(input, "workingDirectory")
                : null
              const space = {
                id: spaceId,
                slug,
                displayName,
                description,
                workspaceMode,
                workingDirectory,
                provenance: null,
                createdAt,
                updatedAt: createdAt,
              } satisfies Omit<RuntimeUserSpaceRecord, "ownerPrincipal">
              const saved = yield* createSpace({
                actor: actingPrincipal,
                space,
                folder: made.folder,
              })
              yield* forgetSpaceNameToMake(database.db, {
                personId,
                name: slug,
                madeByConnectionId: context.madeByAppConnectionId,
              })
              yield* mounts.mountUnderMain({
                viewer: actingPrincipal,
                spaceId: saved.id,
                createdAt,
              })
              if (input.parentSpaceId !== undefined)
                yield* mountHeldSpaceUnder({
                  person: actingPrincipal,
                  spaceId: saved.id,
                  parentSpaceId: input.parentSpaceId,
                }).pipe(
                  Effect.provideService(SpaceMountRepository, mounts),
                  Effect.provideService(SqliteGatewayDatabase, database),
                )
              yield* installSpaceRules({
                spaceId: saved.id,
                personId,
                rules: initial.rules,
                offeredPlaces,
                staged: made.rules,
              })
              for (const own of initial.own)
                if (own.ownedBy !== null)
                  yield* setSpaceOwnPlace({
                    database,
                    spaceId: saved.id,
                    person: { personId: personId, ownedBy: own.ownedBy },
                    placeId: own.placeId,
                    computer: own.computer,
                    attached: true,
                  })
              yield* publishSpaceProjectionChange({
                personId,
                source: "space-command-service",
                scope: "user",
                projection: { spaceId: saved.id },
                areas: ["spaces", "capabilities"],
                reason: `space:${slug}:created`,
              })
              yield* activate({
                personId,
                spaceId: saved.id,
                reason: `space:${slug}:created`,
              })
              return {
                space: {
                  ...toUserSpaceResponse(saved),
                  spaceAvatar: rules.avatar ?? null,
                  spaceColor: rules.color ?? null,
                },
              }
            }),
            database,
          ),
      )
    }).pipe(
      Effect.tap((created) =>
        Effect.flatMap(ProductPluginLifecycleService, (plugins) =>
          plugins.initializeDefaults({
            personId: context.actingPrincipal.contextIdentityId,
            space: created.space.id,
            agentPlugins: input.agentPlugins ?? [],
            spacePlugins: input.spacePlugins,
          }),
        ),
      ),
      Effect.tap((created) =>
        input.agentId === undefined
          ? Effect.void
          : accountSettingsForPerson(
              context.actingPrincipal.contextIdentityId,
            ).pipe(
              Effect.flatMap((settings) => {
                const processorIds = new Set(
                  (
                    settings?.agents?.[input.agentId ?? ""]?.harnesses ?? []
                  ).map((harness) => harness.processorId),
                )
                return enableAgentHarnesses({
                  personId: context.actingPrincipal.contextIdentityId,
                  space: created.space.id,
                  processorIds,
                }).pipe(
                  Effect.andThen(
                    ensureAgentHarnessModelGraphs({
                      personId: context.actingPrincipal.contextIdentityId,
                      processorIds,
                    }),
                  ),
                )
              }),
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A harness the new Space's agent uses could not be turned on in it.",
                  { spaceId: created.space.id, cause },
                ),
              ),
            ),
      ),
      Effect.tap((created) =>
        settleOwnerFolder({
          actor: context.actingPrincipal,
          spaceId: created.space.id,
          previous: null,
          next: hasField(input, "workingDirectory")
            ? nullableStringField(input, "workingDirectory")
            : null,
        }).pipe(
          Effect.catch((cause) =>
            Effect.logWarning(
              "The Space's folder will be registered when its first Task starts",
              { spaceId: created.space.id, message: cause.message },
            ),
          ),
        ),
      ),
      Effect.tap((created) =>
        Effect.serviceOption(SeatPlacement).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.void,
              onSome: (placement) =>
                placement
                  .handNewSpace(created.space.id)
                  .pipe(
                    Effect.catchCause((cause) =>
                      Effect.logInfo(
                        "A new Space's head seat stays on this computer until a higher-ranked computer takes it.",
                        { spaceId: created.space.id, cause },
                      ),
                    ),
                  ),
            }),
          ),
        ),
      ),
    )
  const createContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof create>>>()

  const setSkillBinding = (
    context: SpaceOperationContext,
    input: SpaceSkillBindingInput,
  ) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const spaceSlug = stringField(input, "spaceSlug")
        const skillId = stringField(input, "skillId")
        yield* writeCurrentPreparedSkillBinding({
          actingPrincipal: context.actingPrincipal,
          spaceSlug,
          skillId,
          enabled: booleanField(input, "enabled"),
        })
        yield* publishSpaceProjectionChange({
          personId: context.actingPrincipal.contextIdentityId,
          source: "space-command-service",
          scope: "space",
          spaceSlug,
          projection: "account",
          areas: ["skills", "capabilities"],
          reason: `space_skill:${spaceSlug}:${skillId}:updated`,
        })
        return { updated: true, queuedForProcessorRun: false }
      }),
      database,
    )
  const updateMcpTaskServer = (
    context: SpaceOperationContext,
    spaceSlug: string,
    serverId: string,
    input: SpaceMcpTaskServerInput,
  ) =>
    Effect.gen(function* () {
      const personId = context.actingPrincipal.contextIdentityId
      const owned = yield* (yield* OuterSpacesRepository).getUserSpace(
        context.actingPrincipal,
        spaceSlug,
      )
      const space =
        owned ??
        (yield* administeredCollectiveSpace(context.actingPrincipal, spaceSlug))
      if (space === null)
        return yield* spaceMcpServersNotChangeable(
          context.actingPrincipal,
          spaceSlug,
        )
      const slug = space.slug
      const view = yield* rulesStore.current(space.id)
      const projected = yield* buildProjectionData(context, undefined, slug)
      const data =
        owned === null
          ? { ...projected, userSpaces: [space], spaceRules: [view] }
          : projected
      const effective = (yield* mcpServersForSpace(data, slug)).find(
        (server) => server.serverId === serverId,
      )
      if (!effective)
        return yield* new SpaceMcpServerRefused({
          code: "mcp_server_not_found",
          message: `MCP server "${serverId}" not found`,
        })
      if (effective.hidden || effective.locked)
        return yield* new SpaceMcpServerRefused({
          code: "mcp_server_plugin_managed",
          message: `MCP server "${serverId}" is managed by its plugin.`,
        })
      const enabled = booleanField(
        input,
        "enabled",
        yield* mcpServerEnabledForSpace({
          data,
          spaceSlug: slug,
          server: effective,
        }),
      )
      const personal = (yield* (yield* OuterMcpRepository).listMcpServers({
        personId,
      })).some((server) => server.serverId === serverId)
      const mcpServers = spaceMcpServerLines({
        lines: view.file.mcpServers,
        serverId,
        enabled,
        personal,
      })
      const committed = yield* rulesService.commit({
        personId,
        spaceId: space.id,
        rules: { ...view.file, mcpServers: [...mcpServers] },
        author: { kind: "person" },
        base: { digest: view.revision.digest },
      })
      if (!committed.applied)
        return yield* new SpaceModuleMutationRefused({
          message:
            committed.diagnostics
              .map((diagnostic) => diagnostic.message)
              .join(" ") ||
            `MCP server "${serverId}" could not be changed in this Space.`,
        })
      yield* publishSpaceProjectionChange({
        personId,
        source: "space-command-service",
        scope: "space",
        spaceSlug: slug,
        projection: { spaceId: space.id },
        areas: ["mcp_servers", "capabilities"],
        reason: `space_mcp_server:${slug}:${serverId}:changed`,
      })
      return {
        mcpServer: {
          ...mcpServerResponse({ ...effective, enabled }),
          enabled,
          settings: null,
          spaceSlug: slug,
        },
      }
    })
  const bindingServices =
    yield* capturedServices<
      Effect.Services<
        ReturnType<typeof setSkillBinding | typeof updateMcpTaskServer>
      >
    >()

  return SpaceCommandService.of({
    create: (context, input) =>
      create(context, input).pipe(Effect.provide(createContext)),
    update: (context, spaceSlug, input) =>
      update(context, spaceSlug, input).pipe(Effect.provide(updateContext)),
    applyModuleMutations: (context, spaceSlug, input) =>
      applySpaceRulesMutations({
        context,
        rulesService,
        rulesMutationContext,
        spaceSlug,
        mutations: input,
      }),
    setContributionBinding: (context, input) =>
      Effect.gen(function* () {
        const serviceId = stringField(input, "contributionId")
        return yield* Effect.fail(
          retiredContributionBindingError({ serviceId }),
        )
      }),
    setSkillBinding: (context, input) =>
      setSkillBinding(context, input).pipe(Effect.provide(bindingServices)),
    updateMcpTaskServer: (context, spaceSlug, serverId, input) =>
      updateMcpTaskServer(context, spaceSlug, serverId, input).pipe(
        Effect.provide(bindingServices),
      ),
  })
})

export const outerSpaceCommandServiceLayer = Layer.effect(
  SpaceCommandService,
  makeSpaceCommands,
)

const MAX_VISIBLE_SPACE_SLUG_LENGTH = 64

const decodeSpaceWorkspaceMode = Schema.decodeUnknownEffect(
  Schema.required(SpaceWorkspaceDefinitionSchema.fields.mode),
  { onExcessProperty: "error" },
)

function displayNameSlugBase(displayName: string): string | null {
  const slug = displayName
    .trim()
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/'/g, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/[-_]{2,}/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, MAX_VISIBLE_SPACE_SLUG_LENGTH)
    .replace(/[-_]+$/g, "")
  return slug ? slug : null
}

function uniqueVisibleSpaceSlug(
  preferredSlug: string,
  existingSlugs: ReadonlySet<string>,
): string {
  if (!existingSlugs.has(preferredSlug)) return preferredSlug
  for (let index = 2; ; index += 1) {
    const suffix = `-${index}`
    const base =
      preferredSlug
        .slice(0, MAX_VISIBLE_SPACE_SLUG_LENGTH - suffix.length)
        .replace(/[-_]+$/g, "") || "space"
    const candidate = `${base}${suffix}`
    if (!existingSlugs.has(candidate)) return candidate
  }
}

export function createSpaceSlug(
  input: SpaceCreateInput,
  existingSlugs: ReadonlySet<string>,
  fallbackDisplayName?: string | null,
) {
  const explicitSlug = stringField(input, "slug")
  if (explicitSlug) return explicitSlug
  const displayName = stringField(
    input,
    "displayName",
    fallbackDisplayName ?? "",
  )
  const preferredSlug =
    displayNameSlugBase(displayName) ?? `space-${crypto.randomUUID()}`
  return uniqueVisibleSpaceSlug(preferredSlug, existingSlugs)
}

type SpaceRulesMutationServices =
  | Effect.Services<ReturnType<SpaceRulesServiceApi["applyMutations"]>>
  | Effect.Services<ReturnType<SpaceRulesServiceApi["commit"]>>

function applySpaceRulesMutations(input: {
  readonly context: SpaceOperationContext
  readonly rulesService: SpaceRulesServiceApi
  readonly rulesMutationContext: Context.Context<SpaceRulesMutationServices>
  readonly spaceSlug: string
  readonly mutations: SpaceModuleMutationsInput
  readonly refreshRuntime?: boolean
}) {
  return Effect.gen(function* () {
    const space =
      (yield* (yield* OuterSpacesRepository).getUserSpace(
        input.context.actingPrincipal,
        input.spaceSlug,
      )) ??
      (yield* administeredCollectiveSpace(
        input.context.actingPrincipal,
        input.spaceSlug,
      ))
    if (space === null)
      return yield* new SpaceRulesCommitError({
        code: "space_missing",
        message: `Space "${input.spaceSlug}" was not found.`,
      })
    return yield* input.rulesService.applyMutations({
      personId: input.context.actingPrincipal.contextIdentityId,
      spaceId: space.id,
      mutations:
        input.context.actingAttemptId === undefined
          ? input.mutations
          : {
              ...input.mutations,
              submittedByAttemptId: input.context.actingAttemptId,
            },
      ...(input.refreshRuntime === undefined
        ? {}
        : { refreshRuntime: input.refreshRuntime }),
    })
  }).pipe(Effect.provide(input.rulesMutationContext))
}

export class SpaceModuleMutationRefused extends Data.TaggedError(
  "SpaceModuleMutationRefused",
)<{
  readonly message: string
}> {}

export class SpaceMcpServerRefused extends Data.TaggedError(
  "SpaceMcpServerRefused",
)<{
  readonly code:
    | "mcp_server_not_found"
    | "mcp_server_plugin_managed"
    | "mcp_server_owner_only"
  readonly message: string
}> {}

function spaceMcpServersNotChangeable(
  person: ContextIdentityRef,
  spaceSlug: string,
) {
  return Effect.gen(function* () {
    const joined = (yield* (yield* OuterSpacesRepository).listJoinedSpaces(
      person,
    )).find((space) => space.slug === spaceSlug || space.id === spaceSlug)
    if (joined === undefined)
      return yield* new SpaceRulesCommitError({
        code: "space_missing",
        message: `Space "${spaceSlug}" was not found.`,
      })
    return yield* new SpaceMcpServerRefused({
      code: "mcp_server_owner_only",
      message: `Only ${(yield* spaceOwnerLabel(joined.id)).name}, who owns this Space, turns its MCP servers on and off. Nothing changed.`,
    })
  })
}

function failOnRulesCommitErrors(result: {
  readonly applied: boolean
  readonly diagnostics: ReadonlyArray<{
    readonly severity: string
    readonly message: string
  }>
}) {
  if (result.applied) return Effect.succeed(result)
  return Effect.fail(
    new SpaceModuleMutationRefused({
      message:
        result.diagnostics
          .filter((diagnostic) => diagnostic.severity === "error")
          .map((diagnostic) => diagnostic.message)
          .join("\n") || "The Space rules change was not applied.",
    }),
  )
}

function rulesWithSpaceUpdate(rules: SpaceRules, input: SpaceUpdateInput) {
  return Effect.gen(function* () {
    const speakerIdentity =
      input.speakerIdentity === undefined
        ? undefined
        : yield* Schema.encodeUnknownEffect(
            Schema.NullOr(SpaceSpeakerIdentitySchema),
          )(input.speakerIdentity)
    const model = !hasField(input, "model")
      ? undefined
      : input.model === null || input.model === undefined
        ? null
        : yield* Schema.decodeUnknownEffect(SpaceRuntimeModelDescriptorSchema)(
            input.model,
          )
    const { model: _model, ...runtimeWithoutModel } = rules.runtime ?? {}
    const avatar =
      input.spaceAvatar === undefined ||
      input.spaceAvatar === null ||
      input.spaceAvatar === rules.avatar
        ? input.spaceAvatar
        : yield* fittedSpaceAvatar(input.spaceAvatar)
    const next = {
      ...rules,
      name: hasField(input, "displayName")
        ? stringField(input, "displayName", rules.name)
        : rules.name,
      description: hasField(input, "description")
        ? nullableStringField(input, "description")
        : rules.description,
      avatar: avatar === undefined ? rules.avatar : avatar,
      color: input.spaceColor === undefined ? rules.color : input.spaceColor,
      settings:
        speakerIdentity === undefined
          ? rules.settings
          : { ...rules.settings, speakerIdentity },
      runtime:
        model === undefined
          ? rules.runtime
          : model === null
            ? runtimeWithoutModel
            : { ...runtimeWithoutModel, model },
    }
    return next satisfies SpaceRules
  })
}

export function failOnModuleMutationErrors(
  result: SpaceModuleMutationResult,
): Effect.Effect<SpaceModuleMutationResult, SpaceModuleMutationRefused> {
  const errors = result.diagnostics.filter(
    (diagnostic) => diagnostic.severity === "error",
  )
  if (errors.length === 0) return Effect.succeed(result)
  return Effect.fail(
    new SpaceModuleMutationRefused({
      message: errors.map((diagnostic) => diagnostic.message).join("\n"),
    }),
  )
}

function retiredContributionBindingError(input: {
  readonly serviceId: string
}): Error {
  return new Error(
    `space_module.service_graph_retired: Declaration contribution binding "${input.serviceId}" is retired. Mutate requirements, bindings, or first-class declaration fields instead.`,
  )
}
