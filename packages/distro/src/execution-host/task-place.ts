import { UNPLACED_PLACE } from "#outer/execution-core/plan"
import {
  managedCap,
  managedPlaceDenialOf,
  type EffectiveManagedPolicy,
} from "@outer/gate/contracts/managed-policy"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import type { ComputerPlaceProvisioningEntry } from "#outer/execution-host/computer-place-provisioning"
import { personRef } from "@outer/gate/contracts/context-identity"
import { onlyGatewayReadOnlyTools } from "@outer/gate/contracts/task-tools"
import type {
  PlaceCheckRefusal,
  PlaceFeature,
  TaskPlaceChoice,
  TaskPlaceEntry,
  TaskPlaceRequest,
} from "@outer/gate/contracts/place"
import { placeKey } from "@outer/gate/contracts/place"
import { PREWARM_PLUGIN_ID } from "@outer/gate/contracts/space-declaration"
import {
  SPACE_NETWORK_POSTURE_DEFAULT,
  type SpaceNetworkPosture,
} from "@outer/gate/contracts/execution-egress"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  attemptPlaceChoice,
  checkPlaceChoice,
  chosenPlaceChoice,
  entryOnHolder,
  executorFeature,
  nothingCanRun,
  type OfferedPlaces,
  type OfferedPlace,
  offeredFor,
  pinTaskPlace,
  type ProductPlaceRules,
  type SpacePlaces,
  resolveRequestedEntries,
  type SpacePlaceAttachment,
  type PlaceWhoMayRun,
  runsAsItsOwner,
  sortedSpacePlaceAttachments,
  taskPlaceEntries,
} from "@outer/gate/contracts/space-places"
import type { TaskRecord, TaskView } from "@outer/gate/contracts/task"
import { taskExecutorDeclares } from "@outer/gate/contracts/task-execution"
import {
  type SpaceRules,
  spacePlacePermission,
} from "@outer/gate/contracts/space-rules"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { Clock, Context, Data, Effect, Layer, Option } from "effect"
import {
  SpacePlaceAttachments,
  SpacePlaceLookupError,
  type SpacePlaceAttachmentsApi,
  type SpacePlaceRules,
  type SpacePlaceTaskPin,
} from "#outer/execution-host/space-place-attachments"
import {
  OuterTaskRepository,
  type TaskLaunchRecord,
} from "#outer/task/persistence/repository"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  leftJoinedPlacesIn,
  joinedPlaceLeftSentence,
  joinedPlaceUnnamed,
} from "#outer/joined-places/place"
import { readCollectiveHomes } from "#outer/collectives/collective-homes"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import {
  machineApproved,
  spaceAuthoredRoot,
} from "#outer/execution-host/declared-task-approval"
import { SurfacePlacementRepository } from "#outer/execution-host/surface-placement-repository"
import { spaceStanding } from "#outer/spaces/space-standing"
import { VmSetupService } from "#outer/vm-setup/service"
import * as Crypto from "@outer/utils/crypto"

export class TaskPlaceLookupError extends Data.TaggedError(
  "TaskPlaceLookupError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

export class TaskPlaceRefusedError extends Data.TaggedError(
  "TaskPlaceRefusedError",
)<{
  readonly refusal: PlaceCheckRefusal
  readonly message: string
}> {}

export function agentWithoutPlace(executor: "agent" | "program" | undefined) {
  return <E, R>(
    pinning: Effect.Effect<TaskPlaceChoice, E, R>,
  ): Effect.Effect<TaskPlaceChoice | undefined, E, R> =>
    executor === "program"
      ? pinning
      : pinning.pipe(
          Effect.catchIf(
            (cause) =>
              cause instanceof TaskPlaceRefusedError &&
              cause.refusal.reason === "no_place_attached",
            () => Effect.succeed(undefined),
          ),
        )
}

export type TaskPlaceSpace = SpacePlaceRules

export type TaskPlaceCheck = {
  readonly managedPolicy: EffectiveManagedPolicy | null
  readonly space: TaskPlaceSpace
  readonly author: OwnerPrincipalRef | null
  readonly choice: TaskPlaceChoice
  readonly attachment: SpacePlaceAttachment | null
  readonly network: SpaceNetworkPosture
  readonly commandNetwork: boolean
  readonly prewarm?: boolean
  readonly declaration: OfferedPlace | null
  readonly refusal: PlaceCheckRefusal | null
  readonly waitsForSetup: boolean
}

export type PlaceSettingUp =
  | { readonly kind: "ready" }
  | {
      readonly kind: "waits"
      readonly building: "place" | "setup"
      readonly progress: string | null
    }
  | { readonly kind: "failed"; readonly failure: string }

const provisioningProgress = (entry: ComputerPlaceProvisioningEntry) => {
  if (entry.message !== undefined) return entry.message
  const download = entry.download
  if (download === undefined || download.receivedBytes === 0) return null
  const megabytes = (bytes: number) => String(Math.round(bytes / 1_000_000))
  return download.expectedBytes === null
    ? `${megabytes(download.receivedBytes)} MB downloaded`
    : `${megabytes(download.receivedBytes)} MB of ${megabytes(download.expectedBytes)} MB downloaded`
}

export type TaskExecutorKind = "agent" | "program"

export type LaunchOrder = {
  readonly automatic?: "ordered" | "ranked" | undefined
  readonly pinned: TaskPlaceChoice | null
  readonly refusal: PlaceCheckRefusal | null
  readonly needs: ReadonlyArray<PlaceFeature>
  readonly offered: OfferedPlaces
  readonly entries: ReadonlyArray<TaskPlaceCheck>
  readonly isolatedOnly: boolean
  readonly priorAttemptIds: ReadonlyArray<string>
  readonly thisComputer: string
  readonly whoMayRun: PlaceWhoMayRun
  readonly authorIsMember: boolean
}

export type TaskPlaceAuthorityApi = {
  readonly product: ProductPlaceRules
  readonly space: (
    spaceId: string,
    task?: SpacePlaceTaskPin,
  ) => Effect.Effect<TaskPlaceSpace, SpacePlaceLookupError>
  readonly declarations: Effect.Effect<OfferedPlaces, SpacePlaceLookupError>
  readonly computers: SpacePlaceAttachmentsApi["computers"]
  readonly localComputerId: SpacePlaceAttachmentsApi["localComputerId"]
  readonly settingUp: (
    taskId: string,
    choice: TaskPlaceChoice,
  ) => Effect.Effect<PlaceSettingUp>
  readonly settingUpCheck: (input: {
    readonly spaceId: string
    readonly placeId: string
    readonly check: TaskPlaceCheck | null
  }) => Effect.Effect<PlaceSettingUp>
  readonly pin: (input: {
    readonly spaceId: string
    readonly author: OwnerPrincipalRef | null
    readonly requested?: TaskPlaceRequest
    readonly executor?: TaskExecutorKind
    readonly isolatedOnly?: boolean | undefined
    readonly declaredByPlugin?: boolean | undefined
    readonly prewarm?: boolean | undefined
  }) => Effect.Effect<
    TaskPlaceChoice,
    TaskPlaceRefusedError | SpacePlaceLookupError
  >
  readonly managedPolicyOf: (
    spaceId: string,
  ) => Effect.Effect<EffectiveManagedPolicy | null>
  readonly check: (input: {
    readonly spaceId: string
    readonly task?: SpacePlaceTaskPin
    readonly author: OwnerPrincipalRef | null
    readonly choice: TaskPlaceChoice
    readonly isolatedOnly?: boolean | undefined
    readonly needs?: ReadonlyArray<PlaceFeature>
    readonly prewarm?: boolean | undefined
  }) => Effect.Effect<TaskPlaceCheck, SpacePlaceLookupError>
  readonly liveNetwork: (input: {
    readonly spaceId: string
    readonly placeId: string
    readonly computerId: string
    readonly prewarm?: boolean | undefined
  }) => Effect.Effect<
    {
      readonly commandNetwork: boolean
      readonly network: SpaceNetworkPosture
    },
    SpacePlaceLookupError
  >
  readonly pinForTask: (
    taskId: string,
    requested: TaskPlaceRequest,
  ) => Effect.Effect<
    TaskPlaceChoice,
    TaskPlaceRefusedError | TaskPlaceLookupError | SpacePlaceLookupError
  >
  readonly checkTask: (
    taskId: string,
    choice?: TaskPlaceChoice,
    rules?: "current-rules",
  ) => Effect.Effect<
    TaskPlaceCheck | null,
    TaskPlaceLookupError | SpacePlaceLookupError
  >
  readonly attemptRunsOn: (
    attemptId: string,
  ) => Effect.Effect<
    { readonly placeId: string; readonly computerId: string } | undefined,
    TaskPlaceLookupError
  >
  readonly checkAttempt: (input: {
    readonly taskId: string
    readonly attemptId: string
    readonly ranOn?: {
      readonly placeId: string
      readonly computerId: string
    }
  }) => Effect.Effect<
    TaskPlaceCheck | null,
    TaskPlaceLookupError | SpacePlaceLookupError
  >
  readonly launchOrder: (
    taskId: string,
    options?: { readonly spaceList?: true },
  ) => Effect.Effect<
    LaunchOrder | null,
    TaskPlaceLookupError | SpacePlaceLookupError
  >
}

export type ApprovedOfflinePlace = {
  readonly taskId: string
  readonly personId: string
  readonly fromComputer: string
  readonly spaceId: string
  readonly placeId: string
  readonly fresh: boolean
  readonly check: TaskPlaceCheck
  readonly valid: Effect.Effect<boolean>
}

export const OfflinePlace = Context.Reference<ApprovedOfflinePlace | undefined>(
  "@outer/distro/OfflinePlace",
  { defaultValue: () => undefined },
)

export class TaskPlaceAuthority extends Context.Service<
  TaskPlaceAuthority,
  TaskPlaceAuthorityApi
>()("@outer/distro/TaskPlaceAuthority") {}

export function checkedPlaceComputer(
  authority: Pick<TaskPlaceAuthorityApi, "localComputerId">,
  check: Pick<TaskPlaceCheck, "attachment" | "choice" | "declaration">,
) {
  const computer =
    check.attachment?.computer.computerId ??
    check.choice.host?.computerId ??
    check.declaration?.host.computerId
  return computer === undefined
    ? authority.localComputerId
    : Effect.succeed(computer)
}

export const LastRanAttemptReads = Context.Reference<Set<string> | null>(
  "@outer/distro/LastRanAttemptReads",
  { defaultValue: () => null },
)

function lookupError(message: string) {
  return (cause: unknown) => new TaskPlaceLookupError({ message, cause })
}

function taskExecutorKind(task: Pick<TaskView, "executor">): TaskExecutorKind {
  return task.executor?.kind === "program" ? "program" : "agent"
}

function spaceListOf(task: Pick<TaskView, "executor">) {
  return taskExecutorKind(task) === "agent" ? "agents" : "programs"
}

function onlyHostOf(
  places: SpacePlaces | null,
  entry: TaskPlaceEntry,
  thisComputer: string,
): TaskPlaceEntry {
  if (entry.host !== undefined) return entry
  const computers = new Set(
    (places?.attached ?? []).flatMap((attachment) =>
      attachment.placeId === entry.placeId
        ? [attachment.computer.computerId]
        : [],
    ),
  )
  const [computerId] = computers
  return computerId === undefined ||
    computers.size > 1 ||
    computerId === thisComputer
    ? entry
    : { placeId: entry.placeId, host: { computerId } }
}

function chosenEntryHere(input: {
  readonly places: SpacePlaces | null
  readonly offered: OfferedPlaces
  readonly entry: TaskPlaceEntry
  readonly thisComputer: string
}): TaskPlaceEntry {
  return entryOnHolder(
    input.offered,
    offeredFor(input.offered, input.entry) === null
      ? onlyHostOf(input.places, input.entry, input.thisComputer)
      : input.entry,
    input.thisComputer,
  )
}

export function taskRunsIsolatedOnly(task: Pick<TaskView, "place">) {
  return task.place?.withoutWorkspace === true
}

function namedComputers(
  entries: ReadonlyArray<TaskPlaceEntry>,
  removed: ReadonlyMap<string, string>,
) {
  if (entries.length === 0) return null
  const names = entries.map((entry) =>
    entry.host === undefined ? undefined : removed.get(entry.host.computerId),
  )
  return names.every((name) => name !== undefined) ? [...new Set(names)] : null
}

function chosenComputersRemoved(
  names: ReadonlyArray<string>,
): PlaceCheckRefusal {
  const [only, ...more] = names
  const named =
    more.length === 0
      ? `${only ?? "the computer it named"}, which was`
      : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}, which were`
  return {
    reason: "nothing_can_run",
    placeId: null,
    message: `This Task was chosen to work only in places on ${named} removed from your computers, so its tool calls have no place left to run. Ask again in a new Task: it works in the places its Space has now.`,
  }
}

function onRemovedComputer(input: {
  readonly placeId: string
  readonly computerId: string | undefined
  readonly removed: ReadonlyMap<string, string>
  readonly chosen: boolean
}): PlaceCheckRefusal | null {
  const name =
    input.computerId === undefined
      ? undefined
      : input.removed.get(input.computerId)
  if (name === undefined) return null
  return input.chosen
    ? {
        reason: "place_not_offered",
        placeId: input.placeId,
        message: `The ${input.placeId} place in this Task's list is on ${name}, which was removed from your computers, so nothing runs there.`,
      }
    : {
        reason: "place_not_offered_yet",
        placeId: input.placeId,
        message: `The ${input.placeId} place in this list is on ${name}, which was removed from your computers, so nothing runs there now. The Task starts once another place in this Space's list can run it.`,
      }
}

function prewarmNetworkPlaces(input: {
  readonly attached: ReadonlyArray<SpacePlaceAttachment>
  readonly offered: OfferedPlaces
  readonly declaration: OfferedPlace | null
}) {
  const sandbox = input.declaration
  if (sandbox === null) return []
  return input.attached.flatMap((attachment) => {
    const declaration = input.offered.get(
      placeKey(attachment.placeId, attachment.computer.computerId),
    )
    return declaration !== undefined &&
      declaration.host.computerId === sandbox.host.computerId &&
      declaration.sharesInstance === true &&
      declaration.pluginId === sandbox.pluginId
      ? [{ attachment, declaration }]
      : []
  })
}

type PrewarmReach = {
  readonly commandNetwork: boolean
  readonly network: SpaceNetworkPosture
}

const PREWARM_POSTURE_REACH = {
  locked: 1,
  open: 2,
  direct: 3,
} as const satisfies Readonly<Record<SpaceNetworkPosture, number>>

const prewarmReachOf = (reach: PrewarmReach) =>
  reach.commandNetwork ? PREWARM_POSTURE_REACH[reach.network] : 0

const narrowestPrewarmReach = (
  reaches: ReadonlyArray<PrewarmReach>,
): PrewarmReach =>
  reaches.reduce<PrewarmReach | undefined>(
    (narrowest, reach) =>
      narrowest === undefined ||
      prewarmReachOf(reach) < prewarmReachOf(narrowest)
        ? reach
        : narrowest,
    undefined,
  ) ?? { commandNetwork: false, network: "locked" }

function taskPlaceAt(input: {
  readonly task: Pick<
    TaskView,
    "place" | "executor" | "standing" | "declaration"
  >
  readonly places: SpacePlaces | null
  readonly product: ProductPlaceRules
  readonly offered: OfferedPlaces
  readonly author: OwnerPrincipalRef | null
  readonly authorIsMember?: boolean
  readonly listChosen: boolean
  readonly thisComputer: string
}):
  | { readonly kind: "pinned"; readonly choice: TaskPlaceChoice }
  | { readonly kind: "refused"; readonly refusal: PlaceCheckRefusal } {
  const list = input.task.place?.list
  const chosen = chosenPlaceChoice(
    list === undefined
      ? undefined
      : {
          list: list.map((entry) =>
            chosenEntryHere({
              places: input.places,
              offered: input.offered,
              entry,
              thisComputer: input.thisComputer,
            }),
          ),
        },
  )
  return chosen !== undefined
    ? { kind: "pinned", choice: chosen }
    : pinTaskPlace({
        places: input.places,
        product: input.product,
        requested: undefined,
        offered: input.offered,
        executor: taskExecutorKind(input.task),
        author: input.author,
        authorIsMember: input.authorIsMember,
        isolatedOnly: taskRunsIsolatedOnly(input.task),
        listChosen: input.listChosen,
        declaredByPlugin: input.task.declaration?.plugin !== undefined,
        thisComputer: input.thisComputer,
      })
}

function taskNeeds(
  task: Pick<TaskView, "executor" | "tools">,
): ReadonlyArray<PlaceFeature> {
  return [
    ...(task.tools?.length === 0 || onlyGatewayReadOnlyTools(task.tools)
      ? []
      : ["tools" as const]),
    executorFeature(taskExecutorKind(task)),
  ]
}

function listedEntry(
  pinned: TaskPlaceChoice,
  ran: { readonly placeId: string; readonly computerId: string },
) {
  return taskPlaceEntries(pinned).find(
    (entry) =>
      entry.placeId === ran.placeId &&
      (entry.host === undefined || entry.host.computerId === ran.computerId),
  )
}

type FailedStart = {
  readonly placeId: string
  readonly computerId: string
}

export function notFailedToStart<Entry extends Pick<TaskPlaceCheck, "choice">>(
  entries: ReadonlyArray<Entry>,
  failed: ReadonlyArray<FailedStart>,
) {
  return entries.filter(
    (entry) =>
      !failed.some(
        (start) =>
          start.placeId === entry.choice.placeId &&
          (entry.choice.host === undefined ||
            entry.choice.host.computerId === start.computerId),
      ),
  )
}

export function launchCandidates<
  Entry extends Pick<TaskPlaceCheck, "choice" | "declaration" | "refusal">,
>(entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> {
  return entries.filter(
    (entry) => entry.refusal === null && entry.declaration?.available !== false,
  )
}

type LeftJoinedState = "away" | "gone"

const downWhileLeft = (
  task: Pick<TaskView, "executor">,
): ReadonlyArray<LeftJoinedState> =>
  taskExecutorDeclares(task.executor).runsWithoutModel
    ? ["away"]
    : ["away", "gone"]

export const taskPlaceAuthorityLayer = Layer.effect(
  TaskPlaceAuthority,
  Effect.gen(function* () {
    const attachments = yield* SpacePlaceAttachments
    const rulesStore = yield* SpaceRulesStore
    const tasks = yield* OuterTaskRepository
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    const interactionRecords = yield* Effect.serviceOption(
      OuterInteractionRepository,
    )
    const crypto = yield* Effect.serviceOption(Crypto.Crypto)
    const product = attachments.product
    const space = attachments.forSpace

    const declarations = attachments.declarations

    const withLeftJoined = (
      input: {
        readonly spaceId: string
        readonly current: TaskPlaceSpace
        readonly offered: OfferedPlaces
      },
      downWhile: ReadonlyArray<LeftJoinedState>,
    ) =>
      Effect.gen(function* () {
        const left = Option.isNone(database)
          ? []
          : (yield* leftJoinedPlacesIn(input.spaceId).pipe(
              Effect.provideService(SqliteGatewayDatabase, database.value),
            )).filter((place) => downWhile.includes(place.state))
        const places = input.current.places
        if (left.length === 0 || places === null) return input
        const thisComputer = yield* attachments.localComputerId
        const owner = yield* attachments.hostOwner
        const hostName =
          (yield* attachments.computers).find(
            (computer) => computer.computerId === thisComputer,
          )?.name ?? thisComputer
        const offered = new Map(input.offered)
        const attached = [...places.attached]
        for (const place of left) {
          const placeId = place.declaration.placeId
          const key = placeKey(placeId, thisComputer)
          if (offered.has(key)) continue
          offered.set(key, {
            ...place.declaration,
            owner,
            host: { computerId: thisComputer },
            hostName,
            available: false,
            confinement: "vm_confined",
            joined: {
              spaceId: input.spaceId,
              placeId,
              labels: place.labels,
              state: place.state,
            },
          })
          if (
            !attached.some(
              (attachment) =>
                attachment.placeId === placeId &&
                attachment.computer.computerId === thisComputer,
            )
          )
            attached.push({
              placeId,
              computer: { computerId: thisComputer },
              ownedBy: null,
            })
        }
        return {
          spaceId: input.spaceId,
          current: {
            ...input.current,
            places: {
              ...places,
              attached: sortedSpacePlaceAttachments(attached),
            },
          },
          offered,
        }
      })

    const placesFor = (input: {
      readonly spaceId: string
      readonly task: SpacePlaceTaskPin | undefined
      readonly downWhile: ReadonlyArray<LeftJoinedState>
    }) =>
      Effect.gen(function* () {
        const found = {
          spaceId: input.spaceId,
          current: yield* space(input.spaceId, input.task),
          offered: yield* declarations,
        }
        return input.downWhile.length === 0
          ? found
          : yield* withLeftJoined(found, input.downWhile)
      })

    const authorIsMember = (
      spaceId: string,
      person: OwnerPrincipalRef | null,
    ) =>
      Option.isNone(database) || person?.kind !== "context_identity"
        ? Effect.succeed(false)
        : spaceStanding(database.value, {
            spaceId,
            contextIdentityId: person.contextIdentityId,
          }).pipe(
            Effect.map((standing) => standing !== null),
            Effect.mapError(
              (cause) =>
                new SpacePlaceLookupError({
                  message: `The current membership of Task's author in Space ${spaceId} could not be read.`,
                  cause,
                }),
            ),
          )

    const currentRules = (spaceId: string) =>
      rulesStore.current(spaceId).pipe(
        Effect.map((view): SpaceRules | null => view.file),
        Effect.catchIf(
          (cause) => cause.code === "rules_missing",
          () => Effect.succeed(null),
        ),
        Effect.mapError(
          (cause) =>
            new SpacePlaceLookupError({
              message: `The permissions of Space ${spaceId}'s places could not be read.`,
              cause,
            }),
        ),
      )

    const setupWaits = (input: {
      readonly spaceId: string
      readonly declaration: OfferedPlace | null
      readonly thisComputer: string
    }) =>
      Effect.gen(function* () {
        const vmSetups = yield* Effect.serviceOption(VmSetupService)
        return Option.isNone(vmSetups) ||
          input.declaration === null ||
          input.declaration.confinement !== "vm_confined" ||
          !input.declaration.available ||
          input.declaration.host.computerId !== input.thisComputer
          ? false
          : yield* vmSetups.value
              .readiness({
                spaceId: input.spaceId,
                placeId: input.declaration.placeId,
              })
              .pipe(
                Effect.map((readiness) => readiness.waits),
                Effect.catch((cause) =>
                  Effect.logWarning(
                    "Whether a Space's VM setup is built could not be read, so its VM takes Tasks as if it were.",
                    { spaceId: input.spaceId, cause },
                  ).pipe(Effect.as(false)),
                ),
              )
      })

    const setUpFor = (input: {
      readonly spaceId: string
      readonly declaration: OfferedPlace | null
      readonly thisComputer: string
    }) =>
      setupWaits(input).pipe(
        Effect.map((waits) =>
          waits && input.declaration !== null
            ? {
                declaration: { ...input.declaration, available: false },
                waitsForSetup: true,
              }
            : { declaration: input.declaration, waitsForSetup: false },
        ),
      )

    const commandNetworkOf = (input: {
      readonly policy: EffectiveManagedPolicy | null
      readonly rules: SpaceRules | null
      readonly choice: TaskPlaceChoice
      readonly attachment: SpacePlaceAttachment | null
      readonly declaration: OfferedPlace | null
    }) =>
      checkedPlaceComputer(attachments, input).pipe(
        Effect.map(
          (computer) =>
            spacePlacePermission({
              rules: input.rules,
              placeId: input.choice.placeId,
              computer,
              declared: input.declaration ?? undefined,
              cap: managedCap(input.policy, input.declaration),
            }).webAccess.commandNetwork,
        ),
      )

    const prewarmReach = (input: {
      readonly policy: EffectiveManagedPolicy | null
      readonly rules: SpaceRules | null
      readonly attached: ReadonlyArray<SpacePlaceAttachment>
      readonly offered: OfferedPlaces
      readonly declaration: OfferedPlace | null
      readonly choiceAt: (attachment: SpacePlaceAttachment) => TaskPlaceChoice
    }) =>
      Effect.forEach(
        prewarmNetworkPlaces(input),
        ({ attachment, declaration }) =>
          commandNetworkOf({
            policy: input.policy,
            rules: input.rules,
            choice: input.choiceAt(attachment),
            attachment,
            declaration,
          }).pipe(
            Effect.map(
              (commandNetwork): PrewarmReach => ({
                commandNetwork,
                network: commandNetwork
                  ? (attachment.network ??
                    declaration.defaultNetwork ??
                    SPACE_NETWORK_POSTURE_DEFAULT)
                  : "locked",
              }),
            ),
          ),
      ).pipe(Effect.map(narrowestPrewarmReach))

    const managedPolicies = yield* ManagedPolicy
    const hostedHomes = (
      owner: OwnerPrincipalRef,
      existingWork: "finishes_handing_over" | "homes_only",
    ) =>
      owner.kind !== "collective" || Option.isNone(database)
        ? Effect.undefined
        : Clock.currentTimeMillis.pipe(
            Effect.flatMap((now) =>
              readCollectiveHomes({
                database: database.value,
                collectiveContextId: owner.collectiveContextId,
                at: new Date(now).toISOString(),
              }),
            ),
            Effect.map((held) =>
              held === null
                ? undefined
                : (computerId: string) =>
                    held.homes.includes(computerId) ||
                    (existingWork === "finishes_handing_over" &&
                      held.draining.some(
                        (row) => row.computerId === computerId,
                      )),
            ),
            Effect.mapError(
              (cause) =>
                new SpacePlaceLookupError({
                  message: "The computers a collective owns could not be read.",
                  cause,
                }),
            ),
          )

    const checkIn = (
      input: Parameters<TaskPlaceAuthorityApi["check"]>[0],
      downWhile: ReadonlyArray<LeftJoinedState>,
    ) =>
      Effect.gen(function* () {
        const { current, offered } = yield* placesFor({
          spaceId: input.spaceId,
          task: input.task,
          downWhile,
        })
        const rules = yield* currentRules(input.spaceId)
        const thisComputer = yield* attachments.localComputerId
        const setUp = yield* setUpFor({
          spaceId: input.spaceId,
          declaration: offeredFor(offered, input.choice),
          thisComputer,
        })
        const declaration = setUp.declaration
        const attachment =
          current.places?.attached.find(
            (candidate) =>
              candidate.placeId === input.choice.placeId &&
              (input.choice.host === undefined ||
                candidate.computer.computerId === input.choice.host.computerId),
          ) ?? null
        const managedPolicy = (yield* managedPolicies.forSpaceOwner(
          current.owner,
        )).policy
        const reach =
          input.prewarm === true && attachment === null
            ? yield* prewarmReach({
                policy: managedPolicy,
                rules,
                attached: current.places?.attached ?? [],
                offered,
                declaration,
                choiceAt: (held) => ({
                  ...input.choice,
                  placeId: held.placeId,
                  host: held.computer,
                }),
              })
            : null
        const commandNetwork =
          reach?.commandNetwork ??
          (yield* commandNetworkOf({
            policy: managedPolicy,
            rules,
            choice: input.choice,
            attachment,
            declaration,
          }))
        return {
          managedPolicy,
          space: current,
          author: input.author,
          choice: input.choice,
          attachment,
          network:
            reach?.network ??
            (commandNetwork
              ? (attachment?.network ??
                declaration?.defaultNetwork ??
                SPACE_NETWORK_POSTURE_DEFAULT)
              : "locked"),
          commandNetwork,
          prewarm: input.prewarm === true,
          declaration,
          refusal: yield* joinedPlaceLeftOrNull({
            spaceId: input.spaceId,
            refusal: checkPlaceChoice({
              places: current.places,
              product,
              placeId: input.choice.placeId,
              host: input.choice.host,
              declaration,
              author: input.author,
              authorIsMember: yield* authorIsMember(
                input.spaceId,
                input.author,
              ),
              isolatedOnly: input.isolatedOnly,
              needs: input.needs,
              thisComputer,
              whoMayRun: whoMayRunIn(rules),
              mayHost: yield* hostedHomes(
                current.owner,
                "finishes_handing_over",
              ),
              managedPlaceDenial: managedPlaceDenialOf(managedPolicy),
              prewarm: input.prewarm,
            }),
          }),
          waitsForSetup: setUp.waitsForSetup,
        }
      })

    const check: TaskPlaceAuthorityApi["check"] = (input) => checkIn(input, [])

    const liveNetwork: TaskPlaceAuthorityApi["liveNetwork"] = (input) =>
      Effect.gen(function* () {
        const choice: TaskPlaceChoice = {
          placeId: input.placeId,
          host: { computerId: input.computerId },
          source: "chosen",
        }
        const current = yield* space(input.spaceId)
        const offered = yield* declarations
        const rules = yield* currentRules(input.spaceId)
        const declaration = offeredFor(offered, choice)
        const attachment =
          current.places?.attached.find(
            (candidate) =>
              candidate.placeId === input.placeId &&
              candidate.computer.computerId === input.computerId,
          ) ?? null
        const managedPolicy = (yield* managedPolicies.forSpaceOwner(
          current.owner,
        )).policy
        const reach =
          input.prewarm === true && attachment === null
            ? yield* prewarmReach({
                policy: managedPolicy,
                rules,
                attached: current.places?.attached ?? [],
                offered,
                declaration,
                choiceAt: (held) => ({
                  ...choice,
                  placeId: held.placeId,
                  host: held.computer,
                }),
              })
            : null
        const commandNetwork =
          reach?.commandNetwork ??
          (yield* commandNetworkOf({
            policy: managedPolicy,
            rules,
            choice,
            attachment,
            declaration,
          }))
        return {
          commandNetwork,
          network:
            reach?.network ??
            (commandNetwork
              ? (attachment?.network ??
                declaration?.defaultNetwork ??
                SPACE_NETWORK_POSTURE_DEFAULT)
              : "locked"),
        }
      })

    const refused = (refusal: PlaceCheckRefusal) =>
      Effect.fail(
        new TaskPlaceRefusedError({ refusal, message: refusal.message }),
      )

    const joinedPlaceLeft = (input: {
      readonly spaceId: string
      readonly refusal: PlaceCheckRefusal
    }) =>
      input.refusal.reason !== "place_not_attached" ||
      input.refusal.placeId === null ||
      Option.isNone(database)
        ? Effect.succeed(input.refusal)
        : joinedPlaceLeftSentence({
            spaceId: input.spaceId,
            placeId: input.refusal.placeId,
          }).pipe(
            Effect.provideService(SqliteGatewayDatabase, database.value),
            Effect.map((message) =>
              message === undefined
                ? input.refusal
                : { ...input.refusal, message },
            ),
          )

    const joinedPlaceLeftOrNull = (input: {
      readonly spaceId: string
      readonly refusal: PlaceCheckRefusal | null
    }) =>
      input.refusal === null
        ? Effect.succeed(null)
        : joinedPlaceLeft({ spaceId: input.spaceId, refusal: input.refusal })

    const notAttachedOnHolder = (input: {
      readonly refusal: PlaceCheckRefusal
      readonly requested: ReadonlyArray<TaskPlaceEntry>
      readonly places: SpacePlaces | null
      readonly thisComputer: string
    }) =>
      Effect.gen(function* () {
        const placeId = input.refusal.placeId
        if (
          input.refusal.reason !== "place_not_attached" ||
          !input.requested.some(
            (entry) => entry.placeId === placeId && entry.host === undefined,
          )
        )
          return input.refusal
        const names = new Map(
          (yield* attachments.computers).map((computer) => [
            computer.computerId,
            computer.name,
          ]),
        )
        const elsewhere = [
          ...new Set(
            (input.places?.attached ?? []).flatMap((attachment) =>
              attachment.placeId === placeId &&
              attachment.computer.computerId !== input.thisComputer
                ? [
                    names.get(attachment.computer.computerId) ??
                      attachment.computer.computerId,
                  ]
                : [],
            ),
          ),
        ]
        return elsewhere.length === 0
          ? input.refusal
          : {
              ...input.refusal,
              message: `A place named without a computer runs on the computer that holds the Task, and the ${placeId} place is not attached to this Space on this computer. It is attached on ${elsewhere.join(" and ")}: name that computer to run it there.`,
            }
      })

    const pin: TaskPlaceAuthorityApi["pin"] = (input) =>
      Effect.gen(function* () {
        const current = yield* space(input.spaceId)
        const offered = yield* declarations
        const thisComputer = yield* attachments.localComputerId
        const requested = input.requested
        const resolved =
          requested === undefined
            ? undefined
            : resolveRequestedEntries({
                requested: [
                  requested.computer === undefined
                    ? { placeId: requested.placeId }
                    : {
                        placeId: requested.placeId,
                        computer: requested.computer,
                      },
                  ...(requested.fallbacks ?? []),
                ],
                computers: yield* attachments.computers,
              })
        if (resolved?.kind === "refused")
          return yield* refused(resolved.refusal)
        const requestedEntries = resolved?.entries.map((entry) =>
          offeredFor(offered, entry) === null
            ? onlyHostOf(current.places, entry, thisComputer)
            : entry,
        )
        const pinned = pinTaskPlace({
          places: current.places,
          product,
          requested: requestedEntries?.map((entry) =>
            entryOnHolder(offered, entry, thisComputer),
          ),
          offered,
          executor: input.executor ?? "agent",
          author: input.author,
          authorIsMember: yield* authorIsMember(input.spaceId, input.author),
          isolatedOnly: input.isolatedOnly,
          thisComputer,
          mayHost: yield* hostedHomes(current.owner, "homes_only"),
          managedPlaceDenial: managedPlaceDenialOf(
            (yield* managedPolicies.forSpaceOwner(current.owner)).policy,
          ),
          listChosen:
            current.chosen[
              input.executor === "program" ? "programs" : "agents"
            ] !== null,
          declaredByPlugin: input.declaredByPlugin,
          prewarm: input.prewarm,
        })
        if (pinned.kind === "refused")
          return yield* refused(
            yield* joinedPlaceLeft({
              spaceId: input.spaceId,
              refusal:
                requestedEntries === undefined
                  ? pinned.refusal
                  : yield* notAttachedOnHolder({
                      refusal: pinned.refusal,
                      requested: requestedEntries,
                      places: current.places,
                      thisComputer,
                    }),
            }),
          )
        const choice =
          requestedEntries === undefined
            ? pinned.choice
            : (chosenPlaceChoice({ list: requestedEntries }) ?? pinned.choice)
        const named = (entry: TaskPlaceEntry) =>
          offeredFor(offered, entry)?.joined === undefined ||
          (requestedEntries ?? []).some(
            (requestedEntry) => requestedEntry.placeId === entry.placeId,
          )
        if (!named(choice))
          return yield* refused({
            reason: "place_not_attached",
            placeId: choice.placeId,
            message: joinedPlaceUnnamed(
              offeredFor(offered, choice)?.displayName ?? choice.placeId,
            ),
          })
        return choice.fallbacks === undefined
          ? choice
          : { ...choice, fallbacks: choice.fallbacks.filter(named) }
      })

    const readTask = (taskId: string) =>
      tasks
        .getTask(taskId)
        .pipe(
          Effect.mapError(
            lookupError(`Task ${taskId} could not be read for its place.`),
          ),
        )

    const pinForTask: TaskPlaceAuthorityApi["pinForTask"] = (
      taskId,
      requested,
    ) =>
      Effect.gen(function* () {
        const task = yield* readTask(taskId)
        if (Option.isNone(task))
          return yield* new TaskPlaceLookupError({
            message: `Task ${taskId} could not be read to pin a place.`,
          })
        return yield* pin({
          spaceId: task.value.identity.spaceId,
          author: personRef(task.value.identity.personId),
          requested,
          executor: taskExecutorKind(task.value),
          isolatedOnly: taskRunsIsolatedOnly(task.value),
        })
      })

    const declaredAuthor = (input: {
      readonly task: Pick<TaskRecord, "taskId" | "rootRef" | "declaration">
      readonly entry: TaskPlaceEntry
      readonly offered: OfferedPlaces
      readonly fallback: OwnerPrincipalRef | null
    }) =>
      Effect.gen(function* () {
        const kept = { author: input.fallback, unapproved: false }
        const owner = offeredFor(input.offered, input.entry)
        if (owner === null || !runsAsItsOwner(owner) || owner.owner === null)
          return kept
        if (input.task.declaration === undefined) return kept
        if (
          Option.isNone(database) ||
          Option.isNone(interactionRecords) ||
          Option.isNone(crypto)
        )
          return { author: null, unapproved: true }
        const target = {
          placeId: input.entry.placeId,
          owner: owner.owner,
          declaration: owner,
        }
        return yield* Effect.gen(function* () {
          const root = yield* spaceAuthoredRoot(input.task)
          if (Option.isNone(root)) return kept
          const member = root.value.declaration.member
          if (member !== undefined && member !== target.owner.contextIdentityId)
            return kept
          return (yield* machineApproved({ root: root.value, target }))
            ? { author: owner.owner, unapproved: false }
            : { author: null, unapproved: true }
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, database.value),
          Effect.provideService(
            OuterInteractionRepository,
            interactionRecords.value,
          ),
          Effect.provideService(Crypto.Crypto, crypto.value),
          Effect.mapError(
            lookupError(
              `The approval for Task ${input.task.taskId} to run on a person's computer could not be read.`,
            ),
          ),
        )
      })

    const checkTaskIn = (
      taskId: string,
      choice: TaskPlaceChoice | undefined,
      rules: "current-rules" | undefined,
      leftIsDown: boolean,
    ) =>
      Effect.gen(function* () {
        const task = yield* readTask(taskId)
        if (Option.isNone(task)) {
          const grant = yield* OfflinePlace
          return grant?.fresh &&
            taskId === grant.taskId &&
            choice?.placeId === grant.placeId &&
            choice.host?.computerId ===
              grant.check.declaration?.host.computerId &&
            (yield* grant.valid)
            ? grant.check
            : null
        }
        const offered = yield* declarations
        const writer = personRef(task.value.identity.personId)
        const listed = Effect.gen(function* () {
          const here = yield* space(task.value.identity.spaceId, {
            rules: task.value.rules,
            standing: task.value.standing === true,
          })
          const resolved = taskPlaceAt({
            task: task.value,
            places: here.places,
            product,
            offered,
            author: writer,
            authorIsMember: yield* authorIsMember(
              task.value.identity.spaceId,
              writer,
            ),
            listChosen: here.chosen[spaceListOf(task.value)] !== null,
            thisComputer: yield* attachments.localComputerId,
          })
          return resolved.kind === "refused" ? null : resolved.choice
        })
        const chosen = choice ?? (yield* listed)
        if (chosen === null) return null
        const prewarm = task.value.declaration?.plugin === PREWARM_PLUGIN_ID
        const approval = yield* declaredAuthor({
          task: task.value,
          entry: chosen,
          offered,
          fallback: writer,
        })
        const checkedEntry = yield* checkIn(
          {
            spaceId: task.value.identity.spaceId,
            task: {
              rules: rules === "current-rules" ? undefined : task.value.rules,
              standing: task.value.standing === true,
            },
            author: approval.author,
            choice: chosen,
            isolatedOnly: taskRunsIsolatedOnly(task.value),
            needs: taskNeeds(task.value),
            prewarm,
          },
          leftIsDown ? downWhileLeft(task.value) : [],
        )
        return approval.unapproved
          ? {
              ...checkedEntry,
              refusal: declaredTaskNotApproved(chosen.placeId),
            }
          : checkedEntry
      })

    const checkTask: TaskPlaceAuthorityApi["checkTask"] = (
      taskId,
      choice,
      rules,
    ) => checkTaskIn(taskId, choice, rules, false)

    const reservedOn: TaskPlaceAuthorityApi["attemptRunsOn"] = (attemptId) =>
      Effect.gen(function* () {
        const placements = yield* Effect.serviceOption(
          SurfacePlacementRepository,
        )
        if (
          Option.isNone(placements) ||
          placements.value.getReservationRequest === undefined
        )
          return undefined
        const request = yield* placements.value
          .getReservationRequest(`execution-surface-reservation:${attemptId}`)
          .pipe(
            Effect.mapError(
              lookupError(
                `The surface Attempt ${attemptId} was placed on could not be read.`,
              ),
            ),
          )
        return request === null
          ? undefined
          : {
              placeId: request.offer.profile.place.placeId,
              computerId: request.offer.targetComputer.computerId,
            }
      })

    const checkAttempt: TaskPlaceAuthorityApi["checkAttempt"] = (input) =>
      Effect.gen(function* () {
        const task = yield* readTask(input.taskId)
        if (Option.isNone(task)) return null
        const order = yield* launchOrder(input.taskId)
        const pinned = order?.pinned ?? undefined
        const recorded = task.value.attempts.find(
          (attempt) => attempt.attemptId === input.attemptId,
        )?.place
        const ranOn = input.ranOn ?? (yield* reservedOn(input.attemptId))
        if (
          (recorded?.placeId ?? ranOn?.placeId) === UNPLACED_PLACE &&
          order?.refusal?.reason === "no_place_attached"
        ) {
          const unplaced = yield* check({
            spaceId: task.value.identity.spaceId,
            task: {
              rules: task.value.rules,
              standing: task.value.standing === true,
            },
            author: personRef(task.value.identity.personId),
            choice: { placeId: UNPLACED_PLACE, source: "default" },
            isolatedOnly: taskRunsIsolatedOnly(task.value),
            needs: taskNeeds(task.value),
          })
          return {
            ...unplaced,
            attachment: null,
            declaration: null,
            refusal: null,
          }
        }
        if (recorded !== undefined || ranOn === undefined || !pinned)
          return yield* checkTaskIn(input.taskId, recorded, undefined, true)
        const listed = listedEntry(pinned, ranOn)
        const checked = yield* checkTaskIn(
          input.taskId,
          attemptPlaceChoice(pinned, {
            placeId: ranOn.placeId,
            host: { computerId: ranOn.computerId },
          }),
          undefined,
          true,
        )
        return checked === null || listed !== undefined
          ? checked
          : {
              ...checked,
              refusal: {
                reason: "place_not_attached" as const,
                placeId: ranOn.placeId,
                message: `${placeKey(ranOn.placeId, ranOn.computerId)} is not in this Task's list of places.`,
              },
            }
      })

    const launchOrder: TaskPlaceAuthorityApi["launchOrder"] = (
      taskId,
      options,
    ) =>
      Effect.gen(function* () {
        const launched = yield* tasks
          .getTaskLaunch(taskId)
          .pipe(
            Effect.mapError(
              lookupError(
                `Task ${taskId} could not be read for its launch order.`,
              ),
            ),
          )
        if (Option.isNone(launched)) return null
        const { list: _list, ...unlisted } = launched.value.place ?? {}
        const value: TaskLaunchRecord =
          options?.spaceList === true
            ? { ...launched.value, place: unlisted }
            : launched.value
        const task = { value }
        const writer = personRef(task.value.identity.personId)
        const { current: underItsRules, offered } = yield* placesFor({
          spaceId: task.value.identity.spaceId,
          task: {
            rules: task.value.rules,
            standing: task.value.standing === true,
          },
          downWhile: downWhileLeft(task.value),
        })
        const rules = yield* currentRules(task.value.identity.spaceId)
        const thisComputer = yield* attachments.localComputerId
        const needs = taskNeeds(task.value)
        const isolatedOnly = taskRunsIsolatedOnly(task.value)
        const priorAttemptIds = task.value.priorAttemptIds
        const spaceList = spaceListOf(task.value)
        const writerIsMember = yield* authorIsMember(
          task.value.identity.spaceId,
          writer,
        )
        const whoMayRun = whoMayRunIn(rules)
        const current = underItsRules
        const chosenList = task.value.place?.list?.map((entry) =>
          chosenEntryHere({
            places: current.places,
            offered,
            entry,
            thisComputer,
          }),
        )
        const removed = yield* attachments.removedComputers([
          ...(chosenList ?? []).flatMap((entry) =>
            entry.host === undefined ? [] : [entry.host.computerId],
          ),
          ...(current.places?.attached ?? []).map(
            (attachment) => attachment.computer.computerId,
          ),
        ])
        const chosenRemoved =
          chosenList === undefined ? null : namedComputers(chosenList, removed)
        const resolved =
          chosenRemoved !== null
            ? {
                kind: "refused" as const,
                refusal: chosenComputersRemoved(chosenRemoved),
              }
            : taskPlaceAt({
                task:
                  chosenList === undefined
                    ? task.value
                    : {
                        ...task.value,
                        place: {
                          ...task.value.place,
                          list: chosenList,
                        },
                      },
                places: current.places,
                product,
                offered,
                author: writer,
                authorIsMember: writerIsMember,
                listChosen: current.chosen[spaceList] !== null,
                thisComputer,
              })
        if (resolved.kind === "refused")
          return {
            pinned: null,
            refusal: resolved.refusal,
            needs,
            offered,
            entries: [],
            isolatedOnly,
            priorAttemptIds,
            thisComputer,
            whoMayRun,
            authorIsMember: writerIsMember,
          }
        const pinned = resolved.choice
        const entries = yield* Effect.forEach(
          taskPlaceEntries(pinned),
          (entry) =>
            Effect.gen(function* () {
              const approval = yield* declaredAuthor({
                task: task.value,
                entry,
                offered,
                fallback: writer,
              })
              const entryAuthor = approval.author
              const choice = attemptPlaceChoice(pinned, entry)
              const setUp = yield* setUpFor({
                spaceId: task.value.identity.spaceId,
                declaration: offeredFor(offered, entry),
                thisComputer,
              })
              const declaration = setUp.declaration
              const attachment =
                current.places?.attached.find(
                  (candidate) =>
                    candidate.placeId === entry.placeId &&
                    (entry.host === undefined ||
                      candidate.computer.computerId === entry.host.computerId),
                ) ?? null
              const managedPolicy = (yield* managedPolicies.forSpaceOwner(
                current.owner,
              )).policy
              const prewarm =
                task.value.declaration?.plugin === PREWARM_PLUGIN_ID
              const reach =
                prewarm && attachment === null
                  ? yield* prewarmReach({
                      policy: managedPolicy,
                      rules,
                      attached: current.places?.attached ?? [],
                      offered,
                      declaration,
                      choiceAt: (held) =>
                        attemptPlaceChoice(pinned, {
                          placeId: held.placeId,
                          host: held.computer,
                        }),
                    })
                  : null
              const commandNetwork =
                reach?.commandNetwork ??
                (yield* commandNetworkOf({
                  policy: managedPolicy,
                  rules,
                  choice,
                  attachment,
                  declaration,
                }))
              return {
                managedPolicy,
                space: current,
                author: entryAuthor,
                choice,
                attachment,
                network: !commandNetwork
                  ? "locked"
                  : (reach?.network ??
                    attachment?.network ??
                    declaration?.defaultNetwork ??
                    SPACE_NETWORK_POSTURE_DEFAULT),
                commandNetwork,
                declaration,
                refusal: approval.unapproved
                  ? declaredTaskNotApproved(entry.placeId)
                  : yield* joinedPlaceLeftOrNull({
                      spaceId: task.value.identity.spaceId,
                      refusal:
                        onRemovedComputer({
                          placeId: entry.placeId,
                          computerId:
                            entry.host?.computerId ??
                            attachment?.computer.computerId,
                          removed,
                          chosen: pinned.source === "chosen",
                        }) ??
                        checkPlaceChoice({
                          places: current.places,
                          product,
                          placeId: entry.placeId,
                          host: entry.host,
                          declaration,
                          author: entryAuthor,
                          authorIsMember: yield* authorIsMember(
                            task.value.identity.spaceId,
                            entryAuthor,
                          ),
                          isolatedOnly,
                          needs,
                          thisComputer,
                          whoMayRun,
                          mayHost: yield* hostedHomes(
                            current.owner,
                            "finishes_handing_over",
                          ),
                          managedPlaceDenial:
                            managedPlaceDenialOf(managedPolicy),
                          prewarm:
                            task.value.declaration?.plugin ===
                            PREWARM_PLUGIN_ID,
                        }),
                    }),
                waitsForSetup: setUp.waitsForSetup,
              } satisfies TaskPlaceCheck
            }),
        )
        return {
          automatic:
            pinned.source === "default" &&
            task.value.place?.parentWorkspace === undefined
              ? current.chosen[spaceList] === null
                ? "ranked"
                : "ordered"
              : undefined,
          pinned,
          refusal: null,
          needs,
          offered,
          entries,
          isolatedOnly,
          priorAttemptIds,
          thisComputer,
          whoMayRun,
          authorIsMember: writerIsMember,
        }
      })

    const settingUpCheck: TaskPlaceAuthorityApi["settingUpCheck"] = ({
      spaceId,
      placeId,
      check,
    }) =>
      Effect.gen(function* () {
        const ready = { kind: "ready" } as const
        if (
          check === null ||
          check.refusal !== null ||
          check.declaration?.available === true
        )
          return ready
        if (!check.waitsForSetup) {
          const entry = yield* attachments.provisioning.entryOf(placeId)
          if (entry?.state === "provisioning")
            return {
              kind: "waits",
              building: "place",
              progress: provisioningProgress(entry),
            } as const
          return entry?.message !== undefined &&
            (entry.state === "failed" || entry.state === "needs_setup")
            ? ({ kind: "failed", failure: entry.message } as const)
            : ready
        }
        const vmSetups = yield* Effect.serviceOption(VmSetupService)
        if (Option.isNone(vmSetups)) return ready
        const wait = yield* vmSetups.value.callWait({
          spaceId,
          placeId,
        })
        return wait.kind === "failed"
          ? ({ kind: "failed", failure: wait.failure } as const)
          : wait.kind === "waits"
            ? ({
                kind: "waits",
                building: "setup",
                progress: wait.reason,
              } as const)
            : ready
      }).pipe(Effect.catch(() => Effect.succeed({ kind: "ready" } as const)))

    const settingUp: TaskPlaceAuthorityApi["settingUp"] = (taskId, choice) =>
      Effect.gen(function* () {
        const task = yield* readTask(taskId)
        if (Option.isNone(task)) return { kind: "ready" } as const
        const check = yield* checkTask(taskId, choice)
        return yield* settingUpCheck({
          spaceId: task.value.identity.spaceId,
          placeId: choice.placeId,
          check,
        })
      }).pipe(Effect.catch(() => Effect.succeed({ kind: "ready" } as const)))

    return TaskPlaceAuthority.of({
      managedPolicyOf: (spaceId) =>
        managedPolicies
          .forSpaceId(spaceId)
          .pipe(Effect.map((resolved) => resolved.policy)),
      product,
      computers: attachments.computers,
      localComputerId: attachments.localComputerId,
      settingUp,
      settingUpCheck,
      space,
      declarations,
      pin,
      pinForTask,
      check,
      liveNetwork,
      checkTask,
      attemptRunsOn: reservedOn,
      checkAttempt,
      launchOrder,
    })
  }),
)

function whoMayRunIn(
  rules: Pick<SpaceRules, "permissions"> | null,
): PlaceWhoMayRun {
  return (key) =>
    rules?.permissions.find(
      (entry) =>
        entry.placeId === key.placeId && entry.computer === key.computer,
    )?.whoMayRun ?? "owner"
}

function declaredTaskNotApproved(placeId: string): PlaceCheckRefusal {
  return {
    reason: "declared_task_not_approved",
    placeId,
    message: `A Task this Space declared runs on the ${placeId} place only once the person who owns it approves the declaration.`,
  }
}

export function launchRefusal(order: LaunchOrder) {
  if (order.refusal !== null) return order.refusal
  const refusals = order.entries.flatMap((candidate) =>
    candidate.refusal === null ? [] : [candidate.refusal],
  )
  return refusals.length === order.entries.length && refusals.length > 0
    ? refusals.length === 1 && refusals[0]!.reason !== "place_cannot_run"
      ? refusals[0]!
      : nothingCanRun({
          needs: order.needs,
          refusals,
          offered: order.offered,
          places: order.entries[0]?.space.places ?? null,
          author: order.entries[0]?.author ?? null,
          authorIsMember: order.authorIsMember,
          isolatedOnly: order.isolatedOnly,
          thisComputer: order.thisComputer,
          whoMayRun: order.whoMayRun,
        })
    : null
}

export function ownerWaitOf(order: LaunchOrder) {
  if (launchRefusal(order) === null) return undefined
  return (
    order.entries.find(
      (entry) =>
        entry.refusal?.reason === "place_not_open_to_author" ||
        entry.refusal?.reason === "place_not_on_collective_computer" ||
        entry.refusal?.reason === "place_not_allowed_by_policy" ||
        entry.refusal?.reason === "place_not_offered_yet",
    )?.refusal ?? undefined
  )
}

export function attemptPlaceLabel(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return Effect.gen(function* () {
    const authority = yield* Effect.serviceOption(TaskPlaceAuthority)
    if (Option.isNone(authority)) return undefined
    const checked = yield* authority.value
      .checkAttempt(input)
      .pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The Attempt's place could not be read, so its egress carries no place label.",
            { ...input, cause },
          ).pipe(Effect.as(null)),
        ),
      )
    return checked === null
      ? undefined
      : {
          spaceId: checked.space.spaceId,
          placeId: checked.choice.placeId,
        }
  })
}
