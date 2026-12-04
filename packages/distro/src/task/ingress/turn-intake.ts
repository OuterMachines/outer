import { notePersonStart } from "#outer/task/triggers/schedule-pacing"
import { collectiveStanding } from "#outer/collectives/collective-standing"
import {
  COMPUTER_REMOVED,
  COMPUTER_REMOVED_MESSAGE,
  removedFromPersonHere,
} from "#outer/computers/removed-computer-starts"
import type { CollectiveContextRef } from "@outer/gate/contracts/collective-context"
import {
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  type AdmitSubmissionCommand,
  type AdmitSubmissionCreateTaskTarget,
  type AdmitSubmissionOriginEvidenceProposal,
  type AdmitSubmissionResult,
  AdmitSubmissionCommandSchema,
} from "@outer/gate/contracts/admit-submission"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type {
  TaskPlacePin,
  TaskPlaceRequest,
} from "@outer/gate/contracts/place"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import type { TaskEffects } from "@outer/gate/contracts/task-effects"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  SPACE_WIDE_TASK_FOLDER_SCOPE,
  type TaskFolderScope,
} from "@outer/gate/contracts/space-folders"
import type { TaskDependencyTarget } from "@outer/gate/contracts/task-tree"
import { TASK_CALL_KEY } from "@outer/gate/contracts/task-transcript"
import {
  type AuthoredSubmission,
  isTerminalTaskStatus,
  TASK_SCHEMA_VERSION,
  type TaskEvidenceRef,
  type TaskOrigin,
  type TaskView,
} from "@outer/gate/contracts/task"
import {
  TaskBusyRefusalCode,
  type TaskWhenBusy,
} from "@outer/gate/contracts/task-intake"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { and, eq, like } from "drizzle-orm"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  PubSub,
  Schema,
  type Types,
} from "effect"
import {
  ARRIVAL_WAIT_MILLIS,
  type ArrivalWait,
  type Arriving,
  recordsArriving,
} from "#outer/task/ingress/arriving-records"
import {
  awaitingSpace,
  openFleetChanges,
  wantRecordsNow,
} from "#outer/fleet/fleet-changes"
import { watchTableWrites } from "#outer/database/table-writes"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { PeerDial } from "#outer/fleet/peer-dial"
import { ComputerAddressExchangeState } from "#outer/computers/computer-address-exchange"
import { liveCallHarnessTrust } from "#outer/task/ingress/live-call-harness"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { carrySupersededTurns } from "#outer/task/ingress/superseded-turn-carry"
import {
  recentConversation,
  settledConversation,
} from "#outer/task/composition/forked-turns"
import {
  taskExecutorDeclares,
  type TaskForkedTurns,
} from "@outer/gate/contracts/task-execution"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { readsAsMember } from "#outer/spaces/space-standing"
import type { MemberTurn } from "@outer/gate/contracts/journal-command-kinds"
import {
  memberTurnCommandId,
  memberTurnOriginRefusal,
  memberTurnTaskId,
  relayMemberTurn,
} from "#outer/task/ingress/member-turn"
import {
  holdRestingSeatHere,
  taskDecisionRoute,
  TaskSeatUnknownHere,
} from "#outer/journal/person-command"
import {
  type TaskSeatHold,
  TaskSeatsOnDemand,
  TurnsWaitingForSeat,
} from "#outer/fleet/held-task-seats"
import { takeTaskSeatParkedHere } from "#outer/fleet/parked-seat"
import { withdrawOutboxCommand } from "#outer/journal/command-outbox"
import { pairedComputerOf } from "#outer/fleet/computer-peer-request"
import { peerGapSentence } from "#outer/fleet/peer-protocol"
import { MEMBER_CALL_REFUSAL } from "#outer/task/ingress/member-turn"
import {
  managerComputerForNewTasks,
  tasksArriveHere,
} from "#outer/task/composition/task-create-on-manager-computer"
import { TaskSeatHandoff } from "#outer/fleet/task-seat-handoff"
import {
  TYPED_BY_PERSON_KEY,
  withoutTypedByPerson,
  writtenByPerson,
} from "#outer/conversation/typed-by-person"
import {
  asReadOnlySqliteWork,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  agentWithoutPlace,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import {
  noHarnessAndModelConnected,
  taskStartRefused,
} from "#outer/task/invocation/start-refusal"
import { RuntimePackRepository } from "#outer/runtime-packs/repository"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import {
  spaceArchived,
  spaceArchivedMessage,
} from "#outer/spaces/space-archive"
import { defaultRootFor } from "#outer/spaces/default-root"
import {
  resolveSpaceAdmissionOwner,
  resolveSpaceMemberAccess,
  TaskSpaceAccess,
} from "#outer/spaces/task-space-access"
import {
  AdmitSubmissionCommandService,
  type AdmitSubmissionKeyLookup,
  AdmitSubmissionExecutionRefusedError,
  type TaskAdmissionAuthority,
} from "#outer/roots/admit-submission-command"
import {
  resolveRootInputOwner,
  SharedSpaceTaskAuthorError,
} from "#outer/roots/shared-space-visibility"
import { TaskService } from "#outer/roots/service"
import { TaskCommandService } from "#outer/task/commands/service"
import {
  TaskSelection,
  type TaskSelectionSubject,
} from "#outer/task/core/task-selection"
import { TaskSteeringRefusedError } from "#outer/task/errors"
import { taskHasLiveAttempt } from "#outer/task/triggers/task-triggers"
import { requireTaskControlAuthorPrincipal } from "#outer/task/authority/task-control-author"
import {
  inheritedTaskEnvironment,
  taskPlacePin,
} from "@outer/gate/contracts/space-places"
import {
  steeringTurnMatches,
  taskSteeredByCommand,
} from "#outer/task/ingress/person-steer-window"
import { AdmissionReceiptRepository } from "#outer/task/ingress/admission-receipts"
import {
  planAcceptedTaskAuthoringAdmission,
  recordTurnAuthorOnRoot,
} from "#outer/task/ingress/task-authoring-admission"
import { readTaskSpaceId } from "#outer/roots/root-space"
import { uploadOfPart } from "#outer/conversation/turn-attachments"
import { PairedUploadService } from "#outer/apps/paired-upload-service"
import { turnText } from "#outer/conversation/turn-text"
import type { TurnSender } from "@outer/gate/contracts/turn-from"
import { groupConversationOf } from "#outer/spaces/default-root"
import { personDisplayName } from "#outer/users/person-label"
import { OuterUsersRepository } from "#outer/users/repository"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler"
import { taskSteeringTurnId } from "#outer/task/core/task-steering-turn"
import { forgetReviewScoresInRoot } from "#outer/runtime/services/review-scores"
import { initialTaskTurn } from "#outer/task/projections/submission"
import { TaskQueryService } from "#outer/task/queries/service"
import { queueOpeningTurn } from "#outer/task/ingress/opening-turn"
import * as Crypto from "@outer/utils/crypto"

export class TurnIntakeError extends Schema.TaggedError<TurnIntakeError>()(
  "TurnIntakeError",
  {
    code: Schema.Literals([
      "refused",
      "conflict",
      "failed",
      "setup_not_finished",
      "peer_protocol_mismatch",
      TaskBusyRefusalCode,
      COMPUTER_REMOVED,
    ]),
    message: Schema.String,
    committedTaskId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown),
  },
) {}

class SpaceRootMissing extends Data.TaggedError("SpaceRootMissing")<{
  readonly wait: ArrivalWait
  readonly error: TurnIntakeError
  readonly holderUnreached?: true
  readonly setupOf?: TaskSelectionSubject
}> {}

class RootUnreadable extends Data.TaggedError("RootUnreadable")<{
  readonly error: TurnIntakeError
}> {}

const ARRIVAL_SETTLE_MILLIS = 150

function stillArriving(missing: SpaceRootMissing, arriving: Arriving) {
  return new TurnIntakeError({
    code: missing.error.code,
    message:
      missing.holderUnreached === true
        ? "This computer cannot reach the computer that holds this conversation yet, so this message was not sent. Send it again in a moment."
        : missing.wait.kind === "main"
          ? `This computer was just paired with ${arriving.computer} and is still receiving your Spaces from it, so this message was not sent. Send it again in a moment.`
          : `This computer is still receiving this Space from ${arriving.computer}, so this message was not sent. Send it again in a moment.`,
  })
}

const CallCarriesTurns = 12

const busy = (taskId: string) =>
  new TurnIntakeError({
    code: TaskBusyRefusalCode,
    message: `Task ${taskId} is running an Attempt, so the message was refused and nothing was recorded.`,
  })

const closedToTurns = (closed: {
  readonly rootId: string
  readonly outcome: string
}) =>
  new TurnIntakeError({
    code: "refused",
    message: `root Task ${closed.rootId} closed as ${closed.outcome} and takes no new turn.`,
  })

const refused = (message: string, cause?: unknown) =>
  new TurnIntakeError({
    code: "refused",
    message,
    ...(cause === undefined ? {} : { cause }),
  })

const failed = (message: string, cause?: unknown) =>
  new TurnIntakeError({
    code: "failed",
    message,
    ...(cause === undefined ? {} : { cause }),
  })

export type TurnRoot =
  | { readonly kind: "main" }
  | { readonly kind: "space"; readonly spaceId: string }
  | {
      readonly kind: "task"
      readonly taskId: string
      readonly lineage?: {
        readonly taskId: string
        readonly relation: "branch" | "continuation"
      }
    }
  | {
      readonly kind: "new_root"
      readonly spaceId: string
      readonly dependsOn?: ReadonlyArray<TaskDependencyTarget>
      readonly rootMetadata?: AdmitSubmissionCreateTaskTarget["metadata"]
    }

export type TurnIntakeInput = {
  readonly key: string
  readonly author: ContextIdentityRef
  readonly authority?: TaskAdmissionAuthority
  readonly to: TurnRoot
  readonly origin: {
    readonly kind: TaskOrigin["kind"]
    readonly source: string
    readonly metadata?: AdmitSubmissionCommand["origin"]["metadata"]
  }
  readonly sentBy: "person" | "runtime"
  readonly submission: AuthoredSubmission
  readonly requestedAt: string
  readonly start: { readonly kind: "agent" } | { readonly kind: "none" }
  readonly title?: string
  readonly executionSelection?: ExecutionSelectionTuple
  readonly call?: true
  readonly place?: TaskPlaceRequest
  readonly evidenceRefs?: ReadonlyArray<TaskEvidenceRef>
  readonly taskMetadata?: AdmitSubmissionCommand["task"]["metadata"]
  readonly originEvidence?: AdmitSubmissionOriginEvidenceProposal
  readonly whenBusy?: TaskWhenBusy
  readonly taskId?: string
}

export type TurnIntakeOutcome = {
  readonly kind: "task_created" | "task_steered"
  readonly spaceId: string
  readonly spaceSlug: string
  readonly rootId: string
  readonly taskId: string
  readonly originEvidenceRef: TaskEvidenceRef | null
  readonly admittedAt: string
  readonly replayed: boolean
}

type Space = { readonly id: string; readonly slug: string }

const CALL_TITLE_NUMBER = /^Call .+ #(\d+)$/u

type MemberSpace = {
  readonly spaceId: string
  readonly addressed: Option.Option<TaskView>
  readonly member?: true
}

type ClosedRoot = {
  readonly rootId: string
  readonly outcome: string
}

type Inherited = {
  readonly place: TaskPlacePin | undefined
  readonly outwardEffects: TaskEffects | undefined
}

type Destination =
  | {
      readonly kind: "root"
      readonly space: Space
      readonly rootId: string
      readonly tenancy: OwnerPrincipalRef
      readonly authority: TaskAdmissionAuthority | undefined
      readonly resourceScope: TaskFolderScope
      readonly scopeRevisionId: string
      readonly node?: TaskView
      readonly lineage?: {
        readonly task: TaskView
        readonly relation: "branch" | "continuation"
      }
      readonly follows?: ReadonlyArray<ClosedRoot>
    }
  | {
      readonly kind: "new_root"
      readonly space: Space
      readonly tenancy: OwnerPrincipalRef
      readonly authority: TaskAdmissionAuthority | undefined
      readonly continues?: ClosedRoot
      readonly follows?: ReadonlyArray<ClosedRoot>
    }

type RootDestination = Extract<Destination, { readonly kind: "root" }>

type TurnChoices = Pick<
  TurnIntakeInput,
  "executionSelection" | "call" | "place" | "whenBusy"
>

export function turnChoices(source: {
  readonly [Key in keyof TurnChoices]?: TurnChoices[Key] | undefined
}) {
  const choices: Types.Mutable<TurnChoices> = {}
  if (source.executionSelection !== undefined)
    choices.executionSelection = source.executionSelection
  if (source.call !== undefined) choices.call = source.call
  if (source.place !== undefined) choices.place = source.place
  if (source.whenBusy !== undefined) choices.whenBusy = source.whenBusy
  return choices
}

export function turnSteerCommandKey(key: string) {
  return `turn:${key}`
}

function followsUp(input: TurnIntakeInput) {
  return (
    input.sentBy === "person" &&
    input.to.kind === "task" &&
    input.to.lineage === undefined &&
    input.start.kind === "agent" &&
    input.call !== true
  )
}

function personSender(
  input: TurnIntakeInput,
  name: string | undefined,
): TurnSender {
  return {
    kind: "person",
    personId: input.author.contextIdentityId,
    ...(name === undefined ? {} : { name }),
  }
}

function taskOrigin(input: TurnIntakeInput, spaceId: string): TaskOrigin {
  const metadata: Types.Mutable<NonNullable<TaskOrigin["metadata"]>> = {
    ...withoutTypedByPerson(
      input.origin.metadata === undefined
        ? undefined
        : { ...input.origin.metadata },
    ),
    idempotencyKey: input.key,
  }
  if (writtenByPerson(input)) metadata[TYPED_BY_PERSON_KEY] = true
  return {
    kind: input.origin.kind,
    personId: input.author.contextIdentityId,
    spaceId,
    source: input.origin.source,
    occurredAt: input.requestedAt,
    metadata,
  }
}

function originEvidence(input: TurnIntakeInput) {
  const proposal: AdmitSubmissionOriginEvidenceProposal =
    input.originEvidence ?? {
      kind: "fact",
      source:
        input.origin.kind === "user"
          ? {
              kind: input.origin.kind,
              label: `accepted ${input.origin.kind} turn`,
            }
          : input.origin.kind === "system"
            ? { kind: "system", label: "accepted system turn" }
            : { kind: "external", label: `accepted ${input.origin.kind} turn` },
      summary: "Accepted turn.",
      visibility: "task",
    }
  return {
    ...proposal,
    metadata: {
      ...proposal.metadata,
      idempotencyKey: input.key,
      ...(input.evidenceRefs?.length ? { citations: input.evidenceRefs } : {}),
    },
  }
}

export class TurnIntake extends Context.Service<
  TurnIntake,
  {
    readonly submit: (
      input: TurnIntakeInput,
    ) => Effect.Effect<TurnIntakeOutcome, TurnIntakeError>
    readonly admitted: (
      input: Pick<TurnIntakeInput, "key" | "author" | "authority" | "to">,
    ) => Effect.Effect<Option.Option<TurnIntakeOutcome>, TurnIntakeError>
  }
>()("@outer/distro/TurnIntake") {}

export const turnIntakeLayer = Layer.effect(
  TurnIntake,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const sqlite = yield* SqliteGatewayDatabase
    const localComputer = yield* LocalComputerIdentity
    const conversations = yield* ConversationReader
    const accepts = yield* AdmitSubmissionCommandService
    const addresses = yield* AdmissionReceiptRepository
    const spaceRepository = yield* SpaceRepository
    const rulesStore = yield* SpaceRulesStore
    const mounts = yield* SpaceMountRepository
    const queries = yield* TaskQueryService
    const taskTrees = yield* TaskService
    const taskSpaces = yield* TaskSpaceAccess
    const places = yield* TaskPlaceAuthority
    const scheduler = yield* AttemptSchedulerService
    const commands = yield* TaskCommandService
    const selection = yield* Effect.serviceOption(TaskSelection)
    const supply = yield* Effect.serviceOption(RuntimePackRepository)
    const uploads = yield* PairedUploadService
    const scheduling =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof scheduler.accept>>
      >()
    const pluginSources =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof liveCallHarnessTrust>>
      >()
    const relaying =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof relayMemberTurn>>
      >()
    const seatsOnDemand = yield* Effect.serviceOption(TaskSeatsOnDemand)
    const seatHandoff = yield* TaskSeatHandoff
    const turnsWaitingForSeat = yield* Effect.serviceOption(TurnsWaitingForSeat)
    const pairings = yield* Effect.serviceOption(OuterComputerPairingRepository)

    const database = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.provideService(SqliteGatewayDatabase, sqlite),
        Effect.provideService(SpaceRepository, spaceRepository),
        Effect.provideService(Crypto.Crypto, crypto),
      )

    const users = yield* Effect.serviceOption(OuterUsersRepository)

    const speakerOf = (input: {
      readonly turn: TurnIntakeInput
      readonly node: TaskView
    }) =>
      Effect.gen(function* () {
        if (
          input.turn.sentBy !== "person" ||
          input.node.taskId !== input.node.rootRef.taskId ||
          Option.isNone(yield* groupConversationOf(input.node.taskId))
        )
          return undefined
        const personId = input.turn.author.contextIdentityId
        const named = yield* personDisplayName(personId).pipe(
          Effect.provideService(SpaceRulesStore, rulesStore),
          Option.isSome(users)
            ? Effect.provideService(OuterUsersRepository, users.value)
            : (effect) => effect,
        )
        return Option.getOrElse(named, () => personId)
      }).pipe(
        database,
        Effect.mapError((cause) =>
          failed(
            `Who wrote the message to Task ${input.node.taskId} is unreadable.`,
            cause,
          ),
        ),
      )

    const committed = <A, E, R>(commit: Effect.Effect<A, E, R>) =>
      Option.isSome(supply)
        ? withSqliteTransaction(commit, sqlite, supply.value.withSupplyMutation)
        : withSqliteTransaction(commit, sqlite)

    const memberAuthority = (input: {
      readonly author: ContextIdentityRef
      readonly personId: string
      readonly owner: OwnerPrincipalRef
      readonly spaceId: string
    }) =>
      ownerPrincipalRefsEqual(input.owner, input.author)
        ? Effect.succeed<TaskAdmissionAuthority>({
            ownerPrincipal: input.author,
            actingPrincipal: input.author,
            source: "local_auth_context",
            authorityRef: `person:${input.personId}`,
          })
        : input.owner.kind === "collective"
          ? collectiveAuthority({ ...input, owner: input.owner })
          : resolveSpaceMemberAccess({
              spaceId: input.spaceId,
              principal: input.author,
            }).pipe(
              database,
              Effect.map(
                (membership): TaskAdmissionAuthority => ({
                  ownerPrincipal: input.owner,
                  actingPrincipal: input.author,
                  source: "space_membership",
                  authorityRef: `space-membership:${membership.membershipId}:${membership.revision}`,
                  metadata: {
                    membershipId: membership.membershipId,
                    membershipRevision: membership.revision,
                  },
                }),
              ),
              Effect.mapError((cause) => refused(cause.message, cause)),
            )

    const collectiveAuthority = (input: {
      readonly author: ContextIdentityRef
      readonly owner: CollectiveContextRef
    }) =>
      collectiveStanding(sqlite, {
        collectiveContextId: input.owner.collectiveContextId,
        contextIdentityId: input.author.contextIdentityId,
      }).pipe(
        Effect.mapError((cause) =>
          failed("The collective's people are unreadable.", cause),
        ),
        Effect.flatMap((standing) =>
          standing === null
            ? Effect.fail(
                refused(
                  "A turn reaches a collective's Space only from one of its people.",
                ),
              )
            : Effect.succeed<TaskAdmissionAuthority>({
                ownerPrincipal: input.owner,
                actingPrincipal: input.author,
                source: "collective_authority",
                authorityRef: standing.membershipId,
              }),
        ),
      )

    const spaceOf = (spaceId: string, author: ContextIdentityRef) =>
      resolveSpaceAdmissionOwner({ spaceId, principal: author }).pipe(
        database,
        Effect.mapError((cause) =>
          refused(
            "A turn reaches only the author's own Space or a Space they are a member of.",
            cause,
          ),
        ),
      )

    const newRootIn = (
      input: Pick<TurnIntakeInput, "author" | "authority">,
      spaceId: string,
    ) =>
      Effect.gen(function* () {
        const author = input.author
        const admission = yield* spaceOf(spaceId, author)
        const tenancy = input.authority?.ownerPrincipal ?? admission.spaceOwner
        return {
          kind: "new_root",
          space: { id: admission.spaceId, slug: admission.spaceSlug },
          tenancy,
          authority:
            input.authority ??
            (ownerPrincipalRefsEqual(tenancy, author)
              ? undefined
              : yield* memberAuthority({
                  author,
                  personId: author.contextIdentityId,
                  owner: tenancy,
                  spaceId: admission.spaceId,
                })),
        } satisfies Destination
      })

    const continuing = (
      input: Pick<TurnIntakeInput, "author" | "authority" | "to">,
      closed: ClosedRoot,
      spaceId: string,
    ) =>
      Effect.gen(function* () {
        const newest = (yield* queries
          .listContinuingRootIds({
            rootId: closed.rootId,
            identity: {
              personId: input.author.contextIdentityId,
              spaceId,
            },
          })
          .pipe(
            Effect.mapError((cause) =>
              failed(
                "The Tasks that continue the closed Task are unreadable.",
                cause,
              ),
            ),
          )).at(-1)
        if (newest === undefined)
          return {
            ...(yield* newRootIn(input, spaceId)),
            continues: closed,
            follows: [closed],
          } satisfies Destination
        const onward = yield* destination({
          ...input,
          to: { kind: "task", taskId: newest },
        })
        return { ...onward, follows: [closed, ...(onward.follows ?? [])] }
      })

    const ranOnCallHarness = (
      task: Pick<TaskView, "executionSelection" | "spaceRef">,
      personId: string,
    ) =>
      Effect.gen(function* () {
        const selection = task.executionSelection.selection
        if (selection === undefined) return false
        const trust = yield* liveCallHarnessTrust({
          personId,
          spaceId: task.spaceRef.spaceId,
          processorId: selection.processorId,
        })
        return trust !== undefined
      }).pipe(
        Effect.provide(pluginSources),
        Effect.mapError((cause) =>
          failed("The Space's harnesses are unreadable.", cause),
        ),
      )

    const childTurn = (
      input: Pick<TurnIntakeInput, "author" | "authority" | "to">,
      task: TaskView,
    ): Effect.Effect<Destination, TurnIntakeError> =>
      Effect.gen(function* () {
        if (task.origin === null)
          return yield* refused(`Task ${task.taskId} has no origin.`)
        yield* requireTaskControlAuthorPrincipal({
          task: { ...task, origin: task.origin },
          caller: input.author,
          operation: "steer",
          tenancyOwner: null,
        }).pipe(
          database,
          Effect.mapError((cause) => refused(cause.message, cause)),
        )
        const callEnded =
          (task.status === "done" || task.status === "stopped") &&
          (yield* ranOnCallHarness(task, input.author.contextIdentityId))
        if (!isTerminalTaskStatus(task.status) && !callEnded) {
          const root = yield* destination({
            ...input,
            to: { kind: "task", taskId: task.rootRef.taskId },
          })
          if (root.kind !== "root")
            return yield* refused(
              `root Task ${task.rootRef.taskId} is closed, so Task ${task.taskId} inside it takes no new turn.`,
            )
          return { ...root, node: task } satisfies Destination
        }
        return yield* continuing(
          input,
          {
            rootId: task.taskId,
            outcome: task.settlement?.terminalOutcome?.kind ?? task.status,
          },
          task.spaceRef.spaceId,
        )
      })

    const spaceRootOf = (
      input: Pick<TurnIntakeInput, "author" | "authority" | "to">,
    ): Effect.Effect<
      { readonly rootId: string; readonly spaceId: string },
      TurnIntakeError | SpaceRootMissing
    > =>
      Effect.gen(function* () {
        const author = input.author
        const to = input.to
        if (to.kind !== "main" && to.kind !== "space")
          return yield* refused(
            "Only a turn to Main or a Space has a default root.",
          )
        const spaceId = yield* Effect.gen(function* () {
          const held = yield* mounts
            .loadPersonalRoot(author.contextIdentityId)
            .pipe(
              Effect.map(Option.some),
              Effect.catchIf(
                (cause) => cause.code === "not_found",
                () => Effect.succeed(Option.none()),
              ),
            )
          if (Option.isNone(held)) {
            if (to.kind === "space") return to.spaceId
            return yield* new SpaceRootMissing({
              wait: { kind: "main" },
              error: new TurnIntakeError({
                code: "setup_not_finished",
                message:
                  "Setup is not finished: onboarding has not designated Main, so a request addressed to nowhere has no Space to go to.",
              }),
            })
          }
          const root = held.value
          if (
            to.kind === "main" ||
            to.spaceId === root.rootRef.rootSpaceRef.spaceId
          )
            return root.rootRef.rootSpaceRef.spaceId
          const mount = (yield* mounts.listViewerMounts(author)).find(
            (candidate) => candidate.mount.spaceRef.spaceId === to.spaceId,
          )
          if (mount === undefined)
            return yield* new SpaceRootMissing({
              wait: { kind: "space", spaceId: to.spaceId },
              error: refused(
                `Space ${to.spaceId} is not mounted in the author's tree.`,
              ),
            })
          return mount.mount.spaceRef.spaceId
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof TurnIntakeError ||
            cause instanceof SpaceRootMissing
              ? cause
              : refused("The author's mount tree is unreadable.", cause),
          ),
        )
        const admission = yield* spaceOf(spaceId, author).pipe(
          Effect.mapError(
            (error) =>
              new SpaceRootMissing({
                wait: { kind: "space", spaceId },
                error,
              }),
          ),
        )
        const root = yield* defaultRootFor({
          spaceId,
          viewer: author.contextIdentityId,
        }).pipe(
          Effect.provideService(SpaceRulesStore, rulesStore),
          database,
          Effect.mapError((cause) =>
            refused("The Space's default root is unreadable.", cause),
          ),
        )
        if (Option.isNone(root))
          return yield* new SpaceRootMissing({
            wait: { kind: "space", spaceId },
            error: refused(
              `no_default_root: Space ${spaceId} has no default root to take this message. Turn on a plugin that declares one, such as Coordinator, or declare one in .outer/space.json.`,
            ),
            setupOf: {
              spaceId,
              personId: author.contextIdentityId,
              ownerPrincipal: admission.spaceOwner,
            },
          })
        return { rootId: root.value.taskId, spaceId }
      })

    const missingRootRefusal = (missing: SpaceRootMissing) =>
      missing.setupOf === undefined || Option.isNone(selection)
        ? Effect.succeed(missing.error)
        : selection.value
            .needsSetup(missing.setupOf)
            .pipe(
              Effect.map((needsSetup) =>
                needsSetup
                  ? refused(noHarnessAndModelConnected().message)
                  : missing.error,
              ),
            )

    const destination = (
      input: Pick<TurnIntakeInput, "author" | "authority" | "to">,
    ): Effect.Effect<Destination, TurnIntakeError> =>
      readableDestination(input).pipe(
        Effect.catchTag("RootUnreadable", (unreadable) =>
          Effect.fail(unreadable.error),
        ),
      )

    const readableDestination = (
      input: Pick<TurnIntakeInput, "author" | "authority" | "to">,
    ): Effect.Effect<Destination, TurnIntakeError | RootUnreadable> =>
      Effect.gen(function* () {
        const author = input.author
        const to = input.to
        if (to.kind === "main" || to.kind === "space") {
          const { rootId } = yield* spaceRootOf(input).pipe(
            Effect.catchTag("SpaceRootMissing", (missing) =>
              missingRootRefusal(missing).pipe(Effect.flatMap(Effect.fail)),
            ),
          )
          return yield* readableDestination({
            ...input,
            to: { kind: "task", taskId: rootId },
          })
        }
        if (to.kind === "new_root") return yield* newRootIn(input, to.spaceId)
        const addressed =
          to.lineage === undefined
            ? Option.getOrUndefined(yield* queries.getTask(to.taskId))
            : undefined
        if (
          addressed !== undefined &&
          addressed.rootRef.taskId !== addressed.taskId
        )
          return yield* childTurn(input, addressed)
        const lineageTask =
          to.lineage === undefined
            ? undefined
            : Option.getOrUndefined(yield* queries.getTask(to.lineage.taskId))
        if (to.lineage !== undefined && lineageTask === undefined)
          return yield* refused(
            `Task ${to.lineage.taskId} is not held on this computer.`,
          )
        const rootOwner = yield* resolveRootInputOwner({
          rootId: to.taskId,
          viewer: author,
          personId: input.author.contextIdentityId,
          ...(lineageTask === undefined
            ? {}
            : {
                continuedTask: Effect.succeed(lineageTask),
                continuedTaskOperation: "steer" as const,
              }),
        }).pipe(
          database,
          Effect.mapError((cause) =>
            cause instanceof SharedSpaceTaskAuthorError
              ? refused(cause.message, cause)
              : refused(
                  "The root Task's tenancy could not be resolved.",
                  cause,
                ),
          ),
        )
        const rootHead = yield* taskTrees
          .getRootClosureForOwner({
            rootId: to.taskId,
            ownerPrincipal: rootOwner,
          })
          .pipe(
            Effect.mapError((cause) =>
              refused("The root Task could not be read.", cause),
            ),
          )
        if (Option.isNone(rootHead))
          return yield* refused(
            `root Task ${to.taskId} is outside the author's reach.`,
          )
        const closure = rootHead.value.closed
        if (closure !== null && to.lineage !== undefined)
          return yield* closedToTurns({
            rootId: to.taskId,
            outcome: closure.outcome,
          })
        const space = yield* taskSpaces
          .resolve({ rootId: to.taskId, principal: author })
          .pipe(
            Effect.mapError((cause) =>
              refused(
                "The turn needs current access to its root Task's Space.",
                cause,
              ),
            ),
          )
        if (closure !== null)
          return yield* continuing(
            input,
            { rootId: to.taskId, outcome: closure.outcome },
            space.id,
          )
        if (
          lineageTask !== undefined &&
          (lineageTask.rootRef.taskId !== to.taskId ||
            lineageTask.identity.spaceId !== space.id)
        )
          return yield* refused(
            "A continued Task must belong to the turn's own root Task.",
          )
        if (lineageTask !== undefined && to.lineage?.relation === "branch")
          yield* requireTaskControlAuthorPrincipal({
            task: lineageTask,
            caller: author,
            operation: "steer",
            tenancyOwner: null,
          }).pipe(
            database,
            Effect.mapError((cause) => refused(cause.message, cause)),
          )
        const tenancy = (yield* taskTrees
          .requireRootOwnerBinding(to.taskId)
          .pipe(
            Effect.mapError((cause) =>
              refused("The root Task's tenancy could not be resolved.", cause),
            ),
          )).ownerPrincipal
        const scope = yield* taskTrees
          .requireFolderScopeRevision(to.taskId)
          .pipe(
            Effect.mapError((cause) =>
              failed("The root Task's Folder scope is unreadable.", cause),
            ),
          )
        const rooted: Types.Mutable<RootDestination> = {
          kind: "root",
          space: { id: space.id, slug: space.slug },
          rootId: to.taskId,
          tenancy,
          authority:
            input.authority ??
            (ownerPrincipalRefsEqual(tenancy, author)
              ? undefined
              : yield* memberAuthority({
                  author,
                  personId: input.author.contextIdentityId,
                  owner: tenancy,
                  spaceId: space.id,
                })),
          resourceScope: scope.scope,
          scopeRevisionId: scope.revisionId,
        }
        if (addressed !== undefined) rooted.node = addressed
        if (lineageTask !== undefined && to.lineage !== undefined)
          rooted.lineage = { task: lineageTask, relation: to.lineage.relation }
        return rooted
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TurnIntakeError || cause instanceof RootUnreadable
            ? cause
            : new RootUnreadable({
                error: refused("The turn's root could not be resolved.", cause),
              }),
        ),
      )

    const arrivedDestination = (
      input: TurnIntakeInput,
    ): Effect.Effect<Destination, TurnIntakeError> => {
      const to = input.to
      if (
        (to.kind !== "main" && to.kind !== "space") ||
        Option.isNone(pairings)
      )
        return destination(input)
      const paired = pairings.value
      return Effect.scoped(
        Effect.gen(function* () {
          const heard = yield* PubSub.subscribe(yield* openFleetChanges(sqlite))
          const written = yield* watchTableWrites(sqlite, "any")
          const deadline =
            (yield* Clock.currentTimeMillis) + ARRIVAL_WAIT_MILLIS
          const asked = new Set<string>()
          const awaited = new Set<string>()
          for (;;) {
            const found = yield* spaceRootOf(input).pipe(
              Effect.flatMap((root) =>
                Effect.all([
                  taskDecisionRoute({
                    taskId: root.rootId,
                    spaceId: root.spaceId,
                  }).pipe(Effect.provide(relaying)),
                  paired.listActivePairedComputers({
                    personId: input.author.contextIdentityId,
                  }),
                  PeerDial,
                  ComputerAddressExchangeState,
                ]).pipe(
                  Effect.map(([route, pairs, dial, addresses]) =>
                    route.kind === "remote"
                      ? pairs.some(
                          (pair) =>
                            pair.revokedAt === null &&
                            pair.peer.computerId ===
                              route.computer.computerId &&
                            dial.known(pair) &&
                            !addresses.unrecognizedBy.has(pair.pairId),
                        )
                      : route.held,
                  ),
                  Effect.orElseSucceed(() => true),
                  Effect.map((seated) => ({
                    kind: "root" as const,
                    ...root,
                    seated,
                  })),
                ),
              ),
              asReadOnlySqliteWork,
              Effect.catchTag("SpaceRootMissing", (missing) =>
                Effect.succeed({ kind: "missing" as const, missing }),
              ),
            )
            const routed = () =>
              found.kind === "root"
                ? destination({
                    ...input,
                    to: { kind: "task", taskId: found.rootId },
                  })
                : missingRootRefusal(found.missing).pipe(
                    Effect.flatMap(Effect.fail),
                  )
            const unreadable =
              found.kind === "root" && found.seated
                ? yield* readableDestination({
                    ...input,
                    to: { kind: "task", taskId: found.rootId },
                  }).pipe(
                    Effect.map((target) => ({
                      kind: "reached" as const,
                      target,
                    })),
                    Effect.catchTag("RootUnreadable", (cause) =>
                      Effect.succeed({
                        kind: "unreadable" as const,
                        error: cause.error,
                      }),
                    ),
                  )
                : undefined
            if (unreadable?.kind === "reached") return unreadable.target
            const missing =
              found.kind === "missing"
                ? found.missing
                : unreadable === undefined
                  ? new SpaceRootMissing({
                      wait: { kind: "space", spaceId: found.spaceId },
                      error: refused(
                        `Task ${found.rootId} is held by a computer this one cannot reach yet.`,
                      ),
                      holderUnreached: true,
                    })
                  : new SpaceRootMissing({
                      wait: { kind: "space", spaceId: found.spaceId },
                      error: unreadable.error,
                    })
            const rulesHere =
              missing.wait.kind === "main"
                ? false
                : yield* rulesStore.current(missing.wait.spaceId).pipe(
                    Effect.as(true),
                    Effect.orElseSucceed(() => false),
                  )
            const arriving = yield* recordsArriving({
              personId: input.author.contextIdentityId,
              wait: missing.wait,
              rulesHere,
              rootSeatMissing: found.kind === "root",
            }).pipe(
              Effect.provideService(OuterComputerPairingRepository, paired),
              database,
              asReadOnlySqliteWork,
              Effect.orElseSucceed(() => Option.none<Arriving>()),
            )
            if (Option.isNone(arriving))
              return yield* unreadable === undefined
                ? routed()
                : Effect.fail(unreadable.error)
            if (
              missing.wait.kind === "space" &&
              !awaited.has(missing.wait.spaceId)
            ) {
              awaited.add(missing.wait.spaceId)
              yield* awaitingSpace(sqlite, missing.wait.spaceId)
            }
            const now = yield* Clock.currentTimeMillis
            if (now >= deadline)
              return yield* stillArriving(missing, arriving.value)
            const fresh = [
              ...arriving.value.roots,
              ...(found.kind === "root" ? [found.rootId] : []),
            ].filter((rootId) => !asked.has(rootId))
            for (const rootId of fresh) asked.add(rootId)
            if (missing.wait.kind === "space" && fresh.length > 0)
              yield* wantRecordsNow(sqlite, missing.wait.spaceId, fresh)
            yield* Effect.raceFirst(
              PubSub.take(heard),
              written.wait(Number.POSITIVE_INFINITY),
            ).pipe(
              Effect.timeoutOption(
                Math.max(0, Math.min(arriving.value.lapsesAt, deadline) - now),
              ),
            )
            yield* Effect.sleep(ARRIVAL_SETTLE_MILLIS)
            yield* PubSub.takeUpTo(heard, yield* PubSub.remaining(heard))
          }
        }),
      )
    }

    const tenancyOf = (target: Destination) => target.tenancy

    const keyLookup = (
      input: Pick<TurnIntakeInput, "key" | "author">,
      target: Destination,
    ) =>
      accepts
        .lookupCommandKey({
          ownerPrincipal: tenancyOf(target),
          identity: {
            personId: input.author.contextIdentityId,
            spaceId: target.space.id,
          },
          idempotencyKey: input.key,
          actingPersonId: input.author.contextIdentityId,
        })
        .pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError((cause) =>
            failed("The turn's admission lookup failed.", cause),
          ),
        )

    const replay = (
      input: Pick<TurnIntakeInput, "key" | "author"> & {
        readonly submission?: AuthoredSubmission
      },
      target: Destination,
      looked?: AdmitSubmissionKeyLookup,
    ) =>
      Effect.gen(function* () {
        const state = (looked ?? (yield* keyLookup(input, target))).here
        if (Option.isNone(state)) return Option.none<TurnIntakeOutcome>()
        const result = state.value.result
        const task = yield* queries
          .getTask(result.taskRef.taskId)
          .pipe(
            Effect.mapError((cause) =>
              failed("The admitted turn's Task is unreadable.", cause),
            ),
          )
        const opening = Option.isSome(task)
          ? initialTaskTurn(task.value)
          : undefined
        if (
          input.submission !== undefined &&
          opening !== undefined &&
          canonicalJson(opening.submission) !== canonicalJson(input.submission)
        )
          return yield* new TurnIntakeError({
            code: "conflict",
            message:
              "This idempotency key already carried a different message.",
          })
        return Option.some<TurnIntakeOutcome>({
          kind: "task_created",
          spaceId: target.space.id,
          spaceSlug: target.space.slug,
          rootId: result.rootRef.taskId,
          taskId: result.taskRef.taskId,
          originEvidenceRef: result.originEvidenceRef,
          admittedAt: result.acceptedAt,
          replayed: true,
        })
      })

    const steered = (input: {
      readonly turn: TurnIntakeInput
      readonly target: Destination
      readonly task: TaskView
      readonly replayed: boolean
    }): TurnIntakeOutcome => ({
      kind: "task_steered",
      spaceId: input.target.space.id,
      spaceSlug: input.target.space.slug,
      rootId: input.task.rootRef.taskId,
      taskId: input.task.taskId,
      originEvidenceRef: null,
      admittedAt: input.turn.requestedAt,
      replayed: input.replayed,
    })

    type Route =
      | { readonly kind: "birth" }
      | { readonly kind: "turn"; readonly node: TaskView }

    const route = (input: TurnIntakeInput, target: Destination) =>
      Effect.gen(function* () {
        if (
          target.kind !== "root" ||
          target.lineage !== undefined ||
          (input.start.kind !== "agent" && input.start.kind !== "none")
        )
          return { kind: "birth" } satisfies Route
        if (target.node !== undefined)
          return { kind: "turn", node: target.node } satisfies Route
        const node = yield* queries
          .getTask(target.rootId)
          .pipe(
            Effect.mapError((cause) =>
              failed(
                "The root the message is addressed to is unreadable.",
                cause,
              ),
            ),
          )
        if (Option.isNone(node)) return { kind: "birth" } satisfies Route
        return { kind: "turn", node: node.value } satisfies Route
      })

    const authorTurnOnRoot = (input: {
      readonly turn: TurnIntakeInput
      readonly target: Destination
      readonly node: TaskView
      readonly commandKey: string
    }) =>
      recordTurnAuthorOnRoot({
        task: input.node,
        commandKey: input.commandKey,
        submissionKey: input.turn.key,
        author: input.target.authority?.actingPrincipal ?? input.turn.author,
      }).pipe(
        Effect.provideService(ConversationReader, conversations),
        Effect.provideService(AdmissionReceiptRepository, addresses),
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError((cause) => failed(cause.message, cause)),
      )

    const recordTurnOn = (input: {
      readonly turn: TurnIntakeInput
      readonly target: Destination
      readonly node: TaskView
      readonly commandKey: string
    }) =>
      Effect.gen(function* () {
        const turnId = yield* taskSteeringTurnId({
          taskId: input.node.taskId,
          commandKey: input.commandKey,
        }).pipe(Effect.provideService(Crypto.Crypto, crypto))
        const prior = input.node.content.turns.find(
          (turn) => turn.turnId === turnId,
        )
        if (
          prior === undefined &&
          input.turn.whenBusy === "reject" &&
          taskHasLiveAttempt(input.node)
        )
          return yield* busy(input.node.taskId)
        if (
          prior !== undefined &&
          canonicalJson(prior.submission) !==
            canonicalJson(input.turn.submission)
        )
          return yield* new TurnIntakeError({
            code: "conflict",
            message:
              "This idempotency key already carried a different message.",
          })
        const speaker =
          prior === undefined ? yield* speakerOf(input) : undefined
        if (prior === undefined)
          yield* commands
            .appendTurn({
              schemaVersion: TASK_SCHEMA_VERSION,
              taskId: input.node.taskId,
              turnId,
              from: personSender(input.turn, speaker),
              origin: taskOrigin(input.turn, input.target.space.id),
              submission: input.turn.submission,
              evidenceRefs: [...(input.turn.evidenceRefs ?? [])],
            })
            .pipe(
              Effect.mapError((cause) =>
                failed(
                  `Task ${input.node.taskId} did not record the message as a turn.`,
                  cause,
                ),
              ),
            )
        yield* authorTurnOnRoot(input)
        return steered({
          turn: input.turn,
          target: input.target,
          task: input.node,
          replayed: prior !== undefined,
        })
      })

    const turnOn = (input: {
      readonly turn: TurnIntakeInput
      readonly target: Destination
      readonly node: TaskView
    }) =>
      Effect.gen(function* () {
        const commandKey = turnSteerCommandKey(input.turn.key)
        const text = turnText(input.turn.submission).trim()
        if (input.turn.start.kind === "none")
          return yield* recordTurnOn({ ...input, commandKey })
        const recorded = taskSteeredByCommand([input.node], commandKey)
        if (
          Option.isSome(recorded) &&
          !steeringTurnMatches(
            recorded.value,
            commandKey,
            input.turn.submission,
          )
        )
          return yield* new TurnIntakeError({
            code: "conflict",
            message:
              "This idempotency key already carried a different message.",
          })
        const routeOf = taskDecisionRoute({
          taskId: input.node.taskId,
          spaceId: input.target.space.id,
        }).pipe(
          Effect.provide(relaying),
          Effect.mapError((cause) =>
            failed(
              cause instanceof TaskSeatUnknownHere
                ? cause.message
                : `Which computer holds Task ${input.node.taskId} is unreadable.`,
              cause,
            ),
          ),
        )
        const elsewhere = (
          route: Effect.Success<typeof routeOf>,
        ): Effect.Effect<Option.Option<TurnIntakeOutcome>, TurnIntakeError> =>
          route.kind !== "remote" && !route.moving
            ? Effect.succeedNone
            : input.turn.taskId !== undefined
              ? Effect.fail(
                  failed(
                    route.kind === "remote"
                      ? `Task ${input.node.taskId} is held by computer ${route.computer.computerId}, so the turn goes on once the computer that sent it reaches that one.`
                      : `Task ${input.node.taskId} is moving between computers, so the turn goes on once its seat arrives.`,
                  ),
                )
              : carryToOwner(input.turn, {
                  spaceId: input.target.space.id,
                  addressed: Option.some(input.node),
                }).pipe(Effect.map(Option.some))
        if (Option.isNone(recorded)) {
          const route = yield* routeOf
          const arrived =
            route.kind === "local" && route.moving
              ? yield* takeTaskSeatParkedHere({
                  taskId: input.node.taskId,
                  spaceId: input.target.space.id,
                }).pipe(
                  Effect.provideService(TaskSeatHandoff, seatHandoff),
                  Effect.provide(relaying),
                  Effect.catch((cause) =>
                    Effect.logInfo(
                      "A Task's seat handed to this computer could not be taken yet to record a message sent to it; the message is tried again.",
                      { taskId: input.node.taskId, cause },
                    ).pipe(Effect.as(false)),
                  ),
                )
              : false
          const carried = yield* elsewhere(arrived ? yield* routeOf : route)
          if (Option.isSome(carried)) return carried.value
        }
        const hold =
          Option.isNone(recorded) && Option.isSome(seatsOnDemand)
            ? yield* holdRestingSeatHere(
                { taskId: input.node.taskId, spaceId: input.target.space.id },
                seatsOnDemand.value.resume,
              ).pipe(
                Effect.provide(relaying),
                Effect.mapError((cause) =>
                  failed(
                    `Whether this computer still holds Task ${input.node.taskId} is unreadable.`,
                    cause,
                  ),
                ),
              )
            : Option.none<TaskSeatHold>()
        if (Option.isSome(hold) && hold.value.kind === "refused") {
          const carried = yield* elsewhere(yield* routeOf)
          if (Option.isSome(carried)) return carried.value
        }
        if (Option.isSome(hold) && hold.value.kind === "fenced") {
          const until = hold.value.until
          const fencedMessage = `Task ${input.node.taskId} is held again here at ${until}, when its fencing horizon passes; the turn waits until then.`
          const waits = Option.isSome(turnsWaitingForSeat)
            ? turnsWaitingForSeat.value.wait(input.node.taskId, until)
            : Effect.void
          if (input.turn.taskId !== undefined) {
            yield* waits
            return yield* failed(fencedMessage)
          }
          return yield* carryToOwner(
            input.turn,
            {
              spaceId: input.target.space.id,
              addressed: Option.some(input.node),
            },
            until,
          ).pipe(
            Effect.catchIf(
              (cause) => cause.code === "refused",
              () => Effect.fail(refused(fencedMessage)),
            ),
            Effect.tap(() => waits),
          )
        }
        const whenBusy = input.turn.whenBusy
        if (
          Option.isNone(recorded) &&
          Option.isSome(selection) &&
          input.node.attempts.length === 0 &&
          input.node.executionSelection.selection === undefined &&
          !taskExecutorDeclares(input.node.executor).runsWithoutModel &&
          (yield* selection.value.needsSetup({
            spaceId: input.target.space.id,
            personId: input.turn.author.contextIdentityId,
            ownerPrincipal: input.target.tenancy,
          }))
        )
          return yield* refused(noHarnessAndModelConnected().message)
        const authorship = authorTurnOnRoot({ ...input, commandKey })
        const speaker = Option.isNone(recorded)
          ? yield* speakerOf(input)
          : undefined
        const taken = Option.isNone(recorded)
          ? yield* scheduler
              .accept({
                recordsWith: authorship,
                actorTaskId: input.node.taskId,
                taskId: input.node.taskId,
                steeredBy: {
                  kind: input.turn.sentBy === "person" ? "person" : "runtime",
                  personId: input.turn.author.contextIdentityId,
                },
                guidance: text,
                submission: input.turn.submission,
                from: personSender(input.turn, speaker),
                origin: taskOrigin(input.turn, input.target.space.id),
                evidenceRefs: input.turn.evidenceRefs,
                commandKey,
                requestedAt: input.turn.requestedAt,
                ...(whenBusy === undefined ? {} : { whenBusy }),
              })
              .pipe(
                Effect.provide(scheduling),
                Effect.mapError((cause) =>
                  cause instanceof TaskSteeringRefusedError &&
                  cause.reason === TaskBusyRefusalCode
                    ? new TurnIntakeError({
                        code: TaskBusyRefusalCode,
                        message: cause.message,
                        cause,
                      })
                    : cause instanceof TaskSteeringRefusedError &&
                        cause.reason === "task_rewound"
                      ? refused(cause.message, cause)
                      : Option.match(taskStartRefused(cause), {
                          onNone: () =>
                            failed(
                              `Task ${input.node.taskId} did not take the message as a turn.`,
                              cause,
                            ),
                          onSome: (startRefused) =>
                            refused(startRefused.message, cause),
                        }),
                ),
              )
          : undefined
        if (Option.isSome(recorded)) yield* authorship
        else if (input.turn.sentBy === "person" && taken?.kind === "started")
          yield* notePersonStart([input.node.taskId])
        return steered({
          turn: input.turn,
          target: input.target,
          task: input.node,
          replayed: Option.isSome(recorded),
        })
      })

    const placement = (input: TurnIntakeInput, target: Destination) =>
      Effect.gen(function* () {
        if (input.start.kind === "none") return undefined
        const place = yield* places
          .pin({
            spaceId: target.space.id,
            author: input.author,
            ...(input.place === undefined ? {} : { requested: input.place }),
          })
          .pipe(
            agentWithoutPlace("agent"),
            Effect.mapError((cause) =>
              refused(
                cause._tag === "TaskPlaceRefusedError"
                  ? `place_refused: ${cause.refusal.reason}: ${cause.message}`
                  : cause.message,
                cause,
              ),
            ),
          )
        return taskPlacePin({ choice: place })
      })

    const admitCommand = (
      input: TurnIntakeInput,
      target: Destination,
      parent: TaskView | undefined,
      carried?: TaskForkedTurns,
      inherited?: Inherited,
    ) =>
      Effect.gen(function* () {
        const requirement =
          inherited?.place ?? (yield* placement(input, target))
        const createRoot: Types.Mutable<AdmitSubmissionCreateTaskTarget> = {
          kind: "create_task",
          metadata: {
            ...(input.to.kind === "new_root" ? input.to.rootMetadata : {}),
            targetSpaceId: target.space.id,
          },
        }
        if (input.title !== undefined) createRoot.title = input.title
        if (input.to.kind === "new_root" && input.to.dependsOn?.length)
          createRoot.dependsOn = input.to.dependsOn
        const task: Types.Mutable<AdmitSubmissionCommand["task"]> = {
          goal: { statement: turnText(input.submission), details: null },
          ...(input.executionSelection === undefined
            ? {}
            : {
                executionSelection: {
                  selection: input.executionSelection,
                  source: "prompt_structured" as const,
                },
              }),
          consequenceClass: "reversible",
          metadata: { ...input.taskMetadata },
        }
        if (input.title !== undefined) task.title = input.title
        if (carried !== undefined) task.forkTurns = carried
        if (requirement !== undefined) task.place = requirement
        if (inherited?.outwardEffects !== undefined)
          task.outwardEffects = inherited.outwardEffects
        if (target.kind === "root" && target.lineage !== undefined)
          task.lineage = [
            {
              relation: target.lineage.relation,
              rootRef: { kind: "task", taskId: target.rootId },
              taskRef: { kind: "task", taskId: target.lineage.task.taskId },
              evidenceRefs: [...(input.evidenceRefs ?? [])],
              createdAt: input.requestedAt,
            },
          ]
        if (parent !== undefined) {
          task.returnTo = {
            taskId: parent.taskId,
            rootRef: parent.rootRef,
          }
          task.lineage = [
            {
              relation: "parent",
              rootRef: parent.rootRef,
              taskRef: { kind: "task", taskId: parent.taskId },
              evidenceRefs: [...(input.evidenceRefs ?? [])],
              createdAt: input.requestedAt,
            },
          ]
        }
        const command: AdmitSubmissionCommand = {
          schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
          idempotencyKey: input.key,
          identity: {
            personId: input.author.contextIdentityId,
            spaceId: target.space.id,
          },
          target:
            target.kind === "root"
              ? {
                  kind: "root",
                  rootRef: {
                    kind: "task",
                    taskId: target.rootId,
                  },
                }
              : createRoot,
          sender: personSender(input, undefined),
          origin: taskOrigin(input, target.space.id),
          submission: input.submission,
          resourceScope:
            target.kind === "root"
              ? target.resourceScope
              : SPACE_WIDE_TASK_FOLDER_SCOPE,
          task,
          originEvidence: originEvidence(input),
          requestedAt: input.requestedAt,
        }
        return yield* Schema.decodeUnknownEffect(AdmitSubmissionCommandSchema)(
          command,
          { onExcessProperty: "error" },
        ).pipe(
          Effect.mapError((cause) =>
            refused("The turn is not an admissible Task birth.", cause),
          ),
        )
      })

    const taskAuthoring = (input: {
      readonly turn: TurnIntakeInput
      readonly target: Extract<Destination, { readonly kind: "root" }>
      readonly accepted: AdmitSubmissionResult
    }) =>
      Effect.gen(function* () {
        const taskSpace = yield* readTaskSpaceId({
          taskId: input.accepted.taskRef.taskId,
          rootId: input.accepted.rootRef.taskId,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))
        const task = yield* queries.getTask(input.accepted.taskRef.taskId)
        const opening = Option.isSome(task)
          ? initialTaskTurn(task.value)
          : undefined
        if (taskSpace === undefined || opening === undefined)
          return yield* failed(
            "A root Task turn needs its exact Task and opening turn.",
          )
        yield* addresses.stage(
          yield* planAcceptedTaskAuthoringAdmission({
            ingressId: input.turn.key,
            idempotencyKey: input.turn.key,
            viewer:
              input.target.authority?.actingPrincipal ?? input.turn.author,
            rootRef: {
              kind: "task",
              taskId: input.accepted.rootRef.taskId,
            },
            taskRef: { kind: "task", taskId: input.accepted.taskRef.taskId },
            space: { spaceId: taskSpace.spaceId },
            turnId: opening.turnId,
            originEvidenceRef: input.accepted.originEvidenceRef,
            admittedAt: input.accepted.acceptedAt,
          }),
        )
        return yield* Effect.void
      })

    const birth = (
      input: TurnIntakeInput,
      target: Destination,
      parent: TaskView | undefined,
      carried?: TaskForkedTurns,
      inherited?: Inherited,
    ) =>
      Effect.gen(function* () {
        const command = yield* admitCommand(
          input,
          target,
          parent,
          carried,
          inherited,
        )
        const leased = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          parent === undefined
            ? effect
            : commands.withTaskLease(parent.taskId, effect)
        if (Option.isSome(selection))
          yield* selection.value.prepare({
            spaceId: target.space.id,
            personId: input.author.contextIdentityId,
            ownerPrincipal: target.tenancy,
          })
        const accepted = yield* leased(
          committed(
            Effect.gen(function* () {
              const authority =
                target.authority ??
                (input.taskId === undefined
                  ? undefined
                  : ({
                      ownerPrincipal: target.tenancy,
                      actingPrincipal: input.author,
                      source: "local_auth_context",
                      authorityRef: `person:${input.author.contextIdentityId}`,
                    } satisfies TaskAdmissionAuthority))
              const admitted =
                authority !== undefined
                  ? yield* accepts.acceptWithAuthority({
                      command,
                      authority,
                      ...(input.taskId === undefined
                        ? {}
                        : { taskId: input.taskId }),
                    })
                  : yield* accepts.accept(command)
              if (target.kind === "root")
                yield* taskAuthoring({
                  turn: input,
                  target,
                  accepted: admitted,
                })
              if (parent !== undefined)
                yield* commands.addDependencies({
                  taskId: parent.taskId,
                  dependsOn: [{ taskId: admitted.taskRef.taskId }],
                  reason: `Task ${parent.taskId} waits on the Task a message to it opened.`,
                })
              if (input.start.kind !== "none") {
                yield* queueOpeningTurn(admitted.taskRef.taskId).pipe(
                  Effect.provideService(SqliteGatewayDatabase, sqlite),
                )
                yield* commands.releaseWithin([admitted.taskRef.taskId])
                if (input.sentBy === "person")
                  yield* notePersonStart([admitted.taskRef.taskId])
              }
              return admitted
            }),
          ),
        ).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError((cause) =>
            cause instanceof TurnIntakeError
              ? cause
              : cause instanceof AdmitSubmissionExecutionRefusedError
                ? refused(cause.message, cause)
                : failed("The turn could not be admitted.", cause),
          ),
        )
        return {
          kind: "task_created",
          spaceId: target.space.id,
          spaceSlug: target.space.slug,
          rootId: accepted.rootRef.taskId,
          taskId: accepted.taskRef.taskId,
          originEvidenceRef: accepted.originEvidenceRef,
          admittedAt: accepted.acceptedAt,
          replayed: false,
        } satisfies TurnIntakeOutcome
      })

    const keyUsedElsewhere = (looked: AdmitSubmissionKeyLookup) =>
      looked.elsewhere
        ? Effect.fail(
            new TurnIntakeError({
              code: "conflict",
              message:
                "This idempotency key already carried a turn to another root.",
            }),
          )
        : Effect.void

    const keyTakenMeanwhile = (
      input: TurnIntakeInput,
      target: Destination,
      cause: TurnIntakeError,
    ) =>
      Effect.gen(function* () {
        const looked = yield* keyLookup(input, target)
        const replayed = yield* replay(input, target, looked)
        if (Option.isSome(replayed)) return replayed.value
        yield* keyUsedElsewhere(looked)
        return yield* Effect.fail(cause)
      })

    const voiceModel = (spaceId: string) =>
      rulesStore.current(spaceId).pipe(
        Effect.mapError((cause) =>
          failed("The Space's thread model is unreadable.", cause),
        ),
        Effect.flatMap((view) => {
          const voice = view.rules.policies.executionDefaults?.voice
          return voice === undefined
            ? refused(
                "voice_off: Voice calls are off in this Space: it has not chosen a voice model.",
              )
            : Effect.succeed(voice)
        }),
      )

    const onVoiceModel = (input: TurnIntakeInput, target: Destination) =>
      Effect.gen(function* () {
        if (input.call !== true) return input
        if (input.executionSelection !== undefined)
          return yield* refused(
            "A call turn runs on the Space's thread model and names no execution selection.",
          )
        return {
          ...input,
          executionSelection: yield* voiceModel(target.space.id),
        }
      })

    const placesCall = (input: TurnIntakeInput, target: Destination) =>
      Effect.gen(function* () {
        const selection = input.executionSelection
        if (selection === undefined) return false
        const trust = yield* liveCallHarnessTrust({
          personId: input.author.contextIdentityId,
          spaceId: target.space.id,
          processorId: selection.processorId,
        }).pipe(
          Effect.provide(pluginSources),
          Effect.mapError((cause) =>
            failed("The Space's harnesses are unreadable.", cause),
          ),
        )
        if (trust === "untrusted")
          return yield* refused(
            "voice_off: Only a product voice harness can place calls.",
          )
        if (trust === undefined) {
          if (input.call === true)
            return yield* refused(
              "The Space's thread model does not name a live-call harness.",
            )
          return false
        }
        if (input.call !== true) yield* voiceModel(target.space.id)
        return true
      })

    const callTitle = (spaceId: string) =>
      Effect.gen(function* () {
        const space = yield* sqlite.db
          .select({ name: outerUserSpaces.displayName })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, spaceId))
          .get()
        const earlier = yield* sqlite.db
          .select({ title: taskRows.title })
          .from(taskRows)
          .where(
            and(
              eq(taskRows.spaceId, spaceId),
              like(taskRows.title, "Call % #%"),
            ),
          )
          .all()
        const placed = Math.max(
          0,
          ...earlier.flatMap(({ title }) => {
            const number = CALL_TITLE_NUMBER.exec(title ?? "")?.[1]
            return number === undefined ? [] : [Number(number)]
          }),
        )
        return `Call ${space?.name ?? "Space"} #${placed + 1}`
      }).pipe(
        Effect.mapError((cause) =>
          failed("The call's title could not be numbered.", cause),
        ),
      )

    const callConversation = (input: TurnIntakeInput, target: Destination) =>
      target.kind === "new_root"
        ? Effect.succeed(undefined)
        : recentConversation({
            conversations,
            rootId: target.rootId,
            reader: {
              kind: "person",
              personId: input.author.contextIdentityId,
            },
            turns: CallCarriesTurns,
          }).pipe(
            Effect.mapError((cause) =>
              failed(
                "The conversation the call is started from is unreadable.",
                cause,
              ),
            ),
          )

    const continuedConversation = (
      input: TurnIntakeInput,
      target: Destination,
    ) =>
      Effect.gen(function* () {
        if (target.kind !== "new_root" || target.continues === undefined)
          return undefined
        const settled = yield* queries.getTask(target.continues.rootId)
        if (Option.isNone(settled)) return undefined
        return yield* settledConversation({
          conversations,
          settled: settled.value,
          omitTurnIds: [],
          reader: { kind: "person", personId: input.author.contextIdentityId },
        })
      }).pipe(
        Effect.mapError((cause) =>
          failed(
            "The conversation of the settled root Task the message follows is unreadable.",
            cause,
          ),
        ),
      )

    const callCarriedToHolder = (input: TurnIntakeInput, target: Destination) =>
      Effect.gen(function* () {
        if (target.kind !== "root") return Option.none<TurnIntakeOutcome>()
        const place = { taskId: target.rootId, spaceId: target.space.id }
        const routeOf = taskDecisionRoute(place).pipe(
          Effect.provide(relaying),
          Effect.mapError((cause) =>
            failed(
              cause instanceof TaskSeatUnknownHere
                ? cause.message
                : `Which computer holds Task ${target.rootId} is unreadable.`,
              cause,
            ),
          ),
        )
        const first = yield* routeOf
        const arrived =
          first.kind === "local" && first.moving
            ? yield* takeTaskSeatParkedHere(place).pipe(
                Effect.provideService(TaskSeatHandoff, seatHandoff),
                Effect.provide(relaying),
                Effect.orElseSucceed(() => false),
              )
            : false
        const route = arrived ? yield* routeOf : first
        if (route.kind !== "remote" && !route.moving)
          return Option.none<TurnIntakeOutcome>()
        const gap =
          route.kind === "remote"
            ? peerGapSentence(sqlite, {
                computerId: route.computer.computerId,
                name: yield* computerName(
                  input.author.contextIdentityId,
                  route.computer.computerId,
                ),
              })
            : undefined
        if (gap !== undefined) return yield* refused(gap)
        const root = yield* queries
          .getTask(target.rootId)
          .pipe(
            Effect.mapError((cause) =>
              failed(
                "The conversation the call is started from is unreadable.",
                cause,
              ),
            ),
          )
        return Option.some(
          yield* carryToOwner(input, {
            spaceId: target.space.id,
            addressed: root,
          }),
        )
      })

    const computerName = (personId: string, computerId: string) =>
      pairedComputerOf({ personId, computerId }).pipe(
        Effect.map(
          Option.match({
            onNone: () => "The computer that holds this conversation",
            onSome: (pair) => pair.peer.displayName,
          }),
        ),
        Effect.orElseSucceed(() => "The computer that holds this conversation"),
      )

    const callRoot = (target: Destination) =>
      Effect.gen(function* () {
        if (target.kind !== "root")
          return yield* refused(
            "A call is started from a Space's conversation or a root Task, never as a new root Task.",
          )
        const root = yield* queries
          .getTask(target.rootId)
          .pipe(
            Effect.mapError((cause) =>
              failed(
                "The root the call is started under is unreadable.",
                cause,
              ),
            ),
          )
        if (Option.isNone(root))
          return yield* refused(
            `The root Task ${target.rootId} is not held on this computer.`,
          )
        return root.value
      })

    const newRootOnManagerComputer = (input: TurnIntakeInput) =>
      Effect.gen(function* () {
        const to = input.to
        if (
          to.kind !== "new_root" ||
          to.dependsOn !== undefined ||
          input.call === true ||
          input.authority !== undefined ||
          input.taskId !== undefined ||
          input.originEvidence !== undefined
        )
          return Option.none<string>()
        const manager = yield* managerComputerForNewTasks(to.spaceId)
        return Option.map(manager, () => to.spaceId)
      }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))

    const birthOnManagerComputer = (
      input: TurnIntakeInput,
      target: Destination,
    ) =>
      Effect.gen(function* () {
        if (
          input.to.kind === "main" ||
          target.kind !== "root" ||
          target.node !== undefined ||
          target.lineage !== undefined ||
          (target.follows?.length ?? 0) > 0 ||
          input.call === true ||
          input.authority !== undefined ||
          input.taskId !== undefined ||
          input.taskMetadata !== undefined ||
          input.originEvidence !== undefined
        )
          return Option.none<string>()
        const held = yield* queries
          .getTask(target.rootId)
          .pipe(Effect.orElseSucceed(() => Option.none<TaskView>()))
        if (Option.isSome(held)) return Option.none<string>()
        const manager = yield* managerComputerForNewTasks(target.space.id)
        return Option.map(manager, () => target.space.id)
      }).pipe(Effect.provideService(SqliteGatewayDatabase, sqlite))

    const memberSpace = (input: TurnIntakeInput) =>
      Effect.gen(function* () {
        const to = input.to
        if (to.kind === "main") return Option.none<MemberSpace>()
        const addressed =
          to.kind === "task"
            ? yield* queries.getTask(to.taskId)
            : Option.none<TaskView>()
        const spaceId =
          to.kind === "task"
            ? Option.map(addressed, (task) => task.spaceRef.spaceId)
            : Option.some(to.spaceId)
        if (Option.isNone(spaceId)) return Option.none<MemberSpace>()
        return (yield* readsAsMember(sqlite, {
          spaceId: spaceId.value,
          contextIdentityId: input.author.contextIdentityId,
          localComputerId: (yield* localComputer.current()).computerId,
        }))
          ? Option.some<MemberSpace>({
              spaceId: spaceId.value,
              addressed,
              member: true,
            })
          : Option.none<MemberSpace>()
      }).pipe(
        Effect.mapError((cause) =>
          failed("The Space the turn addresses is unreadable.", cause),
        ),
      )

    const carriedRoot = (input: TurnIntakeInput, shared: MemberSpace) =>
      Effect.gen(function* () {
        const to = input.to
        const spaceId = shared.spaceId
        if (to.kind === "task" || to.kind === "main") return shared.addressed
        if (to.kind !== "space") return Option.none<TaskView>()
        const root = yield* defaultRootFor({
          spaceId,
          viewer: input.author.contextIdentityId,
        }).pipe(Effect.provideService(SpaceRulesStore, rulesStore), database)
        if (Option.isNone(root))
          return yield* refused(
            `no_default_root: Space ${spaceId} has no default root to take this message. Turn on a plugin that declares one, such as Coordinator, or declare one in .outer/space.json.`,
          )
        return yield* queries.getTask(root.value.taskId)
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TurnIntakeError
            ? cause
            : failed("The Space's root is unreadable.", cause),
        ),
      )

    const awaitedOutcome = (input: {
      readonly turn: TurnIntakeInput
      readonly spaceId: string
      readonly root: Option.Option<TaskView>
      readonly taskId: string
      readonly replayed: boolean
      readonly requestedAt: string
    }) =>
      Effect.gen(function* () {
        const space = yield* sqlite.db
          .select({ slug: outerUserSpaces.slug })
          .from(outerUserSpaces)
          .where(eq(outerUserSpaces.id, input.spaceId))
          .get()
          .pipe(Effect.orElseSucceed(() => undefined))
        const to = input.turn.to
        const outcome = (
          kind: TurnIntakeOutcome["kind"],
          rootId: string,
          taskId: string,
        ): TurnIntakeOutcome => ({
          kind,
          spaceId: input.spaceId,
          spaceSlug: space?.slug ?? input.spaceId,
          rootId,
          taskId,
          originEvidenceRef: null,
          admittedAt: input.requestedAt,
          replayed: input.replayed,
        })
        if (Option.isNone(input.root))
          return outcome("task_created", input.taskId, input.taskId)
        const root = input.root.value
        const turn =
          to.kind !== "new_root" &&
          !(to.kind === "task" && to.lineage !== undefined)
        return turn
          ? outcome("task_steered", root.rootRef.taskId, root.taskId)
          : outcome("task_created", root.rootRef.taskId, input.taskId)
      })

    const carryToOwner = (
      input: TurnIntakeInput,
      shared: MemberSpace,
      dueAt?: string,
    ) =>
      Effect.gen(function* () {
        const to = input.to
        const spaceId = shared.spaceId
        if (input.call === true && shared.member === true)
          return yield* refused(MEMBER_CALL_REFUSAL)
        if (
          input.authority !== undefined ||
          input.taskId !== undefined ||
          input.originEvidence !== undefined ||
          (to.kind === "new_root" && to.dependsOn !== undefined) ||
          (shared.member === true &&
            (input.taskMetadata !== undefined ||
              (to.kind === "new_root" && to.rootMetadata !== undefined)))
        )
          return yield* refused(
            `Space ${spaceId} is held by its owner's computers; from this computer a turn reaches them with its text and choices, its uploaded files, the Evidence it cites and its references to Tasks in that Space, not Task settings.`,
          )
        for (const part of input.submission.parts) {
          const upload = uploadOfPart(part)
          if (Option.isNone(upload)) continue
          const held = yield* uploads
            .attachedFile({
              uploadId: upload.value.uploadId,
              personId: input.author.contextIdentityId,
              spaceId,
              contentSha256: upload.value.contentSha256,
            })
            .pipe(Effect.orElseSucceed(() => Option.none()))
          if (Option.isNone(held))
            return yield* refused(
              `The uploaded file ${upload.value.fileName} is not a completed upload of this person to Space ${spaceId} on this computer.`,
            )
        }
        const originRefusal =
          shared.member === true
            ? memberTurnOriginRefusal(input)
            : Option.none<string>()
        if (Option.isSome(originRefusal))
          return yield* refused(originRefusal.value)
        const root = yield* carriedRoot(input, shared)
        const waitingTaskId = yield* memberTurnCommandId({
          person: input.author,
          spaceId,
          key: input.key,
        }).pipe(
          Effect.flatMap(memberTurnTaskId),
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError((cause) =>
            failed("The turn's Task id could not be derived.", cause),
          ),
        )
        const address: MemberTurn["to"] =
          to.kind === "task"
            ? {
                kind: "task",
                taskId: to.taskId,
                ...(to.lineage === undefined ? {} : { lineage: to.lineage }),
              }
            : to.kind === "new_root"
              ? {
                  kind: "new_root",
                  spaceId: to.spaceId,
                  ...(to.rootMetadata === undefined
                    ? {}
                    : { rootMetadata: to.rootMetadata }),
                }
              : to.kind !== "main"
                ? { kind: to.kind, spaceId: to.spaceId }
                : Option.isSome(root)
                  ? { kind: "task", taskId: root.value.taskId }
                  : yield* refused(
                      "Main's conversation is held by another computer that this computer cannot name, so the turn waits for it.",
                    )
        const turn: Types.Mutable<MemberTurn> = {
          key: input.key,
          to: address,
          origin: {
            kind: input.origin.kind,
            source: input.origin.source,
            ...(input.origin.metadata === undefined
              ? {}
              : { metadata: input.origin.metadata }),
          },
          sentBy: input.sentBy,
          submission: input.submission,
          requestedAt: input.requestedAt,
          start: input.start,
          ...turnChoices(input),
        }
        if (input.title !== undefined) turn.title = input.title
        if (input.evidenceRefs !== undefined && input.evidenceRefs.length > 0)
          turn.evidenceRefs = input.evidenceRefs
        if (input.taskMetadata !== undefined)
          turn.taskMetadata = input.taskMetadata
        const relayed = yield* relayMemberTurn(
          {
            person: input.author,
            spaceId,
            addressedTaskId: Option.getOrUndefined(root)?.taskId,
            turn,
          },
          dueAt,
        ).pipe(
          Effect.provide(relaying),
          Effect.mapError((cause) =>
            cause.code === "unavailable"
              ? failed(cause.message, cause)
              : new TurnIntakeError({
                  code: cause.code,
                  message: cause.message,
                  cause,
                }),
          ),
        )
        if (relayed.kind === "awaiting" && input.call === true) {
          yield* withdrawOutboxCommand(sqlite, relayed.commandId).pipe(
            Effect.ignore,
          )
          return yield* refused(
            "The computer that holds this conversation did not answer in time, so the call did not start. Try again in a moment.",
          )
        }
        if (relayed.kind === "awaiting")
          return yield* awaitedOutcome({
            turn: input,
            spaceId,
            root,
            taskId: waitingTaskId,
            replayed: relayed.replayed,
            requestedAt: relayed.requestedAt,
          })
        const result = relayed.result
        if (result.kind === "refused")
          return yield* new TurnIntakeError({
            code: result.code,
            message: result.message,
          })
        if (shared.member !== true && result.outcome.kind === "task_created")
          yield* tasksArriveHere([result.outcome.taskId]).pipe(
            Effect.provideService(TaskQueryService, queries),
          )
        return {
          ...result.outcome,
          originEvidenceRef: null,
          replayed: relayed.replayed || result.outcome.replayed,
        } satisfies TurnIntakeOutcome
      })

    const recordedBeforeSettling = (
      input: TurnIntakeInput,
      target: Destination,
    ) =>
      Effect.gen(function* () {
        const commandKey = turnSteerCommandKey(input.key)
        for (const closed of target.follows ?? []) {
          const recorded = taskSteeredByCommand(
            yield* queries.listTaskForRoot({
              rootRef: { kind: "task", taskId: closed.rootId },
              identity: {
                personId: input.author.contextIdentityId,
                spaceId: target.space.id,
              },
            }),
            commandKey,
          )
          if (Option.isNone(recorded)) continue
          if (
            !steeringTurnMatches(recorded.value, commandKey, input.submission)
          )
            return yield* new TurnIntakeError({
              code: "conflict",
              message:
                "This idempotency key already carried a different message.",
            })
          return Option.some(
            steered({
              turn: input,
              target,
              task: recorded.value,
              replayed: true,
            }),
          )
        }
        return Option.none<TurnIntakeOutcome>()
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TurnIntakeError
            ? cause
            : failed(
                "The closed root Task's turns could not be read to place the message.",
                cause,
              ),
        ),
      )

    const inheritedFrom = (input: TurnIntakeInput, closed: ClosedRoot) =>
      Effect.gen(function* () {
        const task = Option.getOrUndefined(
          yield* queries.getTask(closed.rootId),
        )
        const turn: Types.Mutable<TurnIntakeInput> = { ...input }
        const selection =
          input.executionSelection ??
          (task === undefined ||
          (yield* ranOnCallHarness(task, input.author.contextIdentityId))
            ? undefined
            : task.executionSelection.selection)
        if (selection !== undefined) turn.executionSelection = selection
        const inherited: Inherited = {
          place:
            input.place === undefined
              ? inheritedTaskEnvironment(task?.place)
              : undefined,
          outwardEffects: task?.outwardEffects,
        }
        return { turn, inherited }
      }).pipe(
        Effect.mapError((cause) =>
          failed(
            "What the closed root Task ran on could not be read for the Task that continues it.",
            cause,
          ),
        ),
      )

    const continued = (
      input: TurnIntakeInput,
      closed: ClosedRoot,
    ): Effect.Effect<TurnIntakeOutcome, TurnIntakeError> =>
      commands.withTaskLease(
        closed.rootId,
        Effect.gen(function* () {
          return yield* placed(input, yield* destination(input), closed.rootId)
        }),
      )

    const continuedAfterSettling = (
      input: TurnIntakeInput,
      cause: TurnIntakeError,
    ) =>
      Effect.gen(function* () {
        if (
          !(cause.cause instanceof TaskSteeringRefusedError) ||
          cause.cause.reason !== "task_settled"
        )
          return yield* Effect.fail(cause)
        const target = yield* destination(input).pipe(
          Effect.mapError(() => cause),
        )
        if (target.follows === undefined || !followsUp(input))
          return yield* Effect.fail(cause)
        return yield* placed(input, target)
      })

    const uploadsComplete = (input: TurnIntakeInput, spaceId: string) =>
      Effect.forEach(
        input.submission.parts,
        (part) =>
          Effect.gen(function* () {
            const upload = uploadOfPart(part)
            if (Option.isNone(upload)) return yield* Effect.void
            const held = yield* uploads
              .attachedFile({
                uploadId: upload.value.uploadId,
                personId: input.author.contextIdentityId,
                spaceId,
                contentSha256: upload.value.contentSha256,
              })
              .pipe(Effect.orElseSucceed(() => Option.none()))
            if (Option.isNone(held))
              return yield* refused(
                `upload_incomplete: ${upload.value.fileName} has not finished uploading to this computer, so the message was not sent. Send the file again.`,
              )
            return yield* Effect.void
          }),
        { discard: true },
      )

    const placed = (
      input: TurnIntakeInput,
      target: Destination,
      continuationLease?: string,
    ): Effect.Effect<TurnIntakeOutcome, TurnIntakeError> =>
      Effect.gen(function* () {
        const addressed = target.follows?.[0]
        if (addressed !== undefined && !followsUp(input))
          return yield* closedToTurns(addressed)
        const looked = yield* keyLookup(input, target)
        const replayed = yield* replay(input, target, looked)
        if (Option.isSome(replayed)) return replayed.value
        if (addressed !== undefined) {
          const recorded = yield* recordedBeforeSettling(input, target)
          if (Option.isSome(recorded)) return recorded.value
        }
        const previous = target.follows?.at(-1)
        if (previous !== undefined && previous.rootId !== continuationLease) {
          if (continuationLease !== undefined)
            return yield* closedToTurns(previous)
          return yield* continued(input, previous)
        }
        if (
          yield* spaceArchived(target.space.id).pipe(
            database,
            Effect.mapError((cause) =>
              failed(
                "Whether the turn's Space is archived is unreadable.",
                cause,
              ),
            ),
          )
        )
          return yield* refused(spaceArchivedMessage(target.space.id))
        yield* keyUsedElsewhere(looked)
        yield* uploadsComplete(input, target.space.id)
        const call = yield* onVoiceModel(input, target)
        if (input.call === true) {
          const carried = yield* callCarriedToHolder(input, target)
          if (Option.isSome(carried)) return carried.value
        }
        if (yield* placesCall(call, target)) {
          const [title, root, conversation] = yield* Effect.all(
            [
              call.title === undefined
                ? callTitle(target.space.id)
                : Effect.succeed(call.title),
              callRoot(target),
              callConversation(call, target),
            ],
            { concurrency: "unbounded" },
          )
          const born = yield* birth(
            {
              ...call,
              title,
              taskMetadata: { ...call.taskMetadata, [TASK_CALL_KEY]: true },
            },
            target,
            root,
            conversation,
          ).pipe(
            Effect.catch((cause) => keyTakenMeanwhile(call, target, cause)),
          )
          return born
        }
        const routed = yield* route(input, target)
        if (routed.kind === "turn")
          return yield* turnOn({ turn: input, target, node: routed.node }).pipe(
            Effect.catchIf(
              (cause): cause is TurnIntakeError =>
                cause instanceof TurnIntakeError &&
                cause.cause instanceof TaskSteeringRefusedError &&
                cause.cause.reason === "task_settled",
              (cause) =>
                continuationLease === undefined
                  ? continuedAfterSettling(input, cause)
                  : Effect.fail(cause),
            ),
          )
        const continuing =
          target.kind === "new_root" && target.continues !== undefined
            ? yield* inheritedFrom(input, target.continues)
            : { turn: input, inherited: undefined }
        const born = yield* birth(
          continuing.turn,
          target,
          undefined,
          yield* continuedConversation(input, target),
          continuing.inherited,
        ).pipe(Effect.catch((cause) => keyTakenMeanwhile(input, target, cause)))
        return born
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof TurnIntakeError
            ? cause
            : failed("The turn could not be placed.", cause),
        ),
      )

    const submit = (input: TurnIntakeInput) =>
      Effect.gen(function* () {
        if (
          input.authority !== undefined &&
          !ownerPrincipalRefsEqual(
            input.authority.actingPrincipal,
            input.author,
          )
        )
          return yield* refused(
            "The turn's author does not match its authenticated person.",
          )
        if (
          yield* removedFromPersonHere(input.author.contextIdentityId).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.mapError((cause) =>
              failed(
                "Whether this computer was removed from the author's computers could not be read.",
                cause,
              ),
            ),
          )
        )
          return yield* new TurnIntakeError({
            code: COMPUTER_REMOVED,
            message: COMPUTER_REMOVED_MESSAGE,
          })
        const shared = yield* memberSpace(input)
        if (Option.isSome(shared))
          return yield* carryToOwner(input, shared.value)
        const bornElsewhere = yield* newRootOnManagerComputer(input)
        if (Option.isSome(bornElsewhere))
          return yield* carryToOwner(input, {
            spaceId: bornElsewhere.value,
            addressed: Option.none(),
          })
        const target = yield* arrivedDestination(input)
        const rootElsewhere = yield* birthOnManagerComputer(input, target)
        if (Option.isSome(rootElsewhere))
          return yield* carryToOwner(input, {
            spaceId: rootElsewhere.value,
            addressed: Option.none(),
          })
        return yield* placed(input, target)
      }).pipe(
        Effect.tap((outcome) => forgetReviewScoresInRoot(outcome.rootId)),
        Effect.mapError((cause) =>
          cause instanceof TurnIntakeError
            ? cause
            : failed("The turn failed closed.", cause),
        ),
        Effect.withSpan("task.turn.intake"),
      )

    const admitted = (
      input: Pick<TurnIntakeInput, "key" | "author" | "authority" | "to">,
    ) =>
      destination(input).pipe(Effect.flatMap((target) => replay(input, target)))

    yield* carrySupersededTurns({ database: sqlite, conversations, submit })

    return TurnIntake.of({ submit, admitted })
  }),
)
