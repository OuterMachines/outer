import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import { and, asc, eq, inArray, isNotNull } from "drizzle-orm"
import { outerPluginAccounts } from "#outer/database/identity-auth-schema"
import { outerModelGraphRevisions } from "#outer/database/model-graph-schema"
import { AccountSettingsReader } from "#outer/users/account-files"
import { NO_HARNESS_AND_MODEL_CONNECTED } from "#outer/task/invocation/start-refusal"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"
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
import { SPACE_WIDE_TASK_FOLDER_SCOPE } from "@outer/gate/contracts/space-folders"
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
  Result,
  Semaphore,
  type Types,
} from "effect"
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
  nothingConverged,
  SpaceConverge,
  SpaceConvergeError,
  type SpaceConvergeOutcome,
} from "#outer/spaces/space-converge-service"
import { spaceArchived } from "#outer/spaces/space-archive"
import { admitDeclaredOnManagerComputer } from "#outer/task/composition/declared-root-on-manager-computer"
import { spaceRootsDeclared } from "#outer/spaces/space-startup"
import {
  type DeclarationRefusal,
  declarationDigestInput,
  type GatheredDeclaration,
  gatherSpaceDeclarations,
  PluginDeclareHost,
} from "#outer/spaces/space-declarations"
import { SpaceRulesStore, taskRulesPin } from "#outer/spaces/space-rules"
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
import { spaceDeclarationsAuthorityRef } from "#outer/spaces/declared-root"
import { readRulesSpace } from "#outer/spaces/space-rules-read"
import { homeSharedPins } from "#outer/plugins/plugin-folders"
import {
  PREWARM_PLUGIN_ID,
  sameDeclarationRef,
  taskDeclarationRef,
} from "@outer/gate/contracts/space-declaration"
import {
  prewarmDeclarations,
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
    const places = yield* TaskPlaceAuthority
    const heads = yield* FolderHeadSeat
    const computers = yield* LocalComputerIdentity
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
    const serial = yield* Semaphore.make(1)
    const pinServices =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof homeSharedPins>>
      >()
    const managerComputerServices =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof admitDeclaredOnManagerComputer>>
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
          outwardEffects: [...(declaration.effects ?? [])],
        }
        if (declaration.goal === undefined || declaration.standing === true)
          task.standing = true
        if (declaration.instructions !== undefined)
          task.instructions = declaration.instructions
        if (declaration.reach !== undefined) task.reach = declaration.reach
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
          resourceScope: SPACE_WIDE_TASK_FOLDER_SCOPE,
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
        const onManagerComputer = yield* admitDeclaredOnManagerComputer({
          spaceId: input.spaceId,
          owner: input.owner,
          actor: input.actor.personId,
          command,
          declaration: marker,
        }).pipe(Effect.provide(managerComputerServices))
        if (Option.isSome(onManagerComputer)) return onManagerComputer.value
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
        const pinned =
          taskRulesPin(input.root) === undefined
            ? Option.some({
                declaration: declarationForMember({
                  declaration: input.desired.gathered.declaration,
                  personName: yield* memberName({
                    rulesStore,
                    member: input.desired.member,
                  }),
                }),
                rules: input.rules,
              })
            : yield* declarationInTaskRules({
                root: input.root,
                spaceId: input.spaceId,
                rulesStore,
                database,
                host: Option.some(declareHost),
              })
        if (Option.isNone(pinned)) return yield* Effect.void
        const { declaration, rules } = pinned.value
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

    const end = (root: DeclaredRoot) =>
      scheduler
        .cancelTask({
          taskId: root.taskId,
          reason: "The Space no longer declares this root.",
          commandKey: `declared-root-ended:${root.taskId}`,
        })
        .pipe(Effect.provideService(Crypto.Crypto, crypto), Effect.asVoid)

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

    const holdsFolderHead = (input: {
      readonly spaceId: string
      readonly owner: OwnerPrincipalRef
    }) =>
      Effect.gen(function* () {
        const folderPath = yield* folderOf(input.spaceId)
        if (folderPath === undefined) return false
        const decision = yield* heads
          .current({
            folderId: folderPath.folderId,
            spaceId: input.spaceId,
            ownerPrincipal: input.owner,
          })
          .pipe(Effect.option)
        if (Option.isNone(decision)) return false
        return (
          decision.value.seat.holderComputer.computerId ===
          (yield* computers.current()).computerId
        )
      })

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

    const convergeOnce = (spaceId: string) =>
      Effect.gen(function* () {
        const space = yield* readRulesSpace(database, spaceId)
        if (isAccountSpace(space)) return nothingConverged
        if (
          yield* spaceArchived(spaceId).pipe(
            Effect.provideService(SqliteGatewayDatabase, database),
          )
        )
          return nothingConverged
        if (!(yield* holdsFolderHead({ spaceId, owner: space.owner }))) {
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
          yield* end(root)
          ended.push(root.taskId)
        }
        const heldRefusals = refusedForSetup.get(spaceId)
        const stillRefused = new Map<string, RefusedRoot>()
        const inputsByPerson = new Map<string, Option.Option<string>>()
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
        if (stillRefused.size === 0) refusedForSetup.delete(spaceId)
        else refusedForSetup.set(spaceId, stillRefused)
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
        if (created.length > 0) yield* spaceRootsDeclared(spaceId)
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
    })

    const homedThenConverged = (spaceId: string) =>
      serial.withPermit(
        homePins(spaceId).pipe(
          Effect.provideService(SpaceConverge, convergedByThisRun),
          Effect.andThen(convergeOnce(spaceId)),
          Effect.ensuring(prewarmLookAgain(database, spaceId)),
        ),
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
    })
  }),
)
