import type { BoundFolder } from "@outer/gate/contracts/space-resources"
import { placeKey, placeFolderModeRefusal } from "@outer/gate/contracts/place"
import {
  announceArrivedSpacePlacesChanged,
  announceSpacePlacesChanged,
} from "#outer/execution-host/offered-places-announcement"
import {
  PERSON_ONLY_SETTING,
  personOnlyMutationsChange,
  personOnlySettingMessage,
} from "#outer/spaces/person-only-settings"
import { announceArrivedSpaceIdentityChanged } from "#outer/spaces/space-identity-arrivals"
import { setSpaceOwnPlace } from "#outer/execution-host/space-own-places"
import {
  type SpaceCompileDiagnostic,
  type SpaceModuleMutation,
  type SpaceModuleMutationResult,
  type SpaceModuleMutationsInput,
} from "@outer/gate"
import { eq } from "drizzle-orm"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import { placeCannot, runsAsItsOwner } from "@outer/gate/contracts/space-places"
import {
  isAccountSpace,
  SPACE_INSTRUCTIONS_PATH,
  type SpaceRules,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect"
import {
  SpaceExecutionDefaultsSchema,
  type SpaceExecutionDefaults,
} from "@outer/gate/contracts/execution-selection"
import type { RuntimeUserSpaceRecord } from "#outer/gateway/http/types"
import {
  SpaceFolderSpaceIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import { unattachedPrewarmFolders } from "#outer/folders/prewarm"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  afterSqliteTransactionCommit,
  outsideSqliteTransaction,
  SqliteTransactionContext,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import type { SpaceFolderFileChange } from "#outer/folders/space-folder-files"
import { UserRuntimeRefreshRequestService } from "#outer/runtime/user-runtime-refresh-request-service"
import { SpaceCallableActivationService } from "#outer/spaces/callable-activation-service"
import { OuterRuntimeProviderAvailabilityRepository } from "#outer/spaces/provider-state-repository"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import { resolveProcessorModelCatalogForProviders } from "#outer/spaces/services/space-model-constraints"
import { publishSpaceProjectionChange } from "#outer/spaces/services/space-projection-publication"
import {
  applySpaceRulesMutations,
  bindPlaceMutation,
} from "#outer/spaces/space-module-mutations"
import { requestSpaceRulesChange } from "#outer/spaces/space-rules-request"
import {
  type OfferedPlaceDeclaration,
  type StagedSpaceRulesFiles,
  type SpaceRulesAuthor,
  SpaceRulesError,
  SpaceRulesStore,
  type SpaceRulesView,
  SpaceRulesPrepared,
  SpaceRulesWriter,
  spaceRulesFiles,
} from "#outer/spaces/space-rules"
import {
  readRulesSpace,
  spaceRulesFailure,
  type SpaceRulesPin,
} from "#outer/spaces/space-rules-read"
import { mergeSpaceRules } from "#outer/spaces/space-rules-merge"
import { OuterUsersRepository } from "#outer/users/repository"
import { spaceOwnerLabel } from "#outer/users/person-label"
import {
  ownerOnlyChangesRefusal,
  ownerOnlyChangesRefused,
  withoutOwnerOnlyChanges,
} from "#outer/spaces/owner-only-settings"
import { spaceStanding } from "#outer/spaces/space-standing"
import { accountFileDiagnostics } from "#outer/users/account-files"
import {
  pinInstallDiagnostics,
  pinSecretDiagnostics,
} from "#outer/plugins/plugin-secret-pins"
import {
  discardSpaceFolder,
  prepareSpaceFolder,
} from "#outer/folders/space-folder"
import {
  type PreparedSpaceFolderRegistration,
  SpaceFolderRuntimeService,
} from "#outer/folders/service"
import { mcpServerDefinitionRefusal } from "@outer/gate/contracts/account-settings"
import { listActiveDistributionProviderAuthDefinitionsForUser } from "#outer/users/services/provider-auth-catalog"
import { SpaceConverge } from "#outer/spaces/space-converge-service"
import { outsideTaskLeases } from "#outer/task/commands/service"
import { SpaceRulesDerivation } from "#outer/spaces/space-rules-derivation-service"
import { reconcileSpaceFolders } from "#outer/spaces/space-folder-declarations"
import { JournalReader } from "#outer/journal/read"
import { publishRuntimeConfigurationUpdated } from "#outer/runtime/configuration-events"
import { invalidateModelProviderRuntimeCache } from "#outer/runtime/services/model-provider-runtime"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { reviseProjectionData } from "#outer/spaces/services/space-projection-invalidation"

type SpaceRulesCommitAuthor =
  | { readonly kind: "person" }
  | { readonly kind: "attempt"; readonly attemptId: string }
  | { readonly kind: "system"; readonly reason: string }
  | { readonly kind: "reviewer"; readonly taskId: string }

type AskedFileChange = SpaceFolderFileChange & {
  readonly before?: string | null
}

type SpaceRulesCommit = {
  readonly personId: string
  readonly spaceId: string
  readonly rules: SpaceRules
  readonly instructions?: string | null
  readonly instructionsBefore?: string | null
  readonly author: SpaceRulesCommitAuthor
  readonly base?: { readonly digest: string | null }
  readonly madeFrom?: SpaceRulesPin
  readonly operationId?: string
  readonly refreshRuntime?: boolean
  readonly refreshReason?: string
  readonly skipAmbientDiagnostics?: boolean
  readonly declarationsInBackground?: boolean
  readonly files?: ReadonlyArray<AskedFileChange>
  readonly ownerApp?: {
    readonly connectionId: string | null
    readonly appId: string | null
  }
  readonly offeredPlaces?: ReadonlyArray<OfferedPlaceDeclaration>
  readonly staged?: StagedSpaceRulesFiles
  readonly reviewedBindings?: readonly BoundFolder[] | undefined
  readonly expectedVersionId?: string
}

export type SpaceRulesCommitResult = {
  readonly applied: boolean
  readonly diagnostics: ReadonlyArray<SpaceCompileDiagnostic>
  readonly view: SpaceRulesView | null
  readonly requestId: string | null
}

export class SpaceRulesCommitError extends Data.TaggedError(
  "SpaceRulesCommitError",
)<{
  readonly code: SpaceRulesError["code"] | "space_missing"
  readonly message: string
  readonly cause?: unknown
}> {}

function hasErrorDiagnostic(
  diagnostics: ReadonlyArray<{ readonly severity: string }>,
) {
  return diagnostics.some((diagnostic) => diagnostic.severity === "error")
}

function ownerPerson(owner: OwnerPrincipalRef) {
  return owner.kind === "context_identity" ? owner.contextIdentityId : null
}

function pluginsToReload(
  before: SpaceRules | null,
  after: SpaceRules,
): ReadonlyArray<string> | "all" {
  const held = new Map((before?.plugins ?? []).map((pin) => [pin.id, pin]))
  const next = new Map((after.plugins ?? []).map((pin) => [pin.id, pin]))
  const heldChanged = [...held].some(
    ([pluginId, pin]) =>
      canonicalJson(next.get(pluginId) ?? null) !== canonicalJson(pin),
  )
  if (heldChanged) return "all"
  return [...next.keys()].filter((pluginId) => !held.has(pluginId)).toSorted()
}

function rulesBeyondIdentity(rules: SpaceRules) {
  const {
    name: _name,
    description: _description,
    person: _person,
    avatar: _avatar,
    color: _color,
    ...beyond
  } = rules
  return beyond
}

function rulesReachingCallables(rules: SpaceRules) {
  const {
    places: _places,
    folders: _folders,
    law: _law,
    retention: _retention,
    dictation: _dictation,
    calls: _calls,
    permissions: _permissions,
    privateNetwork: _privateNetwork,
    ...reaching
  } = rulesBeyondIdentity(rules)
  return reaching
}

function spaceRulesChangeReach(before: SpaceRules | null, after: SpaceRules) {
  if (before === null) return { runtime: true, callables: true }
  return {
    runtime:
      canonicalJson(rulesBeyondIdentity(before)) !==
      canonicalJson(rulesBeyondIdentity(after)),
    callables:
      canonicalJson(rulesReachingCallables(before)) !==
      canonicalJson(rulesReachingCallables(after)),
  }
}

function refreshRuntimeAfterSpaceRulesChange(input: {
  readonly personId: string
  readonly spaceId: string
  readonly reason: string
  readonly pluginIds: ReadonlyArray<string> | "all"
  readonly callables?: boolean
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const refresh = Effect.gen(function* () {
      yield* (yield* OuterRuntimeProviderAvailabilityRepository).clearProviderAvailabilityForPerson(
        { personId: input.personId, spaceId: input.spaceId },
      )
      yield* invalidateModelProviderRuntimeCache({ personId: input.personId })
      if (input.pluginIds === "all" || input.pluginIds.length > 0)
        yield* (yield* UserRuntimeRefreshRequestService).request({
          personId: input.personId,
          spaceId: input.spaceId,
          pluginIds: input.pluginIds,
          reason: input.reason,
        })
      if (input.callables !== false)
        yield* (yield* SpaceCallableActivationService).activate({
          personId: input.personId,
          spaceId: input.spaceId,
          reason: input.reason,
        })
    })
    const context = yield* Effect.context<Effect.Services<typeof refresh>>()
    yield* afterSqliteTransactionCommit(
      refresh.pipe(
        Effect.asVoid,
        Effect.provide(withoutSqliteTransaction(context, database)),
      ),
      database,
      JSON.stringify(["space-rules-refresh", input.personId, input.spaceId]),
    )
    yield* publishSpaceProjectionChange({
      personId: input.personId,
      reason: input.reason,
      projection: { spaceId: input.spaceId },
      source: "space-rules",
      scope: "space",
      areas: ["spaces", "capabilities", "tools", "skills"],
    })
  })
}

export function convergeDeclarations(spaceId: string, inBackground = false) {
  return Effect.gen(function* () {
    const converge = yield* Effect.serviceOption(SpaceConverge)
    if (Option.isNone(converge)) return []
    const run = converge.value.converge(spaceId).pipe(
      Effect.map((outcome) =>
        outcome.refusals.map(
          (refusal): SpaceCompileDiagnostic => ({
            severity: "warning",
            code: "space_declarations.refused",
            message: `${refusal.plugin}: ${refusal.message}`,
            path: "declarations",
          }),
        ),
      ),
      Effect.catch((cause) =>
        Effect.logError("The Space's declarations did not converge", {
          spaceId,
          cause,
        }).pipe(
          Effect.as<ReadonlyArray<SpaceCompileDiagnostic>>([
            {
              severity: "warning",
              code: "space_declarations.not_converged",
              message: cause.message,
              path: "declarations",
            },
          ]),
        ),
      ),
    )
    if (!inBackground && Option.isNone(yield* SqliteTransactionContext))
      return yield* run
    yield* afterSqliteTransactionCommit(
      outsideSqliteTransaction(
        outsideTaskLeases(converge.value.convergeInBackground(spaceId)),
      ),
      yield* SqliteGatewayDatabase,
      JSON.stringify(["space-declarations-converge", spaceId]),
    )
    return []
  })
}

const makeSpaceRulesService = Effect.gen(function* () {
  const store = yield* SpaceRulesStore
  const writer = yield* SpaceRulesWriter

  const spaceOf = (personId: string, spaceId: string) =>
    Effect.gen(function* () {
      const actor = personRef(personId)
      const addressed = yield* readRulesSpace(
        yield* SqliteGatewayDatabase,
        spaceId,
      ).pipe(
        Effect.catchIf(
          (cause) => cause.code === "space_missing",
          () => Effect.succeed(null),
        ),
      )
      const space =
        addressed === null
          ? null
          : yield* (yield* OuterSpacesRepository).getUserSpaceById(
              addressed.owner,
              spaceId,
            )
      if (space === null)
        return yield* new SpaceRulesCommitError({
          code: "space_missing",
          message: `Space ${spaceId} has no durable identity.`,
        })
      return { actor, owner: space.ownerPrincipal, space }
    })

  const diagnose = (input: {
    readonly change: SpaceRulesCommit
    readonly slug: string
    readonly owner: OwnerPrincipalRef
    readonly spaceId: string
    readonly compiled: ReadonlyArray<SpaceCompileDiagnostic>
  }) =>
    Effect.gen(function* () {
      const change = input.change
      const blocking = input.compiled
      if (change.skipAmbientDiagnostics === true)
        return { blocked: hasErrorDiagnostic(blocking), diagnostics: blocking }
      const users = yield* OuterUsersRepository
      const [providers, providerAuthRecords] = yield* Effect.all(
        [
          listActiveDistributionProviderAuthDefinitionsForUser({
            personId: change.personId,
          }),
          users.listProviderAuth(change.personId),
        ] as const,
        { concurrency: 2 },
      )
      const models = resolveProcessorModelCatalogForProviders({
        spaceSlug: input.slug,
        declaration: change.rules,
        providers,
        providerAuthRecords,
      }).diagnostics
      return {
        blocked: hasErrorDiagnostic(blocking),
        diagnostics: [...blocking, ...models],
      }
    })

  const ownerOnlyChanges = (input: {
    readonly asked: SpaceRulesCommit
    readonly spaceId: string
    readonly before: SpaceRulesView | null
  }) =>
    Effect.gen(function* () {
      if (input.asked.author.kind !== "person")
        return { rules: input.asked.rules, diagnostics: [] }
      const standing = yield* spaceStanding(yield* SqliteGatewayDatabase, {
        spaceId: input.spaceId,
        contextIdentityId: input.asked.personId,
      }).pipe(Effect.orDie)
      if (standing?.administers === true)
        return { rules: input.asked.rules, diagnostics: [] }
      const kept = withoutOwnerOnlyChanges({
        before: input.before?.file ?? null,
        proposed: input.asked.rules,
      })
      if (!ownerOnlyChangesRefused(kept.refused))
        return { rules: input.asked.rules, diagnostics: [] }
      return {
        rules: kept.rules,
        diagnostics: [
          {
            severity: "warning" as const,
            code: "space_rules.owner_only_settings",
            message: ownerOnlyChangesRefusal({
              owner: (yield* spaceOwnerLabel(input.spaceId)).name,
              refused: kept.refused,
            }),
            path: kept.refused.agent ? "policies.executionDefaults" : "plugins",
          },
        ],
      }
    })

  const rebased = (
    asked: SpaceRulesCommit,
    before: SpaceRulesView | null,
  ): Effect.Effect<SpaceRules, SpaceRulesError> =>
    asked.madeFrom === undefined ||
    before === null ||
    before.revision.versionId === asked.madeFrom.versionId
      ? Effect.succeed(asked.rules)
      : store.at({ spaceId: before.spaceId, pin: asked.madeFrom }).pipe(
          Effect.option,
          Effect.flatMap((base) =>
            Option.isNone(base)
              ? Effect.fail(
                  spaceRulesFailure(
                    "base_changed",
                    "The Space's rules changed after this change read them, and the rules it read can no longer be found here to combine the two. Read the rules again and make this change again.",
                  ),
                )
              : mergeSpaceRules({
                  base: base.value.file,
                  ours: asked.rules,
                  theirs: before.file,
                }).pipe(
                  Effect.mapError((cause) =>
                    spaceRulesFailure(
                      "base_changed",
                      cause._tag === "JsonMergeClash"
                        ? `The Space's rules changed after this change read them, and both changed ${cause.at}. Read the rules again and make this change again.`
                        : "The Space's rules changed after this change read them, and the two changes could not be combined. Read the rules again and make this change again.",
                      cause,
                    ),
                  ),
                ),
          ),
        )

  const commit = (asked: SpaceRulesCommit) =>
    commitOnce(asked).pipe(
      Effect.retry({
        times: 2,
        while: (cause) =>
          cause.code === "base_changed" && asked.madeFrom !== undefined,
      }),
    )

  const commitOnce = (asked: SpaceRulesCommit) =>
    Effect.gen(function* () {
      const { actor, owner, space } = yield* spaceOf(
        asked.personId,
        asked.spaceId,
      )
      const before = yield* store.current(space.id).pipe(
        Effect.map((view): SpaceRulesView | null => view),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed(null),
        ),
      )
      const ownerOnly = yield* ownerOnlyChanges({
        asked: { ...asked, rules: yield* rebased(asked, before) },
        spaceId: space.id,
        before,
      })
      const change = { ...asked, rules: ownerOnly.rules }
      if (
        ownerOnly.diagnostics.length > 0 &&
        before !== null &&
        spaceRulesText(change.rules) === spaceRulesText(before.file) &&
        change.instructions === undefined &&
        (change.files ?? []).length === 0
      )
        return {
          applied: false,
          diagnostics: ownerOnly.diagnostics.map((diagnostic) => ({
            ...diagnostic,
            severity: "error" as const,
          })),
          view: before,
          requestId: null,
        } satisfies SpaceRulesCommitResult
      const tenant = ownerPerson(owner)
      const checked = yield* diagnose({
        change:
          tenant === null
            ? { ...change, skipAmbientDiagnostics: true }
            : { ...change, personId: tenant },
        slug: space.slug,
        owner,
        spaceId: space.id,
        compiled: [],
      })
      const accountRefusals = [
        ...(isAccountSpace(space)
          ? yield* accountFileDiagnostics(change.files ?? [])
          : []),
        ...(yield* pinSecretDiagnostics(change.rules.plugins)),
        ...(yield* pinInstallDiagnostics({
          before: before?.file.plugins ?? [],
          after: change.rules.plugins,
          personId: tenant,
        })),
        ...(change.rules.mcpServers ?? []).flatMap((line) => {
          const refusal =
            line.server === undefined
              ? undefined
              : mcpServerDefinitionRefusal(line.server)
          return refusal === undefined
            ? []
            : [
                {
                  severity: "error" as const,
                  code: "mcp_servers.secret_in_file",
                  message: `MCP server ${line.serverId}: ${refusal}`,
                  path: "mcpServers",
                },
              ]
        }),
      ]
      const diagnostics = [
        ...ownerOnly.diagnostics,
        ...checked.diagnostics,
        ...accountRefusals,
      ]
      if (checked.blocked || accountRefusals.length > 0)
        return {
          applied: false,
          diagnostics,
          view: before,
          requestId: null,
        } satisfies SpaceRulesCommitResult
      const text = spaceRulesText(change.rules)
      if (change.author.kind === "attempt") {
        const requestId = yield* requestSpaceRulesChange({
          attemptId: change.author.attemptId,
          spaceId: space.id,
          spaceSlug: space.slug,
          text,
          base: { digest: before?.revision.digest ?? null },
          files: [
            ...(change.files ?? []),
            ...(change.instructions === undefined
              ? []
              : [
                  {
                    path: SPACE_INSTRUCTIONS_PATH,
                    content: change.instructions,
                    ...(change.instructionsBefore === undefined
                      ? {}
                      : { before: change.instructionsBefore }),
                  },
                ]),
          ],
        })
        return {
          applied: false,
          diagnostics: [
            ...diagnostics,
            {
              severity: "warning" as const,
              code: "space_rules.awaiting_owner",
              message:
                "A card asks the Space owner to allow this proposed rules change, and it is applied only once they do.",
              path: "rules",
            },
          ],
          view: before,
          requestId,
        } satisfies SpaceRulesCommitResult
      }
      const author: SpaceRulesAuthor =
        change.author.kind === "person"
          ? { kind: "person", contextIdentityId: actor.contextIdentityId }
          : change.author.kind === "reviewer"
            ? {
                kind: "reviewer",
                taskId: change.author.taskId,
                contextIdentityId: change.personId,
              }
            : { kind: "system" }
      const rulesChange = {
        spaceId: space.id,
        author,
        text,
        instructions: change.instructions,
        files: [...(change.files ?? [])],
        base: change.base,
        operationId: change.operationId,
        reviewedBindings: change.reviewedBindings,
        offeredPlaces: change.offeredPlaces,
        staged: change.staged,
        expectedVersionId:
          change.expectedVersionId ??
          (change.madeFrom === undefined
            ? undefined
            : before?.revision.versionId),
      }
      const commitWithDerivedWrites = writer.writing(
        Effect.gen(function* () {
          const prepared = yield* writer.prepare(rulesChange)
          return yield* withSqliteTransaction(
            Effect.gen(function* () {
              const view =
                prepared instanceof SpaceRulesPrepared
                  ? yield* writer.commitPrepared(prepared)
                  : prepared
              const at = new Date().toISOString()
              yield* deriveRulesWrites({
                owner,
                space,
                before: before?.file ?? null,
                rules: change.rules,
                versionId: view.revision.versionId,
                at,
                ...(change.ownerApp === undefined
                  ? {}
                  : { ownerApp: change.ownerApp }),
              })
              return view
            }),
            yield* SqliteGatewayDatabase,
          )
        }),
      )
      const view = yield* commitWithDerivedWrites.pipe(
        Effect.retry({
          times: 1,
          while: (cause) =>
            cause instanceof SpaceRulesError &&
            cause.code === "base_changed" &&
            change.base === undefined &&
            change.madeFrom === undefined &&
            change.expectedVersionId === undefined,
        }),
      )
      const reach = spaceRulesChangeReach(before?.file ?? null, change.rules)
      if (reach.runtime)
        yield* afterSqliteTransactionCommit(
          announceSpacePlacesChanged(space.id),
          yield* SqliteGatewayDatabase,
          JSON.stringify(["space-places-announcement", space.id]),
        )
      if (
        tenant !== null &&
        change.refreshRuntime !== false &&
        (change.refreshRuntime === true || reach.runtime)
      )
        yield* refreshRuntimeAfterSpaceRulesChange({
          personId: tenant,
          spaceId: space.id,
          reason: change.refreshReason ?? `space_rules:${space.id}:committed`,
          pluginIds:
            change.refreshRuntime === true
              ? "all"
              : pluginsToReload(before?.file ?? null, change.rules),
          callables: change.refreshRuntime === true || reach.callables,
        })
      const refused = yield* convergeDeclarations(
        space.id,
        change.declarationsInBackground === true,
      )
      return {
        applied: true,
        diagnostics: [...diagnostics, ...refused],
        view,
        requestId: null,
      } satisfies SpaceRulesCommitResult
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceRulesCommitError
          ? cause
          : cause instanceof SpaceRulesError
            ? new SpaceRulesCommitError({
                code: cause.code,
                message: cause.message,
                cause,
              })
            : new SpaceRulesCommitError({
                code: "storage_failed",
                message: "The Space rules change could not be committed.",
                cause,
              }),
      ),
    )

  const sameExecutionDefaults = Schema.toEquivalence(
    Schema.UndefinedOr(SpaceExecutionDefaultsSchema),
  )
  const applyMutationsOnce = (input: {
    readonly personId: string
    readonly spaceId: string
    readonly mutations: SpaceModuleMutationsInput
    readonly refreshRuntime?: boolean
    readonly declarationsInBackground?: boolean
    readonly executionDefaultsBase?: {
      readonly defaults: SpaceExecutionDefaults | undefined
      readonly target: SpaceExecutionDefaults | undefined
    }
  }) =>
    Effect.gen(function* () {
      const { owner, space } = yield* spaceOf(input.personId, input.spaceId)
      const current = yield* store.current(space.id)
      if (
        input.executionDefaultsBase !== undefined &&
        !sameExecutionDefaults(
          input.executionDefaultsBase.defaults,
          current.file.policies.executionDefaults,
        ) &&
        !sameExecutionDefaults(
          input.executionDefaultsBase.target,
          current.file.policies.executionDefaults,
        )
      )
        return yield* new SpaceRulesCommitError({
          code: "rules_invalid",
          message:
            "The execution defaults changed while this change was prepared; read the current settings before applying it.",
        })
      const prewarmSets = input.mutations.mutations.flatMap((mutation) =>
        mutation.type === "folders.prewarm.set" && mutation.prewarm !== null
          ? [mutation.folderId]
          : [],
      )
      if (prewarmSets.length > 0) {
        const folders = yield* Effect.serviceOption(SpaceFolderRepository)
        const unattached = Option.isNone(folders)
          ? null
          : yield* unattachedPrewarmFolders({
              reads: folders.value,
              actor: personRef(input.personId),
              spaceId: Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
                space.id,
              ),
              folderIds: prewarmSets,
            }).pipe(Effect.orElseSucceed(() => null))
        if (unattached === null || unattached.length > 0)
          return {
            spaceSlug: space.slug,
            moduleHash: current.revision.digest,
            applied: false,
            changed: false,
            diagnostics: [
              {
                severity: "error" as const,
                code: "space_module.folder_not_attached",
                message:
                  unattached === null
                    ? "The Space's Folders could not be read, so the prewarm setting was not changed. Nothing changed."
                    : `${unattached.join(", ")} is not a folder attached to this Space, so it has no prewarm setting here. Nothing changed.`,
              },
            ],
          } satisfies SpaceModuleMutationResult
      }
      const placeAuthority = yield* Effect.serviceOption(TaskPlaceAuthority)
      const binding = Option.isSome(placeAuthority)
        ? {
            actor: owner.kind === "context_identity" ? owner : null,
            declarations: yield* placeAuthority.value.declarations,
            product: placeAuthority.value.product,
            computers: yield* placeAuthority.value.computers,
            localComputerId: yield* placeAuthority.value.localComputerId,
            at: new Date(yield* Clock.currentTimeMillis).toISOString(),
          }
        : undefined
      const submittedByAttempt =
        (input.mutations.submittedByAttemptId?.trim() ?? "").length > 0
      const personOnly = submittedByAttempt
        ? personOnlyMutationsChange(input.mutations.mutations, current.file)
        : undefined
      if (personOnly !== undefined)
        return {
          spaceSlug: space.slug,
          moduleHash: current.revision.digest,
          applied: false,
          changed: false,
          diagnostics: [
            {
              severity: "error" as const,
              code: PERSON_ONLY_SETTING,
              message: personOnlySettingMessage(personOnly),
            },
          ],
        } satisfies SpaceModuleMutationResult
      const ownPlace = (mutation: SpaceModuleMutation) => {
        if (
          binding === undefined ||
          (mutation.type !== "runtime.places.attach" &&
            mutation.type !== "runtime.places.detach")
        )
          return null
        const bound = bindPlaceMutation({
          mutation,
          attached: current.file.places?.attached ?? [],
          authority: binding,
        })
        if (bound.kind === "refused") return null
        const declaration =
          binding.declarations.get(
            placeKey(mutation.placeId, bound.computer.computerId),
          ) ?? null
        return declaration !== null && runsAsItsOwner(declaration)
          ? { mutation, computer: bound.computer, declaration }
          : null
      }
      const own = input.mutations.mutations.flatMap((mutation) => {
        const found = ownPlace(mutation)
        return found === null ? [] : [found]
      })
      const ownedByAnother = own.some(
        ({ mutation, declaration }) =>
          mutation.type === "runtime.places.attach" &&
          (declaration.owner === null ||
            !ownerPrincipalRefsEqual(declaration.owner, owner)),
      )
      if (own.length > 0) {
        if (ownedByAnother)
          return {
            spaceSlug: space.slug,
            moduleHash: current.revision.digest,
            applied: false,
            changed: false,
            diagnostics: [
              {
                severity: "error" as const,
                code: "space_module.place_own_requires_person",
                message:
                  "This place is another person's own; only that person attaches it.",
              },
            ],
          } satisfies SpaceModuleMutationResult
        if (submittedByAttempt || owner.kind !== "context_identity")
          return {
            spaceSlug: space.slug,
            moduleHash: current.revision.digest,
            applied: false,
            changed: false,
            diagnostics: [
              {
                severity: "error" as const,
                code: "space_module.place_own_is_personal",
                message:
                  "A person's own place is attached only by that person, with their own entry.",
              },
            ],
          } satisfies SpaceModuleMutationResult
        const attachRefused = own.flatMap(({ mutation, declaration }) => {
          if (mutation.type !== "runtime.places.attach") return []
          const cannot = placeCannot(declaration, ["harness"])
          if (cannot !== undefined)
            return [
              {
                code: "space_module.place_cannot_run",
                message: cannot.sentence,
              },
            ]
          const refusal =
            mutation.folders !== undefined
              ? placeFolderModeRefusal({
                  placeId: mutation.placeId,
                  folders: declaration.folders,
                  mode: mutation.folders,
                })
              : undefined
          return refusal === undefined
            ? []
            : [
                {
                  code: "space_module.place_folders_not_offered",
                  message: refusal,
                },
              ]
        })
        if (attachRefused.length > 0)
          return {
            spaceSlug: space.slug,
            moduleHash: current.revision.digest,
            applied: false,
            changed: false,
            diagnostics: attachRefused.map(({ code, message }) => ({
              severity: "error" as const,
              code,
              message,
            })),
          } satisfies SpaceModuleMutationResult
      }
      const managedDenial = yield* writer.managedPlaceDenial(space.id)
      const ownDenied = own.flatMap(({ mutation }) =>
        mutation.type === "runtime.places.attach"
          ? (managedDenial?.(mutation.placeId) ?? [])
          : [],
      )[0]
      if (ownDenied !== undefined)
        return {
          spaceSlug: space.slug,
          moduleHash: current.revision.digest,
          applied: false,
          changed: false,
          diagnostics: [
            {
              severity: "error" as const,
              code: "space_module.place_not_allowed_by_policy",
              message: ownDenied,
            },
          ],
        } satisfies SpaceModuleMutationResult
      const ownMutations = new Set<SpaceModuleMutation>(
        own.map(({ mutation }) => mutation),
      )
      const transformed = applySpaceRulesMutations({
        rules: current.file,
        mutations: input.mutations.mutations.filter(
          (mutation) => !ownMutations.has(mutation),
        ),
        ...(binding === undefined ? {} : { places: binding }),
      })
      const diagnostics: ReadonlyArray<SpaceCompileDiagnostic> =
        transformed.diagnostics.map((diagnostic) => ({
          severity: diagnostic.severity,
          code: diagnostic.code,
          message: diagnostic.message,
        }))
      if (
        !hasErrorDiagnostic(diagnostics) &&
        owner.kind === "context_identity"
      ) {
        const database = yield* SqliteGatewayDatabase
        for (const { mutation, computer } of own)
          yield* setSpaceOwnPlace({
            database,
            spaceId: space.id,
            person: { personId: input.personId, ownedBy: owner },
            placeId: mutation.placeId,
            computer,
            attached: mutation.type === "runtime.places.attach",
          })
      }
      if (hasErrorDiagnostic(diagnostics) || !transformed.changed)
        return {
          spaceSlug: space.slug,
          moduleHash: current.revision.digest,
          applied: !hasErrorDiagnostic(diagnostics),
          changed: own.length > 0 && !hasErrorDiagnostic(diagnostics),
          diagnostics,
        } satisfies SpaceModuleMutationResult
      const submittedBy = input.mutations.submittedByAttemptId?.trim()
      const committed = yield* commit({
        personId: input.personId,
        spaceId: space.id,
        rules: transformed.rules,
        author:
          submittedBy === undefined || submittedBy.length === 0
            ? { kind: "person" }
            : { kind: "attempt", attemptId: submittedBy },
        base: { digest: current.revision.digest },
        refreshRuntime: input.refreshRuntime,
        ...(input.declarationsInBackground === undefined
          ? {}
          : { declarationsInBackground: input.declarationsInBackground }),
      })
      return {
        spaceSlug: space.slug,
        moduleHash: committed.view?.revision.digest ?? null,
        applied: committed.applied,
        changed: true,
        diagnostics: [...diagnostics, ...committed.diagnostics],
      } satisfies SpaceModuleMutationResult
    })

  const applyMutations = (
    input: Omit<
      Parameters<typeof applyMutationsOnce>[0],
      "executionDefaultsBase"
    >,
  ) =>
    Effect.gen(function* () {
      if (
        input.mutations.mutations.length === 0 ||
        !input.mutations.mutations.every(
          (mutation) =>
            mutation.type === "execution.defaults.set" ||
            mutation.type === "execution.defaults.clear",
        )
      )
        return input
      const { space } = yield* spaceOf(input.personId, input.spaceId)
      const initial = yield* store.current(space.id)
      return {
        ...input,
        executionDefaultsBase: {
          defaults: initial.file.policies.executionDefaults,
          target: input.mutations.mutations.reduce<
            SpaceExecutionDefaults | undefined
          >(
            (_, mutation) =>
              mutation.type === "execution.defaults.set"
                ? mutation.defaults
                : undefined,
            undefined,
          ),
        },
      }
    }).pipe(
      Effect.flatMap((based) =>
        applyMutationsOnce(based).pipe(
          Effect.retry({
            times: 3,
            schedule: Schedule.exponential("100 millis"),
            while: (cause) =>
              cause instanceof SpaceRulesCommitError &&
              cause.code === "base_changed",
          }),
        ),
      ),
    )

  return {
    commit,
    offeredPlaces: writer.offeredPlaces,
    applyMutations,
  }
})

function deriveRulesWrites(input: {
  readonly owner: OwnerPrincipalRef
  readonly space: RuntimeUserSpaceRecord
  readonly before: SpaceRules | null
  readonly rules: SpaceRules
  readonly versionId: string
  readonly at: string
  readonly identityChanged?: boolean
  readonly ownerApp?: {
    readonly connectionId: string | null
    readonly appId: string | null
  }
}) {
  return Effect.gen(function* () {
    yield* reconcileSpaceFolders({
      owner: input.owner,
      spaceId: input.space.id,
      before: input.before,
      rules: input.rules,
    })
    yield* (yield* OuterSpacesRepository).upsertUserSpace(input.owner, {
      ...input.space,
      displayName: input.rules.name,
      description: input.rules.description ?? null,
      ...(input.ownerApp === undefined
        ? {}
        : {
            ownerAppConnectionId: input.ownerApp.connectionId,
            ownerAppId: input.ownerApp.appId,
          }),
      updatedAt: input.at,
    })
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .update(outerUserSpaces)
      .set({ derivedRulesVersionId: input.versionId })
      .where(eq(outerUserSpaces.id, input.space.id))
      .run()
    if (
      input.identityChanged === true ||
      spaceIdentityChanged(input.before, input.rules)
    )
      yield* announceSpaceIdentityChange({
        owner: input.owner,
        space: input.space,
      })
  })
}

const spaceIdentityText = (rules: SpaceRules) =>
  JSON.stringify([
    rules.name,
    rules.description ?? null,
    rules.avatar ?? null,
    rules.color ?? null,
  ])

function spaceIdentityChanged(before: SpaceRules | null, rules: SpaceRules) {
  return (
    before === null || spaceIdentityText(before) !== spaceIdentityText(rules)
  )
}

function announceSpaceIdentityChange(input: {
  readonly owner: OwnerPrincipalRef
  readonly space: RuntimeUserSpaceRecord
}) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* reviseProjectionData({ spaceId: input.space.id })
    const announce = Effect.gen(function* () {
      const reader = yield* Effect.serviceOption(JournalReader)
      const readers = Option.isNone(reader)
        ? []
        : yield* reader.value
            .spaceReaders(input.space.id)
            .pipe(Effect.orElseSucceed(() => []))
      const owner = ownerPerson(input.owner)
      const people = new Set([
        ...(owner === null ? [] : [owner]),
        ...readers.map((person) => person.contextIdentityId),
      ])
      yield* Effect.forEach(
        people,
        (personId) =>
          publishRuntimeConfigurationUpdated({
            personId,
            source: "space-rules",
            scope: "user",
            areas: ["spaces"],
            reason: `space:${input.space.slug}:identity`,
          }),
        { discard: true },
      )
    })
    const context = yield* Effect.context()
    yield* afterSqliteTransactionCommit(
      announce.pipe(
        Effect.provide(withoutSqliteTransaction(context, database)),
      ),
      database,
      JSON.stringify(["space-identity-changed", input.space.id]),
    )
  })
}

function rulesDeclaringRoots(rules: SpaceRules) {
  return canonicalJson({
    declarations: rules.declarations,
    off: rules.off,
    plugins: rules.plugins,
    defaultRoot: rules.defaultRoot ?? null,
    folders: rules.folders ?? null,
    folderPrewarm: rules.folderPrewarm ?? null,
    folderPrewarmPlaces: rules.folderPrewarmPlaces ?? null,
  })
}

function deriveSpaceRulesHere(spaceId: string) {
  return Effect.gen(function* () {
    const store = yield* SpaceRulesStore
    const database = yield* SqliteGatewayDatabase
    const view = yield* store.current(spaceId).pipe(
      Effect.map(Option.some),
      Effect.catchIf(
        (cause) => cause.code === "rules_missing",
        () => Effect.succeed(Option.none<SpaceRulesView>()),
      ),
    )
    if (Option.isNone(view)) return false
    const versionId = view.value.revision.versionId
    const persisted = yield* database.db
      .select({ derivedRulesVersionId: outerUserSpaces.derivedRulesVersionId })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
    if (persisted?.derivedRulesVersionId === versionId) return false
    const space = yield* (yield* OuterSpacesRepository).getUserSpaceById(
      view.value.owner,
      spaceId,
    )
    if (space === null) return false
    const readRulesAt = (pinVersionId: string) =>
      store
        .at({
          spaceId,
          pin: {
            versionId: pinVersionId,
            mainVersionId: null,
          },
        })
        .pipe(
          Effect.map((prior): SpaceRules | null => prior.file),
          Effect.catch(() => Effect.succeed<SpaceRules | null>(null)),
        )
    const priorDerivedVersionId = persisted?.derivedRulesVersionId ?? null
    const beforeFromDerived =
      priorDerivedVersionId === null
        ? null
        : yield* readRulesAt(priorDerivedVersionId)
    const before =
      beforeFromDerived !== null
        ? beforeFromDerived
        : yield* Effect.gen(function* () {
            const version = yield* (yield* SpaceFolderRepository).getVersion(
              view.value.owner,
              Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
                view.value.revision.versionId,
              ),
            )
            return version.parentVersionRef === null
              ? null
              : yield* readRulesAt(version.parentVersionRef.versionId)
          })
    const identityDrifted =
      priorDerivedVersionId === null &&
      (space.displayName !== view.value.file.name ||
        space.description !== (view.value.file.description ?? null))
    const identityChanged =
      identityDrifted || spaceIdentityChanged(before, view.value.file)
    const tenant = ownerPerson(view.value.owner)
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* withSqliteTransaction(
      deriveRulesWrites({
        owner: view.value.owner,
        space,
        before,
        rules: view.value.file,
        versionId,
        at,
        identityChanged,
      }),
      database,
    )
    const reach = spaceRulesChangeReach(before, view.value.file)
    if (reach.runtime)
      yield* announceArrivedSpacePlacesChanged({ spaceId, database })
    if (identityChanged)
      yield* announceArrivedSpaceIdentityChanged({ spaceId, database })
    if (
      reach.runtime &&
      tenant !== null &&
      (yield* (yield* OuterUsersRepository).loginOfPerson(tenant)) !== null
    )
      yield* refreshRuntimeAfterSpaceRulesChange({
        personId: tenant,
        spaceId,
        reason: `space_rules:${spaceId}:replicated`,
        pluginIds:
          canonicalJson(before?.plugins ?? []) ===
          canonicalJson(view.value.file.plugins ?? [])
            ? []
            : "all",
        callables: reach.callables,
      })
    return (
      before === null ||
      rulesDeclaringRoots(before) !== rulesDeclaringRoots(view.value.file)
    )
  })
}

export const spaceRulesDerivationLayer = Layer.effect(
  SpaceRulesDerivation,
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof deriveSpaceRulesHere>>
      >()
    return SpaceRulesDerivation.of({
      derive: (spaceId) =>
        deriveSpaceRulesHere(spaceId).pipe(
          Effect.provide(context),
          Effect.catch((cause) =>
            Effect.logError(
              "A replicated Space rules version could not be derived on this computer",
              { spaceId, cause },
            ).pipe(Effect.as(false)),
          ),
        ),
    })
  }),
)

type NewSpaceFolder = {
  readonly folder: PreparedSpaceFolderRegistration
  readonly rules: StagedSpaceRulesFiles | undefined
}

export function withNewSpaceFolder<A, E, R>(
  input: {
    readonly actor: OwnerPrincipalRef
    readonly space: { readonly id: string; readonly slug: string }
    readonly rules: SpaceRules | null
  },
  make: (made: NewSpaceFolder) => Effect.Effect<A, E, R>,
) {
  return Effect.gen(function* () {
    const text = input.rules === null ? null : spaceRulesText(input.rules)
    const runtime = yield* SpaceFolderRuntimeService
    return yield* runtime.writingContent(
      Effect.gen(function* () {
        const folderPath = yield* prepareSpaceFolder({
          actor: input.actor,
          spaceId: input.space.id,
        })
        return yield* Effect.gen(function* () {
          const baseline =
            folderPath.kind === "prepared"
              ? folderPath.registration.baselineVersion
              : null
          const files = text === null ? [] : spaceRulesFiles({ text })
          const rules =
            baseline === null || files.length === 0
              ? undefined
              : {
                  folderVersionId: baseline.ref.versionId,
                  files,
                  root: yield* runtime.stageSpaceFolderFiles({
                    folderId: baseline.ref.folderId,
                    base: baseline.ref.providerRef,
                    files,
                  }),
                }
          return yield* make({ folder: folderPath, rules })
        }).pipe(Effect.onError(() => discardSpaceFolder(folderPath)))
      }),
    )
  })
}

export function installSpaceRules(input: {
  readonly spaceId: string
  readonly personId: string
  readonly rules: SpaceRules
  readonly instructions?: string | null
  readonly byPerson?: boolean
  readonly offeredPlaces?: ReadonlyArray<OfferedPlaceDeclaration>
  readonly staged?: StagedSpaceRulesFiles
}) {
  return Effect.gen(function* () {
    const committed = yield* (yield* SpaceRulesService).commit({
      personId: input.personId,
      spaceId: input.spaceId,
      rules: input.rules,
      instructions: input.instructions,
      author:
        input.byPerson === true
          ? { kind: "person" }
          : { kind: "system", reason: "space.created" },
      base: { digest: null },
      skipAmbientDiagnostics: true,
      refreshRuntime: false,
      offeredPlaces: input.offeredPlaces,
      staged: input.staged,
    })
    if (!committed.applied || committed.view === null)
      return yield* new SpaceRulesCommitError({
        code: "rules_invalid",
        message:
          committed.diagnostics
            .map((diagnostic) => diagnostic.message)
            .join(" ") || "The Space's first rules were not applied.",
      })
    return committed.view
  })
}

export type SpaceRulesServiceApi = Effect.Success<typeof makeSpaceRulesService>

export type SpaceRulesCommitServices =
  | SpaceRulesService
  | Effect.Services<ReturnType<SpaceRulesServiceApi["commit"]>>

export class SpaceRulesService extends Context.Service<
  SpaceRulesService,
  SpaceRulesServiceApi
>()("@outer/distro/SpaceRulesService") {}

export const spaceRulesServiceLayer = Layer.effect(
  SpaceRulesService,
  makeSpaceRulesService,
)
