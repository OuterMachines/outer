import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm"
import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
import { outerModelGraphRevisions } from "#outer/database/model-graph-schema"
import { AccountSettingsReader } from "#outer/users/account-files"
import { NO_HARNESS_AND_MODEL_CONNECTED } from "#outer/task/invocation/start-refusal"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import {
  offeredFor,
  runsAsItsOwner,
  taskPlaceEntries,
  taskPlacePin,
} from "@outer/gate/contracts/space-places"
import { askMachineApproval } from "#outer/execution-host/declared-task-approval"
import { liftSchedulesToOwnRoots } from "#outer/spaces/schedule-own-roots"
import { TaskQueryService } from "#outer/task/queries/service"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import {
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  type AdmitSubmissionCommand,
} from "@outer/gate/contracts/admit-submission"
import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import type {
  SpaceDeclaration,
  TaskDeclaration,
} from "@outer/gate/contracts/space-declaration"
import {
  SPACE_WIDE_TASK_FOLDER_SCOPE,
  SpaceFolderIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  isAccountSpace,
  type SpaceRules,
} from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  receiverTaskMetadata,
  taskReceivesChannel,
} from "@outer/gate/contracts/channel-receiver"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Cause,
  Clock,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Queue,
  Result,
  Schema,
  type Types,
} from "effect"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { messageFromUnknown } from "#outer/shared/message-from-unknown"
import { currentCollectiveMembers } from "#outer/collectives/collective-standing"
import { sha256Hex } from "#outer/crypto/hash"
import { OuterUsersRepository } from "#outer/users/repository"
import { IngressArrivalRepository } from "#outer/ingress/arrival-repository"
import {
  HostSourceEvents,
  SPACE_CREATED_SOURCE,
} from "#outer/ingress/host-sources"
import {
  agentWithoutPlace,
  type TaskExecutorKind,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import {
  type DeclaredRootEndForHolder,
  nothingConverged,
  SpaceConverge,
  SpaceConvergeError,
  type SpaceConvergeOutcome,
} from "#outer/spaces/space-converge-service"
import { outerRecords } from "#outer/lead/records-schema"
import { CLAIM_RANK_WAIT_MS } from "#outer/task/core/claim-rank"
import { spaceArchived } from "#outer/spaces/space-archive"
import { spaceRootsDeclared } from "#outer/spaces/space-startup"
import {
  type DeclarationRefusal,
  declarationDigestInput,
  type GatheredDeclaration,
  gatherSpaceDeclarations,
  PluginDeclareHost,
} from "#outer/spaces/space-declarations"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  declarationForMember,
  declarationInTaskRules,
  memberName,
} from "#outer/spaces/declared-root-law"
import {
  type DeclaredRoot,
  declaredRootsInSpace,
  openDeclaredRoots,
} from "#outer/spaces/default-root"
import {
  rulesNoLongerDeclare,
  spaceDeclarationsAuthorityRef,
} from "#outer/spaces/declared-root"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { leadOwnerOf } from "#outer/spaces/space-rules-object"
import { TaskHolders } from "#outer/lead/task-holders"
import { journalSeatRefusedIn } from "#outer/journal/commit-refusal"
import { homeSharedPins } from "#outer/plugins/plugin-folders"
import {
  PREWARM_PLUGIN_ID,
  sameDeclarationRef,
  taskDeclarationRef,
} from "@outer/gate/contracts/space-declaration"
import {
  prewarmDeclarations,
  prewarmFolderIdOfDeclaration,
  prewarmLookAgain,
} from "#outer/folders/prewarm-tasks"
import { spaceStanders } from "#outer/spaces/space-standing"
import {
  AdmitSubmissionCommandService,
  AdmitSubmissionExecutionRefusedError,
} from "#outer/roots/admit-submission-command"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler"
import { TaskCommandService } from "#outer/task/commands/service"
import { reviseGoalOfRoot, treeRootGoal } from "#outer/roots/root-goal-revision"
import {
  admitTaskTriggerSources,
  scheduleProviderOrUnavailable,
  timedTaskTriggers,
} from "#outer/task/triggers/trigger-admission"
import { RuntimeSchedulerProviderService } from "@outer/services/scheduler"
import {
  declaredTriggerChanges,
  followingRecord,
  followsDeclaration,
  pinNamesRequest,
  declarationKeepsRoot,
  declaredPlaceKept,
  type DeclaredRootRecord,
} from "#outer/spaces/declared-root-follow"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { readSavedProgram } from "#outer/task/core/saved-program"
import * as Crypto from "@outer/utils/crypto"

const DECLARED_ROOT_SOURCE = "space.declarations"

function rootIdentity(input: {
  readonly plugin: string | undefined
  readonly key: string
  readonly member: string | undefined
}) {
  return canonicalJson([input.plugin ?? null, input.key, input.member ?? null])
}

type Actor = {
  readonly personId: string
  readonly principal: OwnerPrincipalRef
}

type RefusedRoot = {
  readonly selectionInputs: string
  readonly message: string
}

type DesiredRoot = {
  readonly gathered: GatheredDeclaration
  readonly member: string | undefined
  readonly digest: string
  readonly identity: string
}

function executorKind(
  executor: GatheredDeclaration["declaration"]["executor"],
): TaskExecutorKind {
  return executor?.kind === "program" ? "program" : "agent"
}

export const spaceConvergeLayer = Layer.effect(
  SpaceConverge,
  Effect.gen(function* () {
    const layerScope = yield* Effect.scope
    const database = yield* SqliteGatewayDatabase
    const identities = yield* ContextIdentityPersistenceRepository
    const crypto = yield* Crypto.Crypto
    const rulesStore = yield* SpaceRulesStore
    const declareHost = yield* PluginDeclareHost
    const admissions = yield* AdmitSubmissionCommandService
    const scheduler = yield* AttemptSchedulerService
    const holders = yield* TaskHolders
    const places = yield* TaskPlaceAuthority
    const interactionRecords = yield* OuterInteractionRepository
    const interactions = yield* TaskInteractionService
    const commands = yield* TaskCommandService
    const queries = yield* TaskQueryService
    const conversations = yield* ConversationReader
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const users = yield* OuterUsersRepository
    const accounts = yield* AccountSettingsReader
    const refusedForSetup = new Map<string, ReadonlyMap<string, RefusedRoot>>()
    const arrivals = yield* IngressArrivalRepository
    const hostEvents = yield* HostSourceEvents
    const goalServices = yield* Effect.context<
      | Effect.Services<ReturnType<typeof reviseGoalOfRoot>>
      | Effect.Services<ReturnType<typeof treeRootGoal>>
    >()
    const triggerServices =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof admitTaskTriggerSources>>
      >()
    const scheduleProvider = yield* scheduleProviderOrUnavailable
    const serial = makeKeyedPermits()
    const pinServices =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof homeSharedPins>>
      >()

    const folderRecords = yield* Effect.serviceOption(SpaceFolderRepository)
    const folderRuntime = yield* Effect.serviceOption(SpaceFolderRuntimeService)
    const runsCurrentProgram = (spaceId: string, root: DeclaredRootRecord) => {
      const executor = root.executor
      if (
        executor?.kind !== "program" ||
        executor.saved === undefined ||
        Option.isNone(folderRecords) ||
        Option.isNone(folderRuntime)
      )
        return Effect.succeed(true)
      return readSavedProgram({
        spaceId,
        executor: {
          kind: "program",
          saved: executor.saved,
          ...(executor.plugin === undefined ? {} : { plugin: executor.plugin }),
        },
      }).pipe(
        Effect.map((program) => program.source === executor.source),
        Effect.provideService(SpaceRulesStore, rulesStore),
        Effect.provideService(SpaceFolderRepository, folderRecords.value),
        Effect.provideService(SpaceFolderRuntimeService, folderRuntime.value),
        Effect.orElseSucceed(() => true),
      )
    }

    const provided = <A, E>(
      effect: Effect.Effect<
        A,
        E,
        SqliteGatewayDatabase | Crypto.Crypto | PluginDeclareHost
      >,
    ) =>
      effect.pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provideService(PluginDeclareHost, declareHost),
      )

    const personActor = (contextIdentityId: string) =>
      Effect.gen(function* () {
        const principal = {
          kind: "context_identity" as const,
          contextIdentityId,
        }
        const binding =
          yield* identities.getActiveLocalAuthBindingForContext(principal)
        return binding === null
          ? null
          : ({ personId: contextIdentityId, principal } satisfies Actor)
      })

    const actorFor = (owner: OwnerPrincipalRef) =>
      Effect.gen(function* () {
        if (owner.kind === "context_identity")
          return yield* personActor(owner.contextIdentityId)
        for (const member of yield* currentCollectiveMembers(
          database,
          owner.collectiveContextId,
        )) {
          if (!member.admin) continue
          const actor = yield* personActor(member.contextIdentityId)
          if (actor !== null) return actor
        }
        return null
      })

    const rootActsAsItsMember = (root: DeclaredRoot) =>
      Effect.gen(function* () {
        const member = root.declaration.member
        if (member === undefined) return true
        return root.identity.personId === member
      })

    const authorityFor = (input: {
      readonly spaceId: string
      readonly owner: OwnerPrincipalRef
      readonly actor: Actor
    }) => ({
      ownerPrincipal: input.owner,
      actingPrincipal: input.actor.principal,
      source:
        input.owner.kind === "collective"
          ? ("collective_authority" as const)
          : ownerPrincipalRefsEqual(input.owner, input.actor.principal)
            ? ("local_auth_context" as const)
            : ("space_membership" as const),
      authorityRef: spaceDeclarationsAuthorityRef(input.spaceId),
    })

    const placementFor = (input: {
      readonly spaceId: string
      readonly owner: OwnerPrincipalRef
      readonly author: OwnerPrincipalRef | null
      readonly desired: DesiredRoot
    }) =>
      Effect.gen(function* () {
        const declaration = input.desired.gathered.declaration
        const requested = declaration.place
        const machines =
          requested === undefined
            ? []
            : (
                (yield* places.space(input.spaceId)).places?.attached ?? []
              ).filter(
                (attachment) =>
                  attachment.placeId === requested.placeId &&
                  attachment.ownedBy !== null &&
                  (input.desired.member === undefined ||
                    attachment.ownedBy.contextIdentityId ===
                      input.desired.member) &&
                  (requested.computer === undefined ||
                    attachment.computer.computerId === requested.computer),
              )
        const [machine] = machines
        const prewarm = input.desired.gathered.plugin === PREWARM_PLUGIN_ID
        const choice = yield* places
          .pin({
            spaceId: input.spaceId,
            author:
              machines.length === 1 && machine?.ownedBy
                ? machine.ownedBy
                : prewarm
                  ? input.owner
                  : input.author,
            ...(declaration.place === undefined
              ? {}
              : { requested: declaration.place }),
            executor: executorKind(declaration.executor),
            declaredByPlugin: input.desired.gathered.plugin !== undefined,
            prewarm,
          })
          .pipe(agentWithoutPlace(executorKind(declaration.executor)))
        return taskPlacePin({ choice })
      })

    const create = (input: {
      readonly spaceId: string
      readonly owner: OwnerPrincipalRef
      readonly soleOwner: OwnerPrincipalRef | null
      readonly actor: Actor
      readonly desired: DesiredRoot
      readonly generation: number
    }) =>
      Effect.gen(function* () {
        const { gathered, member, digest } = input.desired
        const declaration = declarationForMember({
          declaration: gathered.declaration,
          personName: yield* memberName({ rulesStore, member }),
        })
        const at = new Date(yield* Clock.currentTimeMillis).toISOString()
        const title = declaration.title ?? declaration.key
        const goal = declaration.goal ?? { statement: title, details: null }
        const idempotencyKey = `declared:${input.spaceId}:${rootIdentity({
          plugin: gathered.plugin,
          key: declaration.key,
          member,
        })}:${digest}:${input.generation}`
        const submission: AdmitSubmissionCommand["submission"] = {
          kind: "system",
          parts: [{ kind: "text", text: goal.statement }],
        }
        const placed = placementFor({
          spaceId: input.spaceId,
          owner: input.owner,
          author:
            member === undefined ? input.soleOwner : input.actor.principal,
          desired: input.desired,
        })
        const placement =
          declaration.goal === undefined
            ? yield* placed.pipe(
                Effect.map(Option.some),
                Effect.catch(() => Effect.succeed(Option.none())),
              )
            : yield* placed.pipe(
                Effect.map(Option.some),
                Effect.catchTag("TaskPlaceRefusedError", (error) =>
                  declaration.standing === true &&
                  declaration.triggers !== undefined &&
                  declaration.place === undefined &&
                  error.refusal.reason === "no_place_attached"
                    ? Effect.succeed(Option.none())
                    : Effect.fail(error),
                ),
              )
        const task: Types.Mutable<AdmitSubmissionCommand["task"]> = {
          title,
          goal,
          executor: declaration.executor ?? { kind: "agent" },
          consequenceClass: "reversible",
        }
        if (declaration.goal === undefined || declaration.standing === true)
          task.standing = true
        if (declaration.instructions !== undefined)
          task.instructions = declaration.instructions
        if (declaration.wake !== undefined) task.wake = declaration.wake
        if (declaration.tools !== undefined) task.tools = declaration.tools
        if (declaration.triggers !== undefined)
          task.triggers = declaration.triggers
        if (Option.isSome(placement) && placement.value !== undefined)
          task.place = placement.value
        if (declaration.receives !== undefined)
          task.metadata = receiverTaskMetadata(
            task.metadata,
            declaration.receives,
          )
        const prewarmFolderId =
          gathered.plugin === PREWARM_PLUGIN_ID
            ? prewarmFolderIdOfDeclaration(declaration)
            : undefined
        const resourceScope =
          prewarmFolderId === undefined
            ? SPACE_WIDE_TASK_FOLDER_SCOPE
            : {
                kind: "restricted" as const,
                folderIds: [
                  Schema.decodeUnknownSync(SpaceFolderIdSchema)(
                    prewarmFolderId,
                  ),
                ] as const,
              }
        const command: AdmitSubmissionCommand = {
          schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
          idempotencyKey,
          identity: { personId: input.actor.personId, spaceId: input.spaceId },
          target: {
            kind: "create_task",
            title,
            metadata: { targetSpaceId: input.spaceId },
          },
          sender: { kind: "outer", reason: DECLARED_ROOT_SOURCE },
          origin: {
            kind: "system",
            personId: input.actor.personId,
            spaceId: input.spaceId,
            source: DECLARED_ROOT_SOURCE,
            occurredAt: at,
            metadata: { idempotencyKey },
          },
          submission,
          resourceScope,
          task,
          originEvidence: {
            kind: "fact",
            source: { kind: "system", label: "declared root" },
            summary: `The Space declares ${title}.`,
            visibility: "task",
            metadata: { idempotencyKey },
          },
          requestedAt: at,
        }
        const marker: Types.Mutable<TaskDeclaration> = {
          key: declaration.key,
          digest,
        }
        if (gathered.plugin !== undefined) marker.plugin = gathered.plugin
        if (member !== undefined) marker.member = member
        if (declaration.goal === undefined) marker.withoutGoal = true
        if (declaration.warm !== undefined) marker.warm = declaration.warm
        if (declaration.default === true) marker.default = true
        if (declaration.catches !== undefined)
          marker.catches = [...declaration.catches]
        if (declaration.place !== undefined) marker.place = declaration.place
        const accepted = yield* admissions
          .acceptDeclared({
            command,
            authority: authorityFor({
              spaceId: input.spaceId,
              owner: input.owner,
              actor: input.actor,
            }),
            declaration: marker,
          })
          .pipe(Effect.provideService(Crypto.Crypto, crypto))
        return accepted.taskRef.taskId
      })

    const followedTriggers = (input: {
      readonly spaceId: string
      readonly rules: SpaceRules
      readonly root: DeclaredRoot
      readonly declaration: SpaceDeclaration
    }) =>
      Effect.gen(function* () {
        const changes = declaredTriggerChanges({
          held: input.root.triggers,
          declared: input.declaration.triggers,
        })
        if (!changes.changed) return "held" as const
        const timed = yield* timedTaskTriggers({
          triggers: changes.added,
          admittedAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        yield* admitTaskTriggerSources({
          triggers: timed,
          task: {},
          spaceId: input.spaceId,
          personId: input.root.identity.personId,
          rules: input.rules,
          prewarm: input.root.declaration.plugin === PREWARM_PLUGIN_ID,
        })
        const byKey = new Map(
          [...changes.kept, ...timed].map((trigger) => [trigger.key, trigger]),
        )
        return (input.declaration.triggers ?? []).flatMap((trigger) => {
          const followed = byKey.get(trigger.key)
          return followed === undefined ? [] : [followed]
        })
      }).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provideService(
          RuntimeSchedulerProviderService,
          scheduleProvider,
        ),
        Effect.provide(triggerServices),
      )

    const followGoal = (input: {
      readonly root: DeclaredRoot
      readonly declaration: SpaceDeclaration
    }) =>
      Effect.gen(function* () {
        const goal = input.declaration.goal
        if (goal === undefined || input.root.declaration.withoutGoal === true)
          return
        const current = yield* treeRootGoal(input.root.rootRef.taskId)
        if (
          Option.isNone(current) ||
          canonicalJson(current.value.goal) === canonicalJson(goal)
        )
          return
        yield* reviseGoalOfRoot({
          rootId: input.root.rootRef.taskId,
          key: `declared-goal:${input.root.taskId}:${yield* sha256Hex([
            canonicalJson({ parent: current.value.ref.revisionId, goal }),
          ])}`,
          goal,
          reason: "The Space's declaration of this root changed its goal.",
        })
      }).pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.provide(goalServices),
      )

    const follow = (input: {
      readonly spaceId: string
      readonly owner: OwnerPrincipalRef
      readonly soleOwner: OwnerPrincipalRef | null
      readonly rules: SpaceRules
      readonly root: DeclaredRoot
      readonly desired: DesiredRoot
    }) =>
      Effect.gen(function* () {
        const declaration = declarationForMember({
          declaration: input.desired.gathered.declaration,
          personName: yield* memberName({
            rulesStore,
            member: input.desired.member,
          }),
        })
        const rules = input.rules
        const goal = yield* followGoal({ root: input.root, declaration }).pipe(
          Effect.result,
        )
        const placed =
          declaredPlaceKept(input.root.declaration, declaration) ||
          pinNamesRequest(input.root.place, declaration.place)
        if (!followsDeclaration({ root: input.root, declaration }) || !placed) {
          const triggers = yield* followedTriggers({
            spaceId: input.spaceId,
            rules,
            root: input.root,
            declaration,
          })
          const place = placed
            ? ("held" as const)
            : yield* placementFor({
                spaceId: input.spaceId,
                owner: input.owner,
                author:
                  input.desired.member === undefined
                    ? input.soleOwner
                    : {
                        kind: "context_identity",
                        contextIdentityId: input.desired.member,
                      },
                desired: {
                  ...input.desired,
                  gathered: { ...input.desired.gathered, declaration },
                },
              })
          yield* commands.followDeclaration({
            taskId: input.root.taskId,
            follow: (root) =>
              followingRecord({ root, declaration, triggers, place }),
          })
        }
        if (Result.isFailure(goal)) return yield* Effect.fail(goal.failure)
        return yield* Effect.void
      })

    const selectionInputs = (input: {
      readonly spaceId: string
      readonly rules: SpaceRules
      readonly personIds: ReadonlyArray<string>
    }) =>
      Effect.gen(function* () {
        const personIds = [...new Set(input.personIds)].toSorted()
        const harnesses = yield* Effect.forEach(personIds, (personId) =>
          declareHost.harnesses({ personId, spaceId: input.spaceId }),
        )
        const settings = yield* Effect.forEach(personIds, (personId) =>
          accounts.settingsFor(personId).pipe(
            Effect.map((found) => ({
              defaults: found?.defaults ?? null,
              agents: found?.agents ?? null,
            })),
          ),
        )
        const connections = yield* database.db
          .select({
            key: outerPluginAccounts.accountId,
            version: outerPluginAccounts.version,
            updatedAt: outerPluginAccounts.updatedAt,
          })
          .from(outerPluginAccounts)
          .where(
            and(
              inArray(outerPluginAccounts.personId, personIds),
              isNotNull(outerPluginAccounts.providerId),
            ),
          )
          .orderBy(asc(outerPluginAccounts.accountId))
          .all()
        const models = yield* database.db
          .select({
            providerId: outerModelGraphRevisions.providerId,
            revisionId: outerModelGraphRevisions.revisionId,
          })
          .from(outerModelGraphRevisions)
          .orderBy(asc(outerModelGraphRevisions.providerId))
          .all()
        return canonicalJson({
          policies: input.rules.policies,
          modelBindings: input.rules.runtime?.modelBindings ?? null,
          harnesses,
          settings,
          connections,
          models,
        })
      }).pipe(Effect.option)

    const end = (root: DeclaredRoot, rulesVersionId: string) =>
      scheduler
        .cancelTask({
          taskId: root.taskId,
          reason: "The Space no longer declares this root.",
          commandKey: `declared-root-ended:${root.taskId}:${rulesVersionId}`,
        })
        .pipe(Effect.provideService(Crypto.Crypto, crypto), Effect.asVoid)

    const rankPasses = yield* Queue.unbounded<string>()
    const rankDue = new Map<string, number>()
    const creatorTurnWaited = new Set<string>()
    const endsForHolders = yield* Queue.unbounded<DeclaredRootEndForHolder>()

    const creatorOf = (spaceId: string) =>
      database.db
        .select({ computer: outerRecords.authorComputerId })
        .from(outerRecords)
        .where(
          and(
            eq(outerRecords.scopeKind, "space"),
            eq(outerRecords.scopeIdentityId, spaceId),
          ),
        )
        .orderBy(asc(outerRecords.position), asc(outerRecords.logSequence))
        .limit(1)
        .get()
        .pipe(Effect.map((row) => row?.computer))

    const rankWaitBefore = (input: {
      readonly owner: OwnerPrincipalRef
      readonly spaceId: string
      readonly admitting: number
      readonly firstRoots: boolean
    }) =>
      Effect.gen(function* () {
        if (input.admitting === 0) return 0
        const made = input.firstRoots
          ? yield* creatorOf(input.spaceId)
          : undefined
        if (made !== undefined && made === (yield* holders.computer)) return 0
        const creator = creatorTurnWaited.has(input.spaceId) ? undefined : made
        const free = yield* holders.freeClaimIn({
          owner: leadOwnerOf(input.owner),
          spaceId: input.spaceId,
        })
        const waitMs =
          (free.kind === "now" ? 0 : free.ms) +
          (creator === undefined ? 0 : CLAIM_RANK_WAIT_MS)
        const now = yield* Clock.currentTimeMillis
        const pending = rankDue.get(input.spaceId)
        if (waitMs === 0) {
          if (pending === undefined || pending <= now) return 0
          yield* Effect.logInfo(
            "This computer's rank wait for the Space is still under way, so the declared roots it would admit now are left to the pass after that wait, which admits only those no other computer has admitted by then.",
            {
              code: "declared_roots_rank_wait_pending",
              spaceId: input.spaceId,
              waitMs: pending - now,
              admitting: input.admitting,
            },
          )
          return pending - now
        }
        if (pending === undefined) yield* Queue.offer(rankPasses, input.spaceId)
        rankDue.set(input.spaceId, Math.max(pending ?? 0, now + waitMs))
        if (creator !== undefined) creatorTurnWaited.add(input.spaceId)
        yield* Effect.logInfo(
          creator === undefined
            ? "This computer ranks after another for the Space, so it admits the Space's declared roots only after its rank wait, and only those no other computer has admitted by then."
            : "Another computer made the Space and admits its first declared roots, so this computer admits them only after that computer's turn and its own rank wait, and only those no other computer has admitted by then.",
          {
            code: "declared_roots_rank_wait",
            spaceId: input.spaceId,
            waitMs,
            admitting: input.admitting,
          },
        )
        return waitMs
      })

    const endsByRules = (input: {
      readonly root: DeclaredRoot
      readonly rules: SpaceRules
      readonly committedAt: string
    }) => {
      return (
        rulesNoLongerDeclare(input.root.declaration, input.rules) &&
        Date.parse(input.committedAt) > Date.parse(input.root.createdAt)
      )
    }

    const desiredRoots = (input: {
      readonly declarations: ReadonlyArray<GatheredDeclaration>
      readonly standers: ReadonlyArray<string>
    }) =>
      Effect.forEach(input.declarations, (gathered) =>
        Effect.gen(function* () {
          const digest = `sha256:${yield* sha256Hex([
            "outer.space-declaration.v1\0",
            declarationDigestInput(gathered),
          ]).pipe(Effect.provideService(Crypto.Crypto, crypto))}`
          const members =
            gathered.declaration.perMember === true
              ? input.standers
              : [undefined]
          return members.map(
            (member): DesiredRoot => ({
              gathered,
              member,
              digest,
              identity: rootIdentity({
                plugin: gathered.plugin,
                key: gathered.declaration.key,
                member,
              }),
            }),
          )
        }),
      ).pipe(Effect.map((all) => all.flat()))

    const folderOf = (spaceId: string) =>
      database.db
        .select({ folderId: outerSpaceFolders.folderId })
        .from(outerSpaceFolders)
        .where(
          and(
            eq(outerSpaceFolders.spaceId, spaceId),
            eq(outerSpaceFolders.role, "space_folder"),
            eq(outerSpaceFolders.status, "active"),
          ),
        )
        .get()

    const holdsFolderHead = (input: { readonly spaceId: string }) =>
      folderOf(input.spaceId).pipe(
        Effect.map((folderPath) => folderPath !== undefined),
      )

    const followProjections = (spaceId: string) =>
      Effect.gen(function* () {
        const roots = (yield* provided(declaredRootsInSpace(spaceId))).filter(
          (root) => root.settlement === null,
        )
        yield* Effect.forEach(
          roots,
          (root) =>
            Effect.gen(function* () {
              const pinned = yield* declarationInTaskRules({
                root,
                spaceId,
                rulesStore,
                database,
                host: Option.some(declareHost),
              })
              if (
                Option.isNone(pinned) ||
                !declarationKeepsRoot({
                  root,
                  declaration: pinned.value.declaration,
                })
              )
                return
              const declaration = pinned.value.declaration
              yield* commands.followDeclaration({
                taskId: root.taskId,
                follow: (held) =>
                  followingRecord({
                    root: held,
                    declaration,
                    triggers: "held",
                    place: "held",
                  }),
              })
            }).pipe(
              Effect.catch((cause) =>
                Effect.logWarning(
                  "A declared root's projection could not follow its declaration here; the next convergence tries again.",
                  { spaceId, taskId: root.taskId, cause },
                ),
              ),
            ),
          { discard: true },
        )
      })

    const convergeOnce = (spaceId: string, rankWaited = false) =>
      Effect.gen(function* () {
        const space = yield* readRulesSpace(database, spaceId)
        if (isAccountSpace(space)) return nothingConverged
        if (
          yield* spaceArchived(spaceId).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
          )
        )
          return nothingConverged
        if (!(yield* holdsFolderHead({ spaceId }))) {
          yield* followProjections(spaceId)
          return nothingConverged
        }
        const actor = yield* actorFor(space.owner)
        if (actor === null) return nothingConverged
        yield* liftSchedulesToOwnRoots(
          {
            database,
            admissions,
            commands,
            queries,
            conversations,
            folders: folderRuntime,
            fileSystem,
            path,
          },
          spaceId,
        ).pipe(Effect.provideService(Crypto.Crypto, crypto))
        const view = yield* rulesStore.current(spaceId).pipe(
          Effect.map(Option.some),
          Effect.catchIf(
            (cause) => cause.code === "rules_missing",
            () => Effect.succeed(Option.none()),
          ),
        )
        if (Option.isNone(view)) return nothingConverged
        const rules: SpaceRules = view.value.rules
        const standers = (yield* spaceStanders(database, spaceId)).map(
          (stander) => stander.contextIdentityId,
        )
        const shared = space.owner.kind === "collective" || standers.length > 1
        const soleOwner =
          !shared && space.owner.kind === "context_identity"
            ? space.owner
            : null
        const prewarm =
          Option.isNone(folderRecords) || Option.isNone(folderRuntime)
            ? Result.succeed<ReadonlyArray<SpaceDeclaration>>([])
            : yield* prewarmDeclarations({
                spaceId,
                sources: {
                  database,
                  reads: folderRecords.value,
                  files: folderRuntime.value,
                  places,
                  crypto,
                },
              }).pipe(Effect.result)
        const gatheredHere = yield* provided(
          gatherSpaceDeclarations({
            spaceId,
            rules,
            shared,
            ownerPersonId: actor.personId,
            prewarm: Result.isSuccess(prewarm) ? prewarm.success : [],
          }),
        )
        const gathered = Result.isSuccess(prewarm)
          ? gatheredHere
          : {
              ...gatheredHere,
              refusals: [
                ...gatheredHere.refusals,
                {
                  plugin: PREWARM_PLUGIN_ID,
                  message: `The Space's Folder prewarm Tasks could not be worked out, so the ones it has are kept as they are: ${prewarm.failure.message}`,
                },
              ],
            }
        const desired = yield* desiredRoots({
          declarations: gathered.declarations,
          standers,
        })
        const actorOf = (member: string | undefined): Actor =>
          member === undefined
            ? actor
            : {
                personId: member,
                principal: {
                  kind: "context_identity",
                  contextIdentityId: member,
                },
              }
        const everRooted = yield* provided(declaredRootsInSpace(spaceId))
        const existing = everRooted.filter((root) => root.settlement === null)
        const created: Array<string> = []
        const kept: Array<string> = []
        const ended: Array<string> = []
        let admittedElsewhere = 0
        const toEnd: Array<DeclaredRoot> = []
        const refusals: Array<DeclarationRefusal> = [...gathered.refusals]
        const wanted = new Map(desired.map((root) => [root.identity, root]))
        const unanswered = new Set(
          gathered.refusals.map((refusal) => refusal.plugin),
        )
        for (const root of existing) {
          const identity = rootIdentity({
            plugin: root.declaration.plugin,
            key: root.declaration.key,
            member: root.declaration.member,
          })
          const want = wanted.get(identity)
          const actsAsItsMember = yield* rootActsAsItsMember(root)
          if (
            want !== undefined &&
            actsAsItsMember &&
            declarationKeepsRoot({
              root,
              declaration: want.gathered.declaration,
            }) &&
            (yield* runsCurrentProgram(spaceId, root))
          ) {
            const followed = yield* follow({
              spaceId,
              owner: space.owner,
              soleOwner,
              rules,
              root,
              desired: want,
            }).pipe(Effect.result)
            if (followed._tag === "Failure")
              refusals.push({
                plugin: want.gathered.plugin ?? "space.json",
                message: `${want.gathered.declaration.key}: ${followed.failure.message}`,
              })
            kept.push(root.taskId)
            wanted.delete(identity)
            continue
          }
          if (
            actsAsItsMember &&
            !rules.off.some((off) =>
              sameDeclarationRef(off, taskDeclarationRef(root.declaration)),
            ) &&
            root.declaration.plugin !== undefined &&
            (unanswered.has(root.declaration.plugin) ||
              (taskReceivesChannel(root) !== undefined &&
                gathered.answered.includes(root.declaration.plugin)))
          ) {
            kept.push(root.taskId)
            continue
          }
          toEnd.push(root)
        }
        const heldRefusals = refusedForSetup.get(spaceId)
        const stillRefused = new Map<string, RefusedRoot>()
        const inputsByPerson = new Map<string, Option.Option<string>>()
        const toCreate: Array<{
          readonly want: DesiredRoot
          readonly rootActor: Actor
          readonly refusalKey: string
          readonly inputs: Option.Option<string>
        }> = []
        for (const want of wanted.values()) {
          const rootActor = actorOf(want.member)
          const refusalKey = `${want.identity}\0${want.digest}`
          const inputs =
            inputsByPerson.get(rootActor.personId) ??
            (yield* selectionInputs({
              spaceId,
              rules,
              personIds: [actor.personId, rootActor.personId],
            }))
          inputsByPerson.set(rootActor.personId, inputs)
          const held = heldRefusals?.get(refusalKey)
          if (
            held !== undefined &&
            Option.isSome(inputs) &&
            held.selectionInputs === inputs.value
          ) {
            stillRefused.set(refusalKey, held)
            refusals.push({
              plugin: want.gathered.plugin ?? "space.json",
              message: held.message,
            })
            continue
          }
          toCreate.push({ want, rootActor, refusalKey, inputs })
        }
        const rankWait = rankWaited
          ? 0
          : yield* rankWaitBefore({
              owner: space.owner,
              spaceId,
              admitting: toCreate.length,
              firstRoots: everRooted.length === 0,
            })
        for (const root of toEnd) {
          const endedHere = yield* end(
            root,
            view.value.revision.versionId,
          ).pipe(Effect.result)
          if (endedHere._tag === "Success") {
            ended.push(root.taskId)
            continue
          }
          kept.push(root.taskId)
          if (journalSeatRefusedIn(endedHere.failure)) {
            const sent = endsByRules({
              root,
              rules,
              committedAt: view.value.revision.committedAt,
            })
            if (sent)
              yield* Queue.offer(endsForHolders, {
                taskId: root.taskId,
                spaceId,
                personId: root.identity.personId,
                rulesVersionId: view.value.revision.versionId,
                rulesRevision: view.value.revision.revision,
              })
            yield* Effect.logInfo(
              sent
                ? "A declared root the Space's rules no longer declare is held by another computer, so this computer sends the end to that computer."
                : "A declared root the Space no longer declares is held by another computer, which ends it when it converges the Space.",
              {
                code: "declared_root_end_left",
                spaceId,
                taskId: root.taskId,
                sent,
              },
            )
            continue
          }
          refusals.push({
            plugin: root.declaration.plugin ?? "space.json",
            message: `${root.declaration.key}: it could not be ended here: ${messageFromUnknown(endedHere.failure)}`,
          })
        }
        for (const { want, rootActor, refusalKey, inputs } of rankWait > 0
          ? []
          : toCreate) {
          const born = yield* create({
            spaceId,
            owner: space.owner,
            soleOwner,
            actor: rootActor,
            desired: want,
            generation: everRooted.filter(
              (root) =>
                root.declaration.digest === want.digest &&
                rootIdentity({
                  plugin: root.declaration.plugin,
                  key: root.declaration.key,
                  member: root.declaration.member,
                }) === want.identity,
            ).length,
          }).pipe(Effect.result)
          if (born._tag === "Success") {
            created.push(born.success)
            continue
          }
          if (journalSeatRefusedIn(born.failure)) {
            admittedElsewhere += 1
            yield* Effect.logInfo(
              "A declared root this computer would admit is held by another computer, which admits it.",
              {
                code: "declared_root_admitted_elsewhere",
                spaceId,
                key: want.gathered.declaration.key,
              },
            )
            continue
          }
          const message = `${want.gathered.declaration.key}: ${born.failure.message}`
          refusals.push({
            plugin: want.gathered.plugin ?? "space.json",
            message,
          })
          if (
            Option.isSome(inputs) &&
            born.failure instanceof AdmitSubmissionExecutionRefusedError &&
            born.failure.code === NO_HARNESS_AND_MODEL_CONNECTED
          )
            stillRefused.set(refusalKey, {
              selectionInputs: inputs.value,
              message,
            })
        }
        if (rankWait === 0) {
          if (stillRefused.size === 0) refusedForSetup.delete(spaceId)
          else refusedForSetup.set(spaceId, stillRefused)
        }
        const offered = yield* places.declarations
        for (const root of yield* openDeclaredRoots(spaceId).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
        )) {
          const pinned = (yield* places.launchOrder(root.taskId))?.pinned
          if (pinned === null || pinned === undefined) continue
          for (const entry of taskPlaceEntries(pinned)) {
            const machine = offeredFor(offered, entry)
            if (
              machine === null ||
              !runsAsItsOwner(machine) ||
              machine.owner === null
            )
              continue
            if (
              root.declaration.member !== undefined &&
              root.declaration.member !== machine.owner.contextIdentityId
            )
              continue
            const asked = yield* askMachineApproval({
              root,
              target: {
                placeId: entry.placeId,
                owner: machine.owner,
                declaration: machine,
              },
            }).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.provideService(Crypto.Crypto, crypto),
              Effect.provideService(
                OuterInteractionRepository,
                interactionRecords,
              ),
              Effect.provideService(TaskInteractionService, interactions),
              Effect.result,
            )
            if (asked._tag === "Failure")
              refusals.push({
                plugin: root.declaration.plugin ?? "space.json",
                message: `${root.declaration.key}: the approval to run on ${entry.placeId} could not be asked: ${Predicate.isString(asked.failure.message) ? asked.failure.message : messageFromUnknown(asked.failure)}`,
              })
          }
        }
        if (created.length > 0 || kept.length > 0)
          yield* hostEvents
            .publish({
              source: SPACE_CREATED_SOURCE,
              personId: actor.personId,
              happening: spaceId,
              subject: spaceId,
              payload: users.listProviderAuth(actor.personId).pipe(
                Effect.map((connections) => ({
                  spaceId,
                  modelConnected: connections.some(
                    (connection) => connection.connected,
                  ),
                })),
              ),
            })
            .pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.provideService(Crypto.Crypto, crypto),
              Effect.provideService(IngressArrivalRepository, arrivals),
              Effect.catch((cause) =>
                Effect.logWarning(
                  "The Space-created event was not published; the Space's next convergence publishes it.",
                  { spaceId, cause },
                ),
              ),
            )
        if (
          created.length > 0 ||
          admittedElsewhere > 0 ||
          (rankWaited && kept.length > 0)
        )
          yield* spaceRootsDeclared(spaceId)
        return { created, kept, ended, refusals } satisfies SpaceConvergeOutcome
      }).pipe(
        Effect.tap((outcome) =>
          outcome.refusals.length === 0
            ? Effect.void
            : Effect.logWarning("Some declarations of the Space were refused", {
                spaceId,
                refusals: outcome.refusals,
              }),
        ),
        Effect.mapError((cause) =>
          cause instanceof SpaceConvergeError
            ? cause
            : new SpaceConvergeError({
                spaceId,
                message: "The Space's declarations could not be converged.",
                cause,
              }),
        ),
      )

    const homePins = (spaceId: string) =>
      Effect.gen(function* () {
        const space = yield* readRulesSpace(database, spaceId)
        if (isAccountSpace(space)) return
        const actor = yield* actorFor(space.owner)
        if (actor === null) return
        yield* homeSharedPins({ spaceId, personId: actor.personId }).pipe(
          Effect.provide(pinServices),
        )
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A shared Space's pinned plugins could not be homed in it yet; the next convergence tries again.",
            { spaceId, cause },
          ),
        ),
      )

    const convergedByThisRun = SpaceConverge.of({
      converge: () => Effect.succeed(nothingConverged),
      convergeHeld: () => Effect.succeed(0),
      convergeInBackground: () => Effect.void,
      endsForHolders,
    })

    const homedThenConvergedAt = (spaceId: string, rankWaited: boolean) =>
      serial.withPermit(
        spaceId,
        homePins(spaceId).pipe(
          Effect.provideService(SpaceConverge, convergedByThisRun),
          Effect.andThen(convergeOnce(spaceId, rankWaited)),
          Effect.ensuring(prewarmLookAgain(database, spaceId)),
        ),
      )

    const homedThenConverged = (spaceId: string) =>
      homedThenConvergedAt(spaceId, false)

    const afterRankDue = (spaceId: string) =>
      Effect.gen(function* () {
        for (;;) {
          const due = rankDue.get(spaceId) ?? 0
          const now = yield* Clock.currentTimeMillis
          if (due <= now) break
          yield* Effect.sleep(due - now)
        }
        rankDue.delete(spaceId)
      })

    yield* Queue.take(rankPasses).pipe(
      Effect.flatMap((spaceId) =>
        afterRankDue(spaceId).pipe(
          Effect.andThen(homedThenConvergedAt(spaceId, true)),
          Effect.tap((outcome) =>
            Effect.logInfo(
              "This computer converged the Space's declared roots after its rank wait.",
              {
                code: "declared_roots_after_rank_wait",
                spaceId,
                created: outcome.created.length,
                ended: outcome.ended.length,
              },
            ),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logError(
                  "The Space's declarations did not converge after this computer's rank wait",
                  { spaceId, cause: Cause.pretty(cause) },
                ),
          ),
          Effect.forkIn(layerScope, { startImmediately: true }),
        ),
      ),
      Effect.forever,
      Effect.forkIn(layerScope, { startImmediately: true }),
    )

    const convergeHeld = (only?: ReadonlySet<string>) =>
      Effect.gen(function* () {
        const folderPaths = yield* database.db
          .select({ spaceId: outerSpaceFolders.spaceId })
          .from(outerSpaceFolders)
          .where(
            and(
              eq(outerSpaceFolders.role, "space_folder"),
              eq(outerSpaceFolders.status, "active"),
            ),
          )
          .all()
        let converged = 0
        for (const { spaceId } of folderPaths) {
          if (only !== undefined && !only.has(spaceId)) continue
          const outcome = yield* homedThenConverged(spaceId).pipe(
            Effect.catch((cause) =>
              Effect.logError("A Space's declarations did not converge", {
                spaceId,
                cause,
              }).pipe(Effect.as(nothingConverged)),
            ),
          )
          converged += outcome.created.length + outcome.ended.length
        }
        return converged
      }).pipe(
        Effect.mapError(
          (cause) =>
            new SpaceConvergeError({
              spaceId: "",
              message: "The Spaces held on this computer could not be listed.",
              cause,
            }),
        ),
      )

    const convergeInBackground = (spaceId: string) =>
      homedThenConverged(spaceId).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logError("The Space's declarations did not converge", {
                spaceId,
                cause: Cause.pretty(cause),
              }),
        ),
        Effect.forkIn(layerScope, { startImmediately: true }),
        Effect.asVoid,
      )

    return SpaceConverge.of({
      converge: homedThenConverged,
      convergeHeld,
      convergeInBackground,
      endsForHolders,
    })
  }),
)
