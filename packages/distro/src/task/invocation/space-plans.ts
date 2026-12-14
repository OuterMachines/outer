import { EMPTY_SPACE_CALLABLE_ADMISSION_POLICY } from "@outer/gate/contracts/callable-admission"
import type { TaskDeclaration } from "@outer/gate/contracts/space-declaration"
import type { PromptContribution } from "@outer/gate/contracts"
import { ModelToolDefinitionSchema } from "@outer/gate/contracts/model"
import {
  ATTEMPT_PLACE_ID,
  PROGRAM_ATTEMPT_PLACE,
  placeSection,
} from "#outer/instruction/place-section"
import { BASE_TEXT, PROGRAM_BASE_TEXT } from "#outer/instruction/base-text"
import {
  type CompiledInstructions,
  compileInstructionContributions,
} from "#outer/instruction/compiler"
import {
  type PlacePromptCandidate,
  pluginPlacePromptSections,
  pluginPromptSections,
} from "#outer/instruction/plugin-sections"
import {
  type SpaceAgentHarness,
  type SpaceAgentSettings,
  spaceAgentHarnesses,
} from "#outer/spaces/space-agent-harnesses"
import { processorCompatibilityForSpace } from "#outer/spaces/services/space-projection/models"
import { pluginRuleSections } from "#outer/instruction/plugin-rules"
import { pluginDataRevision } from "#outer/plugins/plugin-data"
import { mcpInventoryRevision } from "#outer/apps/mcp-runtime"
import { mcpToolsRevision } from "#outer/runtime/services/mcp-run-preflight"
import { accountSections } from "#outer/plugins/repository-accounts"
import { systemPromptText } from "#outer/instruction/renderer"
import {
  grantedToolRefs,
  mcpServerSections,
} from "#outer/instruction/tool-sections"
import { personRef } from "@outer/gate/contracts/context-identity"
import type {
  ExecutionSelectionFallback,
  ExecutionSelectionTuple,
  ProcessorExecutionCommit,
  SpaceExecutionCatalog,
  SpaceExecutionDefaults,
} from "@outer/gate/contracts/execution-selection"
import type { EffectiveSkillManifest } from "@outer/gate/contracts/prepared-skill"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SpaceFolderSpaceIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  SPACE_INSTRUCTIONS_PATH,
  SPACE_RULES_DIRECTORY,
  SPACE_PLUGIN_FILES_DIRECTORY,
  SpaceRulesPoliciesSchema,
  type SpaceRulesPolicies,
} from "@outer/gate/contracts/space-rules"
import { effectiveWebAccess } from "@outer/gate/contracts/space-place-permission"
import {
  holdExecutionCatalog,
  spaceDefaultExecution,
  type HeldExecutionCatalog,
} from "@outer/services/effort/execution-selection"
import type { ExecutorClass } from "@outer/settlement"
import {
  canonicalJson,
  compareCanonicalText,
} from "@outer/utils/canonical-json"
import { Effect, Option, Predicate, Schema } from "effect"
import type { ContentObjects } from "#outer/content-objects/content-objects"
import type { ProviderCredentialCatalogApi } from "#outer/credentials/provider-credential-catalog"
import { remoteRoomBridgedAccountSettings } from "#outer/spaces/shared-rooms/room-member-bridge"
import { SqliteTransactionContext } from "#outer/database/sqlite-transaction"
import {
  harnessModelConnectionMissing,
  harnessSignIn,
} from "#outer/model-egress/harness-egress-routes"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"
import type { SpaceFolderRuntimeServiceApi } from "#outer/folders/service"
import { spaceOffersTranscription } from "#outer/apps/services/dictation-selection"
import { spaceOffersImages } from "#outer/apps/services/image-selection"
import {
  captureSpaceCallableInventory,
  offForWebAccess,
  type PlannedWebAccess,
} from "#outer/spaces/callable-inventory"
import {
  captureSpaceExecutionCatalog,
  type ExecutionSelectionChoice,
  executionDefaultsWithPersonal,
  processorsUnpinnedInSpace,
  restrictSpaceExecutionCatalog,
} from "#outer/spaces/execution-selection-policy"
import type { SpaceRulesApi, SpaceRulesView } from "#outer/spaces/space-rules"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import {
  spaceRulesIdentityOf,
  spaceRulesPinOfIdentity,
} from "#outer/spaces/space-rules-read"
import { SchedulerLifecycleError } from "#outer/task/errors"
import {
  EMPTY_TASK_PROMPT_TOOL_CATALOG,
  type TaskPromptToolCatalogResult,
  type TaskPromptToolCatalogServiceApi,
  type TaskPromptToolDescriptor,
} from "#outer/task/ingress/prompt-tool-catalog"
import {
  type DistributionProcessor,
  resolvePreparedProcessorExecutorClass,
} from "#outer/task/invocation/runtime/processor-discovery"
import type {
  BoundSpaceRuntimeContextMapApi,
  SpaceRuntimeContext,
} from "#outer/task/invocation/runtime/space-runtime-context-map-contract"
import { spaceRuntimeContextRevision } from "#outer/task/invocation/runtime/space-runtime-context-revision"
import { resolveTaskRuntimeContext } from "#outer/task/invocation/runtime/task-runtime-context"
import {
  modelDiscoveryUnavailable,
  modelRouteRefusal,
  noHarnessAndModelConnected,
  TaskStartRefused,
} from "#outer/task/invocation/start-refusal"
import { unavailableRouteFor } from "#outer/spaces/services/space-projection/models"
import type { AccountSettingsReaderApi } from "#outer/users/account-files"
import type { TaskPlaceEntry } from "@outer/gate/contracts/place"
import {
  type OfferedPlaces,
  placeNameOf,
  taskPlaceEntries,
} from "@outer/gate/contracts/space-places"
import type { TaskPlaceAuthorityApi } from "#outer/execution-host/task-place"
import type { SpaceOwnPlaceRevisions } from "#outer/execution-host/space-own-places"
import { makeWeighedCache, type WeighedCache } from "#outer/util/weighed-cache"
import * as Crypto from "@outer/utils/crypto"

const SPACE_PROMPT_MEDIA_TYPE = "text/plain; charset=utf-8"
const SPACE_RULES_ARE_YOURS_TO_APPLY =
  "Apply Space rules yourself, including named models and Places for child Tasks."

type SpaceInstructions = {
  readonly sections: ReadonlyArray<PromptContribution>
}

type SpacePlacement = {
  readonly sections: ReadonlyArray<PromptContribution>
  readonly placed: ReadonlyArray<TaskPlaceEntry>
  readonly offered: OfferedPlaces
}

const emptyPlacement = (): SpacePlacement => ({
  sections: [],
  placed: [],
  offered: new Map(),
})

type SpaceCallableInventory = Effect.Success<
  ReturnType<typeof captureSpaceCallableInventory>
>

export type SpaceSelectionBase = {
  readonly runtimeContext: SpaceRuntimeContext
  readonly rulesVersionId: string | null
  readonly rules: SpaceRules | null
  readonly policies: SpaceRulesPolicies
  readonly defaults: SpaceExecutionDefaults | undefined
  readonly catalog: SpaceExecutionCatalog | null
  readonly llmCatalog: HeldExecutionCatalog | null
  readonly account: string | null
  readonly unpinned: ReadonlySet<string>
}

type SpaceCatalogs = {
  readonly catalog: SpaceExecutionCatalog
  readonly llmCatalog: HeldExecutionCatalog
}

type KeptExecution = {
  readonly execution: Omit<ProcessorExecutionCommit, "decision">
  readonly processor: DistributionProcessor
}

type SpaceKeptPlan = {
  readonly executions: WeighedCache<string, KeptExecution>
  readonly skills: WeighedCache<string, EffectiveSkillManifest>
}

const KEPT_PLAN_ENTRIES = 64

function keptPlanCache<V>() {
  return makeWeighedCache<string, V>({
    entries: KEPT_PLAN_ENTRIES,
    bytes: Number.POSITIVE_INFINITY,
    weigh: () => 0,
  })
}

type PromptSurface = "native" | "program"

type PlannedPrompt = {
  readonly system: CompiledInstructions
  readonly promptRef: string
}

type SpacePlanParts = {
  readonly webAccess: PlannedWebAccess
  readonly catalog: SpaceExecutionCatalog | null
  readonly heldCatalog: HeldExecutionCatalog | null
  readonly tools: TaskPromptToolCatalogResult
  readonly inventory: SpaceCallableInventory
  readonly placeSections: ReadonlyArray<PlacePromptCandidate>
  readonly prompt: (
    surface: PromptSurface,
  ) => Effect.Effect<PlannedPrompt, SchedulerLifecycleError>
  readonly kept: SpaceKeptPlan
}

export type SpacePlan = SpaceSelectionBase &
  SpacePlanParts & {
    readonly revision: string
    readonly agentHarnesses: ReadonlyArray<SpaceAgentHarness>
  }

type Held<A> = { readonly revision: string; readonly value: A }

type SpacePlanSubject = {
  readonly taskId?: string
  readonly spaceId: string
  readonly identity: { readonly personId: string; readonly spaceId: string }
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly rules?: Parameters<SpaceRulesApi["forTask"]>[0]["pin"]
  readonly standing?: boolean | undefined
  readonly webAccess?: PlannedWebAccess | undefined
}

class SpacePlanUnavailable extends SchedulerLifecycleError {}

function planFailure(message: string) {
  return (cause: unknown) =>
    new SchedulerLifecycleError({
      message,
      module: "task.scheduler.space-plan",
      cause,
    })
}

function eligibleIn(inventory: SpaceCallableInventory) {
  return new Set(
    inventory.processors
      .filter((processor) => processor.eligible)
      .map((processor) => processor.processorId),
  )
}

function placementSection(input: {
  readonly authority: Pick<
    TaskPlaceAuthorityApi,
    "space" | "declarations" | "pin" | "check" | "computers"
  >
  readonly spaceId: string
  readonly author: OwnerPrincipalRef
}) {
  return Effect.gen(function* () {
    const space = yield* input.authority.space(input.spaceId)
    const offered = yield* input.authority.declarations
    const placed = yield* input.authority
      .pin({ spaceId: input.spaceId, author: input.author, executor: "agent" })
      .pipe(
        Effect.map(taskPlaceEntries),
        Effect.catchTag("TaskPlaceRefusedError", () => Effect.succeed([])),
      )
    const unplaced = yield* Effect.forEach(
      (space.places?.attached ?? []).filter(
        (attachment) =>
          !placed.some(
            (entry) =>
              entry.placeId === attachment.placeId &&
              (entry.host === undefined ||
                entry.host.computerId === attachment.computer.computerId),
          ),
      ),
      (attachment) =>
        input.authority
          .check({
            spaceId: input.spaceId,
            author: input.author,
            choice: {
              placeId: attachment.placeId,
              host: attachment.computer,
              source: "chosen",
            },
            needs: ["harness"],
          })
          .pipe(
            Effect.map((checked) =>
              checked.refusal === null
                ? []
                : [
                    {
                      entry: {
                        placeId: attachment.placeId,
                        host: attachment.computer,
                      },
                      reason: checked.refusal.message,
                    },
                  ],
            ),
          ),
    )
    const computers = yield* input.authority.computers
    const places = (space.places?.attached ?? []).map((attachment) => ({
      placeId: attachment.placeId,
      computerId: attachment.computer.computerId,
    }))
    return {
      sections: placeSection({
        placed,
        unplaced: unplaced.flat(),
        offered,
        nameOf: (entry) =>
          entry.host === undefined
            ? entry.placeId
            : placeNameOf({
                place: {
                  placeId: entry.placeId,
                  computerId: entry.host.computerId,
                },
                places,
                computers,
              }),
      }),
      placed,
      offered,
    }
  })
}

export function makeSpacePlans(deps: {
  readonly contexts: BoundSpaceRuntimeContextMapApi
  readonly rules: SpaceRulesApi
  readonly accounts: AccountSettingsReaderApi
  readonly credentials: Option.Option<ProviderCredentialCatalogApi>
  readonly tools: Option.Option<TaskPromptToolCatalogServiceApi>
  readonly contentObjects: ContentObjects["Service"]
  readonly spaceFolders: Option.Option<SpaceFolderRepositoryApi>
  readonly resourceRuntime: Option.Option<SpaceFolderRuntimeServiceApi>
  readonly places: Option.Option<
    Pick<
      TaskPlaceAuthorityApi,
      "space" | "declarations" | "pin" | "check" | "computers"
    >
  >
  readonly attachmentRevisions: Option.Option<SpaceOwnPlaceRevisions["Service"]>
  readonly effectCrypto: Crypto.Crypto
}) {
  const catalogs = new Map<string, Held<SpaceCatalogs | null>>()
  const plans = new Map<string, Held<SpacePlanParts>>()

  const heldAt = <A, E, R>(
    store: Map<string, Held<A>>,
    slot: string,
    revision: string,
    build: Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const found = store.get(slot)
      if (found !== undefined && found.revision === revision) return found.value
      const value = yield* build
      store.set(slot, { revision, value })
      return value
    })

  const slotOf = (subject: SpacePlanSubject) =>
    canonicalJson([
      subject.identity.personId,
      subject.identity.spaceId,
      subject.spaceId,
    ])

  const contentRevisionOf = (runtimeContext: SpaceRuntimeContext) =>
    spaceRuntimeContextRevision(runtimeContext).pipe(
      Effect.provideService(Crypto.Crypto, deps.effectCrypto),
    )

  const contextOf = (subject: SpacePlanSubject) =>
    Effect.gen(function* () {
      const inTransaction = Option.isSome(yield* SqliteTransactionContext)
      return yield* resolveTaskRuntimeContext({
        task: {
          taskId: subject.taskId ?? subject.spaceId,
          identity: subject.identity,
          spaceRef: { spaceId: subject.spaceId },
          rules: subject.rules,
          standing: subject.standing,
        },
        ownerPrincipal: subject.ownerPrincipal,
        resolve: deps.contexts.resolve,
      }).pipe(
        Effect.mapError((cause) =>
          inTransaction
            ? new SpacePlanUnavailable({
                message:
                  "The Space's runtime context is not resolved yet and cannot be built inside a commit.",
                module: "task.scheduler.space-plan",
                cause,
              })
            : planFailure("The Space's runtime context could not be resolved.")(
                cause,
              ),
        ),
      )
    })

  const rulesOf = (subject: SpacePlanSubject) =>
    deps.rules
      .forTask({
        spaceId: subject.spaceId,
        pin: subject.rules,
        standing: subject.standing === true,
      })
      .pipe(
        Effect.map((found): SpaceRulesView | null => found),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed(null),
        ),
        Effect.mapError(planFailure("The Space's rules are unreadable.")),
      )

  const capturedCatalog = (input: {
    readonly subject: SpacePlanSubject
    readonly runtimeContext: SpaceRuntimeContext
    readonly rulesVersionId: string | null
    readonly policies: SpaceRulesPolicies
    readonly unpinned: ReadonlySet<string>
  }) =>
    Effect.gen(function* () {
      const rulesVersionId = input.rulesVersionId
      if (rulesVersionId === null) return null
      const native = yield* captureSpaceCallableInventory({
        runtimeContext: input.runtimeContext,
        publishedCallables: [],
        policy:
          input.policies.callableAdmission ??
          EMPTY_SPACE_CALLABLE_ADMISSION_POLICY,
      }).pipe(
        Effect.mapError(planFailure("The Space's harnesses are unreadable.")),
      )
      return yield* Effect.gen(function* () {
        const captured = yield* captureSpaceExecutionCatalog({
          spaceId: input.subject.spaceId,
          rulesVersionId,
          runtimeContext: input.runtimeContext,
        })
        const held: SpaceCatalogs = {
          catalog: yield* restrictSpaceExecutionCatalog({
            catalog: captured,
            eligibleProcessorIds: new Set(
              [...eligibleIn(native)].filter(
                (processorId) => !input.unpinned.has(processorId),
              ),
            ),
          }),
          llmCatalog: yield* holdExecutionCatalog(captured),
        }
        return held
      }).pipe(
        Effect.mapError(
          planFailure("The Space's harnesses and models are unreadable."),
        ),
      )
    })

  const baseOf = (subject: SpacePlanSubject) =>
    Effect.gen(function* () {
      const runtimeContext = yield* contextOf(subject)
      const view = yield* rulesOf(subject)
      const rulesVersionId =
        view === null ? null : spaceRulesIdentityOf(view.pin)
      const policies =
        view?.rules.policies ??
        (yield* Schema.decodeUnknownEffect(SpaceRulesPoliciesSchema, {
          onExcessProperty: "error",
        })(runtimeContext.space.space.manifest.policies ?? {}).pipe(
          Effect.mapError(planFailure("The Space's policies are unreadable.")),
        ))
      const unpinned =
        view === null
          ? new Set<string>()
          : processorsUnpinnedInSpace({
              spaceId: subject.spaceId,
              rules: view.rules,
              processors: runtimeContext.processors,
            })
      const held = yield* heldAt(
        catalogs,
        slotOf(subject),
        canonicalJson([
          yield* contentRevisionOf(runtimeContext),
          rulesVersionId,
        ]),
        capturedCatalog({
          subject,
          runtimeContext,
          rulesVersionId,
          policies,
          unpinned,
        }),
      )
      const localPersonal = yield* deps.accounts
        .settingsFor(subject.identity.personId)
        .pipe(
          Effect.mapError(
            planFailure("The person's account settings could not be read."),
          ),
        )
      const personal =
        localPersonal ??
        remoteRoomBridgedAccountSettings(
          subject.identity.personId,
          subject.identity.spaceId,
        )
      const account = Option.isNone(deps.credentials)
        ? null
        : yield* deps.credentials.value
            .connectionPerson({
              spaceId: subject.identity.spaceId,
              actingPersonId: subject.identity.personId,
            })
            .pipe(
              Effect.mapError(
                planFailure(
                  "The person whose model connection this Space uses could not be read.",
                ),
              ),
            )
      const base: SpaceSelectionBase = {
        runtimeContext,
        rulesVersionId,
        rules: view?.rules ?? null,
        policies,
        defaults: executionDefaultsWithPersonal(
          policies.executionDefaults,
          personal?.defaults,
        ),
        catalog: held?.catalog ?? null,
        llmCatalog: held?.llmCatalog ?? null,
        account,
        unpinned,
      }
      return base
    })

  const spaceFolderVersion = (input: {
    readonly spaceId: string
    readonly personId: string
    readonly versionId: string | null
  }) =>
    Effect.gen(function* () {
      if (
        Option.isNone(deps.spaceFolders) ||
        Option.isNone(deps.resourceRuntime)
      )
        return null
      const spaceFolders = deps.spaceFolders.value
      const folderPath = yield* Schema.decodeUnknownEffect(
        SpaceFolderSpaceIdSchema,
      )(input.spaceId).pipe(
        Effect.flatMap((spaceId) => spaceFolders.spaceFolder(spaceId)),
        Effect.mapError(planFailure("The Space's folder is unreadable.")),
      )
      if (folderPath === null) return null
      const actor = personRef(input.personId)
      return yield* (
        input.versionId === null
          ? spaceFolders.head(actor, folderPath.folderId)
          : Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)(
              input.versionId,
            ).pipe(
              Effect.flatMap((pinned) =>
                spaceFolders.getVersion(actor, pinned),
              ),
            )
      ).pipe(
        Effect.mapError(
          planFailure(
            "The Space folder version the Task runs under is unreadable.",
          ),
        ),
      )
    })

  const spaceRuleFiles = (input: {
    readonly spaceId: string
    readonly personId: string
    readonly versionId: string | null
  }) =>
    Effect.gen(function* () {
      const version = yield* spaceFolderVersion(input)
      if (version === null || Option.isNone(deps.resourceRuntime))
        return { version: null, written: [] }
      const runtime = deps.resourceRuntime.value
      const manifest = yield* runtime
        .spaceFolderManifest(version)
        .pipe(Effect.mapError(planFailure("The Space's rules are unreadable.")))
      const rulePaths = manifest.entries
        .flatMap((entry) =>
          entry.kind === "file" &&
          entry.path.startsWith(SPACE_RULES_DIRECTORY) &&
          entry.path.endsWith(".md") &&
          !entry.path.slice(SPACE_RULES_DIRECTORY.length).includes("/")
            ? [entry.path]
            : [],
        )
        .toSorted(compareCanonicalText)
      const files = yield* Effect.forEach(
        [SPACE_INSTRUCTIONS_PATH, ...rulePaths],
        (path) =>
          runtime.spaceFolderFile({ version, path }).pipe(
            Effect.map((file) => ({ path, file })),
            Effect.mapError(planFailure(`The Space's ${path} is unreadable.`)),
          ),
      )
      const written = files.flatMap(({ path, file }) =>
        file === null || file.content.trim().length === 0
          ? []
          : [{ path, content: file.content.trim() }],
      )
      return { version, written }
    })

  const spaceInstructions = (input: {
    readonly spaceId: string
    readonly personId: string
    readonly versionId: string | null
  }) =>
    Effect.gen(function* () {
      const { version, written } = yield* spaceRuleFiles(input)
      if (version === null) return { sections: [] } satisfies SpaceInstructions
      const firstRule = written.find(
        ({ path }) => path !== SPACE_INSTRUCTIONS_PATH,
      )?.path
      const sections = written.map(
        ({ path, content }): PromptContribution => ({
          contributionId:
            path === SPACE_INSTRUCTIONS_PATH
              ? "space.instructions"
              : `space.rules.${path.slice(SPACE_RULES_DIRECTORY.length)}`,
          version: version.ref.versionId,
          content:
            path === firstRule
              ? `${SPACE_RULES_ARE_YOURS_TO_APPLY}\n\n${path}:\n${content}`
              : `${path}:\n${content}`,
        }),
      )
      return { sections } satisfies SpaceInstructions
    })

  const rootInstructions = (
    subject: SpacePlanSubject,
    declaration: TaskDeclaration | undefined,
  ) =>
    Effect.gen(function* () {
      if (
        declaration?.plugin === undefined ||
        Option.isNone(deps.resourceRuntime)
      )
        return ""
      const segment = (value: string) =>
        /^[a-zA-Z0-9_.-]+$/.test(value) && value !== "." && value !== ".."
      if (!segment(declaration.plugin) || !segment(declaration.key))
        return yield* planFailure(
          "The plugin root's instruction path is invalid.",
        )(declaration)
      const base = yield* baseOf(subject)
      const version = yield* spaceFolderVersion({
        spaceId: subject.spaceId,
        personId: subject.identity.personId,
        versionId:
          base.rulesVersionId === null
            ? null
            : spaceRulesPinOfIdentity(base.rulesVersionId).versionId,
      })
      if (version === null) return ""
      const path = `${SPACE_PLUGIN_FILES_DIRECTORY}${declaration.plugin}/${declaration.key}.md`
      const file = yield* deps.resourceRuntime.value
        .spaceFolderFile({ version, path })
        .pipe(Effect.mapError(planFailure(`The root's ${path} is unreadable.`)))
      if (file === null) return ""
      if (new TextEncoder().encode(file.content).byteLength > 128 * 1024)
        return yield* planFailure(
          "The plugin root's instructions exceed 128 KiB.",
        )(path)
      return file.content.trim().length === 0 ? "" : `${path}:\n${file.content}`
    })

  const agentHarnessesAt = (
    subject: SpacePlanSubject,
    base: SpaceSelectionBase,
  ) =>
    Effect.gen(function* () {
      const agentId = base.policies.executionDefaults?.agentId
      const settings: SpaceAgentSettings =
        agentId === undefined
          ? { kind: "none" }
          : yield* deps.accounts
              .settingsFor(base.account ?? subject.identity.personId)
              .pipe(
                Effect.map(
                  (found): SpaceAgentSettings => ({
                    kind: "agent",
                    agent: found?.agents?.[agentId],
                  }),
                ),
                Effect.orElseSucceed(
                  (): SpaceAgentSettings => ({ kind: "unreadable" }),
                ),
              )
      const agent = settings.kind === "agent" ? settings.agent : undefined
      const signIns = new Map<string, string>()
      if (Option.isSome(deps.credentials))
        for (const processor of base.runtimeContext.processors) {
          if (
            agent !== undefined &&
            !agent.harnesses.some(
              (harness) => harness.processorId === processor.processorId,
            )
          )
            continue
          for (const executorClass of yield* executorClassesOf(processor)) {
            const signIn = yield* harnessSignIn({
              sources: base.runtimeContext.pluginRuntimeSources,
              processorId: processor.processorId,
              executorClass,
              personId: base.account ?? subject.identity.personId,
              actingPersonId: subject.identity.personId,
              agentId,
              credentials: deps.credentials.value,
            })
            if (signIn !== undefined) {
              signIns.set(processor.processorId, signIn)
              break
            }
          }
        }
      return spaceAgentHarnesses({
        processors: processorCompatibilityForSpace(base.runtimeContext),
        routes: base.runtimeContext.internalModelCatalog.executionModels,
        sources: base.runtimeContext.pluginRuntimeSources,
        unpinned: base.unpinned,
        defaults: base.policies.executionDefaults,
        settings,
        signIns,
      })
    })

  const harnessesOf = (subject: SpacePlanSubject) =>
    baseOf(subject).pipe(
      Effect.flatMap((base) => agentHarnessesAt(subject, base)),
    )

  const planParts = (
    subject: SpacePlanSubject & { readonly taskId: string },
    base: SpaceSelectionBase,
    webAccess: PlannedWebAccess,
    transcription: boolean,
    images: boolean,
  ) =>
    Effect.gen(function* () {
      const tools = Option.isNone(deps.tools)
        ? EMPTY_TASK_PROMPT_TOOL_CATALOG
        : yield* deps.tools.value
            .listForTaskPrompt({
              taskId: subject.taskId,
              personId: subject.identity.personId,
              spaceId: subject.identity.spaceId,
            })
            .pipe(
              Effect.mapError(
                planFailure("The Space's tools could not be listed."),
              ),
            )
      const inventory = yield* captureSpaceCallableInventory({
        runtimeContext: base.runtimeContext,
        publishedCallables: tools.publishedCallables,
        policy:
          base.policies.callableAdmission ??
          EMPTY_SPACE_CALLABLE_ADMISSION_POLICY,
        webAccess,
        transcription,
        images,
      }).pipe(
        Effect.mapError(planFailure("The Space's tool roster is unreadable.")),
      )
      const catalog =
        base.catalog === null
          ? null
          : yield* restrictSpaceExecutionCatalog({
              catalog: base.catalog,
              eligibleProcessorIds: eligibleIn(inventory),
            }).pipe(
              Effect.mapError(
                planFailure("The Space's harnesses and models are unreadable."),
              ),
            )
      const heldCatalog =
        catalog === null
          ? null
          : yield* holdExecutionCatalog(catalog).pipe(
              Effect.mapError(
                planFailure("The Space's harnesses and models are unreadable."),
              ),
            )
      const instructions = yield* spaceInstructions({
        spaceId: subject.spaceId,
        personId: subject.identity.personId,
        versionId:
          base.rulesVersionId === null
            ? null
            : spaceRulesPinOfIdentity(base.rulesVersionId).versionId,
      })
      const webOff = new Set<string>(
        tools.publishedCallables
          .filter((callable) => offForWebAccess(callable, webAccess))
          .map((callable) => callable.address),
      )
      const isWebOff = (descriptor: TaskPromptToolDescriptor) =>
        Predicate.isString(descriptor.address) && webOff.has(descriptor.address)
      const decodedTools = (
        descriptors: ReadonlyArray<TaskPromptToolDescriptor>,
      ) =>
        descriptors.flatMap((descriptor) =>
          Option.toArray(
            Schema.decodeUnknownOption(ModelToolDefinitionSchema)(descriptor),
          ),
        )
      const modelTools = decodedTools(
        tools.modelToolDescriptors.filter(
          (descriptor) => !isWebOff(descriptor),
        ),
      )
      const offForWeb = decodedTools(
        tools.modelToolDescriptors.filter(isWebOff),
      )
      const placement = Option.isNone(deps.places)
        ? emptyPlacement()
        : yield* placementSection({
            authority: deps.places.value,
            spaceId: subject.spaceId,
            author: personRef(subject.identity.personId),
          }).pipe(
            Effect.mapError(
              planFailure("The Space's places could not be read."),
            ),
          )
      const rules = yield* pluginRuleSections({
        spaceId: subject.spaceId,
        personId: subject.identity.personId,
      }).pipe(
        Effect.mapError(planFailure("A plugin's rules could not be read.")),
      )
      const placeSections = yield* pluginPlacePromptSections({
        spaceId: subject.spaceId,
        personId: subject.identity.personId,
        placed: placement.placed,
        offered: placement.offered,
      })
      const pluginPrompts = yield* pluginPromptSections({
        spaceId: subject.spaceId,
        personId: subject.identity.personId,
        tools: grantedToolRefs(modelTools).map(
          ({ callableRef }) => callableRef,
        ),
      })
      const accounts = yield* accountSections(subject.spaceId)

      const prompts = new Map<PromptSurface, PlannedPrompt>()
      const prompt = (surface: PromptSurface) =>
        Effect.gen(function* () {
          const existing = prompts.get(surface)
          if (existing) return existing
          const program = surface === "program"
          const system = yield* compileInstructionContributions({
            sections: [
              program ? PROGRAM_BASE_TEXT : BASE_TEXT,
              ...placement.sections.map((entry) =>
                program && entry.contributionId === ATTEMPT_PLACE_ID
                  ? PROGRAM_ATTEMPT_PLACE
                  : entry,
              ),
              ...rules,
              ...instructions.sections,
              ...pluginPrompts,
              ...(program ? [] : mcpServerSections(modelTools, offForWeb)),
              ...accounts,
            ],
          }).pipe(
            Effect.mapError(
              planFailure("The Space's system prompt could not be built."),
            ),
          )
          const stored = yield* deps.contentObjects
            .put({
              mediaType: SPACE_PROMPT_MEDIA_TYPE,
              bytes: new TextEncoder().encode(systemPromptText(system)),
            })
            .pipe(
              Effect.provideService(Crypto.Crypto, deps.effectCrypto),
              Effect.mapError(
                planFailure("The Space's prompt could not be stored."),
              ),
            )
          const result = { system, promptRef: stored.contentAddress }
          prompts.set(surface, result)
          return result
        })
      const parts: SpacePlanParts = {
        webAccess,
        catalog,
        heldCatalog,
        tools,
        inventory,
        prompt,
        placeSections,
        kept: { executions: keptPlanCache(), skills: keptPlanCache() },
      }
      return parts
    })

  const of = (subject: SpacePlanSubject & { readonly taskId: string }) =>
    Effect.gen(function* () {
      const base = yield* baseOf(subject)
      const attachments = Option.isNone(deps.attachmentRevisions)
        ? 0
        : deps.attachmentRevisions.value.of(subject.spaceId)
      const revision = canonicalJson([
        yield* contentRevisionOf(base.runtimeContext),
        base.rulesVersionId,
        attachments,
      ])
      const webAccess: PlannedWebAccess =
        subject.webAccess ?? effectiveWebAccess(undefined)
      const agentId = base.policies.executionDefaults?.agentId
      const settings =
        agentId === undefined
          ? null
          : yield* deps.accounts
              .settingsFor(subject.identity.personId)
              .pipe(
                Effect.mapError(
                  planFailure("The Space's dictation choice is unreadable."),
                ),
              )
      const transcription = spaceOffersTranscription({
        dictation:
          agentId === undefined
            ? undefined
            : settings?.agents?.[agentId]?.dictation,
        sources: base.runtimeContext.pluginRuntimeSources,
      })
      const images = spaceOffersImages({
        images:
          agentId === undefined
            ? undefined
            : settings?.agents?.[agentId]?.images,
        sources: base.runtimeContext.pluginRuntimeSources,
      })
      const parts = yield* heldAt(
        plans,
        canonicalJson([
          slotOf(subject),
          webAccess.enabled,
          webAccess.placeServers ?? [],
          transcription,
          images,
        ]),
        canonicalJson([
          revision,
          pluginDataRevision({
            spaceId: subject.spaceId,
            personId: subject.identity.personId,
          }),
          mcpToolsRevision(subject.identity.personId),
          yield* mcpInventoryRevision(
            subject.identity.personId,
            subject.spaceId,
          ),
        ]),
        planParts(subject, base, webAccess, transcription, images),
      )
      const plan: SpacePlan = {
        ...base,
        ...parts,
        revision,
        agentHarnesses: yield* agentHarnessesAt(subject, base),
      }
      return plan
    })

  const executorClassesOf = (processor: DistributionProcessor) =>
    Effect.forEach(["unconfined", "vm_confined"] as const, (confinement) =>
      resolvePreparedProcessorExecutorClass(processor, confinement).pipe(
        Effect.map(
          (executorClass): ReadonlyArray<ExecutorClass> =>
            executorClass === undefined ? [] : [executorClass],
        ),
        Effect.orElseSucceed((): ReadonlyArray<ExecutorClass> => []),
      ),
    ).pipe(Effect.map((classes) => [...new Set(classes.flat())]))

  const missingUnder = (input: {
    readonly base: SpaceSelectionBase
    readonly processor: DistributionProcessor
    readonly executorClass: ExecutorClass
    readonly actingPersonId: string
  }) =>
    Option.isNone(deps.credentials) || input.base.account === null
      ? Effect.succeed(false)
      : harnessModelConnectionMissing({
          sources: input.base.runtimeContext.pluginRuntimeSources,
          processorId: input.processor.processorId,
          executorClass: input.executorClass,
          personId: input.base.account,
          actingPersonId: input.actingPersonId,
          credentials: deps.credentials.value,
          spaceId: input.base.runtimeContext.space.space.id,
        }).pipe(
          Effect.mapError(
            planFailure("A harness's model connections could not be read."),
          ),
        )

  const connectedUnder = (input: {
    readonly base: SpaceSelectionBase
    readonly processor: DistributionProcessor
    readonly actingPersonId: string
  }) =>
    Effect.gen(function* () {
      const classes = yield* executorClassesOf(input.processor)
      for (const executorClass of classes)
        if (!(yield* missingUnder({ ...input, executorClass })))
          return Option.some(true)
      return classes.length === 0 ? Option.none<boolean>() : Option.some(false)
    })

  const connected = (base: SpaceSelectionBase, actingPersonId: string) =>
    Effect.gen(function* () {
      const ids = new Set<string>()
      for (const processor of base.runtimeContext.processors)
        if (
          !base.unpinned.has(processor.processorId) &&
          Option.getOrElse(
            yield* connectedUnder({ base, processor, actingPersonId }),
            () => false,
          )
        )
          ids.add(processor.processorId)
      return ids
    })

  const defaultIn = (
    defaults: SpaceExecutionDefaults | undefined,
    catalog: SpaceExecutionCatalog,
  ) =>
    spaceDefaultExecution({ defaults, catalog }).pipe(
      Effect.mapError(() => noHarnessAndModelConnected()),
    )

  const allowedOnly = (defaults: SpaceExecutionDefaults | undefined) => {
    if (defaults === undefined) return undefined
    const { default: _named, ...allowed } = defaults
    return allowed
  }

  const reachableNow = (input: {
    readonly base: SpaceSelectionBase
    readonly processorId: string
    readonly actingPersonId: string
  }) =>
    Effect.gen(function* () {
      const processor = input.base.runtimeContext.processors.find(
        (candidate) => candidate.processorId === input.processorId,
      )
      if (processor === undefined) return true
      if (input.base.unpinned.has(processor.processorId)) return false
      return Option.getOrElse(
        yield* connectedUnder({
          base: input.base,
          processor,
          actingPersonId: input.actingPersonId,
        }),
        () => true,
      )
    })

  const namedDefaultAt = (input: {
    readonly base: SpaceSelectionBase
    readonly actingPersonId: string
  }) =>
    Effect.gen(function* () {
      const catalog = input.base.catalog
      if (catalog === null || input.base.defaults?.default === undefined)
        return Option.none<ExecutionSelectionTuple>()
      const named = yield* defaultIn(input.base.defaults, catalog).pipe(
        Effect.option,
      )
      if (Option.isNone(named)) return named
      return (yield* reachableNow({
        base: input.base,
        processorId: named.value.processorId,
        actingPersonId: input.actingPersonId,
      }))
        ? named
        : Option.none<ExecutionSelectionTuple>()
    })

  const allowedIn = (base: SpaceSelectionBase, processorId: string) => {
    if (base.unpinned.has(processorId)) return false
    const harnesses = base.defaults?.processorSelection
    return (
      harnesses?.mode !== "selected" ||
      harnesses.processorIds.includes(processorId)
    )
  }

  const passedOver = (input: {
    readonly base: SpaceSelectionBase
  }): ExecutionSelectionFallback | undefined => {
    const internal = input.base.runtimeContext.internalModelCatalog
    const spaceDefault = input.base.defaults?.default
    if (
      spaceDefault === undefined ||
      !allowedIn(input.base, spaceDefault.processorId)
    )
      return undefined
    if (internal.discoveryUnavailable.includes(spaceDefault.processorId))
      return { spaceDefault, reason: "discovery_unavailable" }
    const failed = unavailableRouteFor(internal, {
      processorId: spaceDefault.processorId,
      accessProviderId: spaceDefault.modelRouteRef.accessProviderId,
      routeId: spaceDefault.modelRouteRef.routeId,
    })
    return failed === undefined
      ? undefined
      : {
          spaceDefault,
          reason: failed.reason,
          route: {
            routeId: failed.routeId,
            providerId: failed.credentialProviderId,
          },
        }
  }

  const fallbackRefusal = (fallback: ExecutionSelectionFallback) =>
    fallback.route === undefined
      ? modelDiscoveryUnavailable([fallback.spaceDefault.processorId])
      : modelRouteRefusal({
          processorId: fallback.spaceDefault.processorId,
          routeId: fallback.route.routeId,
          credentialProviderId: fallback.route.providerId,
          reason: fallback.reason,
        })

  const selectionAt = (input: {
    readonly base: SpaceSelectionBase
    readonly actingPersonId: string
  }) => {
    const internal = input.base.runtimeContext.internalModelCatalog
    const unread = [
      ...internal.discoveryUnavailable.filter((processorId) =>
        allowedIn(input.base, processorId),
      ),
      ...internal.unavailableRoutes.flatMap((route) =>
        route.reason === "discovery_unavailable" &&
        allowedIn(input.base, route.processorId)
          ? [`${route.processorId}'s ${route.routeId} route`]
          : [],
      ),
    ]
    return Effect.gen(function* () {
      const catalog = input.base.catalog
      if (catalog === null) return yield* noHarnessAndModelConnected()
      const named = yield* defaultIn(input.base.defaults, catalog).pipe(
        Effect.option,
      )
      if (
        Option.isSome(named) &&
        (yield* reachableNow({
          base: input.base,
          processorId: named.value.processorId,
          actingPersonId: input.actingPersonId,
        }))
      )
        return { selection: named.value } satisfies ExecutionSelectionChoice
      const fallback = passedOver(input)
      const unchosen = () =>
        fallback === undefined
          ? noHarnessAndModelConnected()
          : fallbackRefusal(fallback)
      const reachable = yield* connected(input.base, input.actingPersonId)
      if (reachable.size === 0) return yield* unchosen()
      const selection = yield* defaultIn(
        allowedOnly(input.base.defaults),
        yield* restrictSpaceExecutionCatalog({
          catalog,
          eligibleProcessorIds: reachable,
        }).pipe(
          Effect.mapError(
            planFailure("The connected harnesses could not be listed."),
          ),
        ),
      ).pipe(
        Effect.catchIf(
          (cause) =>
            cause instanceof TaskStartRefused && fallback !== undefined,
          () => Effect.fail(unchosen()),
        ),
      )
      return (
        fallback === undefined ? { selection } : { selection, fallback }
      ) satisfies ExecutionSelectionChoice
    }).pipe(
      Effect.catchIf(
        (cause) => cause instanceof TaskStartRefused && unread.length > 0,
        () => Effect.fail(modelDiscoveryUnavailable(unread)),
      ),
    )
  }

  const provisionalAt = (base: SpaceSelectionBase) =>
    base.catalog === null
      ? Effect.succeed(Option.none<ExecutionSelectionTuple>())
      : defaultIn(base.defaults, {
          ...base.catalog,
          entries: base.catalog.entries.map((entry) => ({
            ...entry,
            eligible: !base.unpinned.has(entry.execution.processorId),
          })),
        }).pipe(Effect.option)

  const readyForChild = (
    subject: SpacePlanSubject,
    named: ExecutionSelectionTuple | undefined,
  ) =>
    Effect.gen(function* () {
      const base = yield* baseOf(subject)
      if (base.catalog === null) return false
      const actingPersonId = subject.identity.personId
      if (!named) {
        yield* selectionAt({ base, actingPersonId })
        return true
      }
      if (!allowedIn(base, named.processorId)) return false
      const catalog = yield* holdExecutionCatalog(base.catalog)
      if (!catalog.entryOf(named)?.eligible) return false
      return yield* reachableNow({
        base,
        processorId: named.processorId,
        actingPersonId,
      })
    })

  const selectionAtCreate = (
    subject: SpacePlanSubject & {
      readonly named: ExecutionSelectionTuple | undefined
    },
  ) =>
    subject.named !== undefined
      ? Effect.succeed<ExecutionSelectionChoice>({ selection: subject.named })
      : baseOf(subject).pipe(
          Effect.flatMap((base) =>
            selectionAt({ base, actingPersonId: subject.identity.personId }),
          ),
        )

  return {
    of,
    contextFor: contextOf,
    baseOf,
    harnessesOf,
    namedDefaultAt,
    selectionAt,
    provisionalAt,
    readyForChild,
    selectionAtCreate,
    rootInstructions,
    ruleFiles: (input: {
      readonly spaceId: string
      readonly personId: string
    }) =>
      spaceRuleFiles({ ...input, versionId: null }).pipe(
        Effect.map(({ written }) => written),
      ),
  }
}

export type SpacePlans = ReturnType<typeof makeSpacePlans>
