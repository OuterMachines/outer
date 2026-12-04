import {
  type OwnerPrincipalRef,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  type SpaceFolderId,
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import type { TaskView } from "@outer/gate/contracts/task"
import {
  TASK_BRANCH_PEER_PATH,
  TASK_BRANCH_SCHEMA_VERSION,
  type TaskBranchPeerAction,
  TaskBranchPeerRequestSchema,
} from "@outer/gate/contracts/task-branch"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { personRef } from "@outer/gate/contracts/context-identity"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import {
  branchVersionName,
  branchVersionNamed,
} from "#outer/folders/branch-versions"
import { ComputerKeyService } from "#outer/computers/computer-key"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { askComputer } from "#outer/fleet/computer-peer-request"
import { pullSpacesFirst } from "#outer/fleet/fleet-changes"
import { lawEntitles } from "#outer/fleet/seat-law"
import {
  type TaskBranchesApi,
  TaskBranchRefused,
} from "#outer/folders/branches/task-branches-api"
import {
  type BranchLine,
  type BranchStart,
  decodeBranchStart,
  encodeBranchStart,
  lineSaid,
} from "#outer/folders/branches/start"
import type { TaskPullHead } from "#outer/folders/branches/pulls"
import {
  liveCopiesOf,
  recordStartedFrom,
} from "#outer/folders/copy-on-edit/copies"
import { folderComputerOf } from "#outer/folders/folder-computer"
import { FolderHeadSeat } from "#outer/folders/folder-head-seat"
import { ForwardedFolderMerge } from "#outer/folders/folder-merge-authority"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { copiesBroughtFrom } from "#outer/fleet/harness-session-carry"
import { latestOwnAttempt } from "#outer/task/core/progress"
import { taskSeatRoute } from "#outer/journal/person-command"
import {
  admittedInSpace,
  retryOnAdmission,
} from "#outer/journal/records-admitted"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { TaskQueryService } from "#outer/task/queries/service"

const PEER_DEADLINE = "15 seconds"
const PEER_REPLY_DEADLINE = "2 minutes"
const VERSION_ARRIVES_WITHIN = "20 seconds"

export class TaskBranches extends Context.Service<
  TaskBranches,
  TaskBranchesApi
>()("@outer/distro/TaskBranches") {}

const nowIso = Clock.currentTimeMillis.pipe(
  Effect.map((millis) => new Date(millis).toISOString()),
)

const decodeFolderId = Schema.decodeUnknownEffect(SpaceFolderIdSchema)
const decodeVersionId = Schema.decodeUnknownEffect(SpaceFolderVersionIdSchema)

const refuse = (code: TaskBranchRefused["code"], message: string) =>
  new TaskBranchRefused({ code, message })

const asRefused = (message: string) => (cause: unknown) =>
  cause instanceof TaskBranchRefused
    ? cause
    : new TaskBranchRefused({
        code: "unsupported",
        message:
          cause instanceof Error && cause.message !== ""
            ? cause.message
            : message,
        cause,
      })

const branchSaid = (task: Pick<TaskView, "taskId" | "title">) =>
  task.title === undefined
    ? `Task ${task.taskId}'s branch`
    : `Task ${task.taskId}'s branch ("${task.title}")`

const isOpen = (task: Pick<TaskView, "settlement">) =>
  task.settlement?.lifecycle !== "terminal"

const makeTaskBranches = Effect.gen(function* () {
  const folders = yield* SpaceFolderRepository
  const runtime = yield* SpaceFolderRuntimeService
  const queries = yield* TaskQueryService
  const local = yield* LocalComputerIdentity
  const headSeats = yield* FolderHeadSeat
  const pairings = yield* OuterComputerPairingRepository
  const database = yield* SqliteGatewayDatabase
  const spaces = yield* Effect.serviceOption(SpaceRepository)
  const computerKey = yield* Effect.serviceOption(ComputerKeyService)
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof askComputer>>
    | Effect.Services<ReturnType<typeof taskSeatRoute>>
  >()
  const stored = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(Effect.provideService(SqliteGatewayDatabase, database))

  const taskNamed = (taskId: string) =>
    queries.getTask(taskId).pipe(
      Effect.mapError(asRefused(`Task ${taskId} could not be read.`)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.fail(
              refuse("missing", `Task ${taskId} is not on this computer.`),
            ),
          onSome: Effect.succeed,
        }),
      ),
    )

  const ownerOf = (taskId: string) =>
    queries.getTaskOwnerBinding(taskId).pipe(
      Effect.mapError(asRefused(`Task ${taskId}'s owner could not be read.`)),
      Effect.flatMap(
        (binding): Effect.Effect<OwnerPrincipalRef, TaskBranchRefused> =>
          binding === null
            ? Effect.fail(
                refuse("unsupported", `Task ${taskId}'s root has no owner.`),
              )
            : Effect.succeed(binding.ownerPrincipal),
      ),
    )

  const folderIdOf = (folderId: string) =>
    decodeFolderId(folderId).pipe(
      Effect.mapError(asRefused("The Folder named is not one.")),
    )

  const folderNamed = (folderId: SpaceFolderId) =>
    folders.ownerForFolder(folderId).pipe(
      Effect.flatMap((owner) => folders.get(owner, folderId)),
      Effect.mapError(asRefused("The Folder could not be read.")),
    )

  const folderAway = (folderId: SpaceFolderId) =>
    folderComputerOf({
      folders,
      headSeats,
      localComputer: local,
      folderOnThisComputer: runtime.folderOnThisComputer,
      folderId,
    }).pipe(
      Effect.mapError(asRefused("Where the Folder is kept is unreadable.")),
    )

  const keptElsewhere = (task: TaskView, folderId: SpaceFolderId) =>
    Effect.gen(function* () {
      const here = (yield* local.current()).computerId
      const copies = yield* stored(liveCopiesOf(task.taskId))
      if (
        copies.some(
          (copy) =>
            copy.folderId === folderId &&
            copy.scope === "task" &&
            copy.computerId === here,
        )
      )
        return null
      const latest = latestOwnAttempt(task)
      const host = latest?.place?.host?.computerId
      if (latest === undefined || host === undefined || host === here)
        return null
      const brought = (yield* stored(copiesBroughtFrom(task.taskId))).find(
        (entry) => entry.computerId === host,
      )
      const carried = brought?.attempts.find(
        (covered) => covered.attemptId === latest.attemptId,
      )?.carried
      return carried?.includes(folderId) === true ? null : host
    }).pipe(
      Effect.mapError(
        asRefused(`Which computer keeps ${branchSaid(task)} is unreadable.`),
      ),
    )

  const branchAway = (task: TaskView, folderId: SpaceFolderId) =>
    Effect.gen(function* () {
      const kept = yield* keptElsewhere(task, folderId)
      if (kept !== null || latestOwnAttempt(task) !== undefined) return kept
      const route = yield* taskSeatRoute({
        taskId: task.taskId,
        spaceId: task.spaceRef.spaceId,
      }).pipe(
        Effect.provide(context),
        Effect.mapError(
          asRefused(`Which computer runs Task ${task.taskId} is unreadable.`),
        ),
      )
      return route.kind === "remote" ? route.computer.computerId : null
    })

  const askElsewhere = (
    computerId: string,
    action: TaskBranchPeerAction,
    waits: string,
  ) =>
    Effect.gen(function* () {
      const pair = (yield* pairings.listActivePairedComputers()).find(
        (candidate) =>
          candidate.peer.computerId === computerId &&
          candidate.revokedAt === null,
      )
      if (pair === undefined)
        return yield* refuse(
          "waits",
          `${waits} is on a computer this one is not paired with.`,
        )
      const name = pair.peer.displayName
      const asked = askComputer({
        person: personRef(pair.personId),
        computerId,
        computerName: name,
        path: TASK_BRANCH_PEER_PATH,
        body: JSON.stringify(
          yield* Schema.encodeEffect(TaskBranchPeerRequestSchema)({
            schemaVersion: TASK_BRANCH_SCHEMA_VERSION,
            action,
          }).pipe(Effect.orDie),
        ),
        request: "task-branch.request",
        reply: "task-branch.reply",
        timeout: PEER_DEADLINE,
        replyTimeout: PEER_REPLY_DEADLINE,
      })
      const reply = yield* (
        Option.isNone(computerKey)
          ? asked
          : asked.pipe(
              Effect.provideService(ComputerKeyService, computerKey.value),
            )
      ).pipe(
        Effect.provide(context),
        Effect.mapError((cause) =>
          cause.unreached === true || cause.transient === true
            ? refuse(
                "waits",
                `${waits} is on ${name}, which has not answered yet: ${cause.message}`,
              )
            : refuse("unsupported", cause.message),
        ),
      )
      if (reply.kind === "refused")
        return yield* refuse(reply.code, reply.message)
      return { reply, pairId: pair.pairId, name }
    }).pipe(Effect.mapError(asRefused(`${waits} could not be reached.`)))

  const versionHere = (input: {
    readonly spaceId: string
    readonly folderId: SpaceFolderId
    readonly versionId: string
    readonly preferPairId: string | null
  }) =>
    Effect.gen(function* () {
      const versionId = yield* decodeVersionId(input.versionId)
      const owner = yield* folders.ownerForFolder(input.folderId)
      const recorded = folders.getVersion(owner, versionId)
      const held = yield* Effect.option(recorded)
      const version = Option.isSome(held)
        ? held.value
        : yield* pullSpacesFirst(database, [input.spaceId]).pipe(
            Effect.andThen(
              retryOnAdmission({
                database,
                attempt: recorded,
                while: () => true,
                wakes: admittedInSpace(input.spaceId),
                within: VERSION_ARRIVES_WITHIN,
              }),
            ),
          )
      yield* runtime.ensureVersionHere({
        spaceId: input.spaceId,
        folderId: input.folderId,
        versionId: input.versionId,
        preferPairId: input.preferPairId,
      })
      return version.ref
    }).pipe(
      Effect.mapError((cause) =>
        refuse(
          "waits",
          `The version it is at has not reached this computer yet: ${cause.message}`,
        ),
      ),
    )

  const lineVersion = (input: {
    readonly taskId: string
    readonly folderId: SpaceFolderId
    readonly line: BranchLine
  }) =>
    Effect.gen(function* () {
      const folder = yield* folderNamed(input.folderId)
      const away = yield* folderAway(input.folderId)
      const here =
        away === null
          ? yield* runtime.taskBranches
              .readLineVersion(yield* ownerOf(input.taskId), input)
              .pipe(
                Effect.mapError(
                  asRefused(`${lineSaid(input.line)} could not be read.`),
                ),
              )
          : undefined
      if (here?.outcome === "read")
        return { version: here.version.ref, ownLine: here.ownLine }
      if (here !== undefined && here.outcome !== "elsewhere")
        return yield* refuse(here.outcome, here.message)
      if (away === null)
        return yield* refuse(
          "unsupported",
          here?.message ?? `The folder of ${folder.displayName} is not here.`,
        )
      const { pairId, reply } = yield* askElsewhere(
        away,
        {
          kind: "line",
          taskId: input.taskId,
          folderId: input.folderId,
          key: input.line.key,
          name: input.line.name,
        },
        `The folder of ${folder.displayName}`,
      )
      if (reply.kind !== "version")
        return yield* refuse(
          "unsupported",
          `The computer that keeps ${folder.displayName} did not answer with the branch.`,
        )
      return {
        version: yield* versionHere({
          spaceId: folder.spaceId,
          folderId: input.folderId,
          versionId: reply.versionId,
          preferPairId: pairId,
        }),
        ownLine: reply.ownLine,
      }
    })

  const tipHere = (task: TaskView, folderId: SpaceFolderId) =>
    Effect.gen(function* () {
      return yield* runtime.taskBranches
        .branchTip(yield* ownerOf(task.taskId), {
          taskId: task.taskId,
          folderId,
          title: task.title ?? `Sealed for ${task.taskId}`,
        })
        .pipe(
          Effect.mapError(asRefused(`${branchSaid(task)} could not be read.`)),
        )
    })

  const movedOnHere = (input: {
    readonly task: TaskView
    readonly folderId: SpaceFolderId
  }) =>
    Effect.gen(function* () {
      if (!isOpen(input.task)) return "closed" as const
      const tip = yield* tipHere(input.task, input.folderId)
      return tip.unmerged ? null : ("merged" as const)
    })

  const startOfBranch = (taskId: string, folderId: string) =>
    stored(liveCopiesOf(taskId)).pipe(
      Effect.map(
        (copies) =>
          copies.find(
            (copy) => copy.folderId === folderId && copy.scope === "task",
          )?.startedFrom ?? null,
      ),
      Effect.mapError(asRefused("Where the branch started is unreadable.")),
    )

  const branchTipHere = (input: {
    readonly task: TaskView
    readonly folderId: SpaceFolderId
    readonly startedAt: string | null
    readonly version?: number | undefined
  }) =>
    Effect.gen(function* () {
      const { folderId, task } = input
      if (input.version !== undefined) {
        const saved = yield* stored(
          branchVersionNamed({
            taskId: task.taskId,
            folderId,
            number: input.version,
          }),
        ).pipe(
          Effect.mapError(asRefused("The Task's versions are unreadable.")),
        )
        if (saved === null)
          return yield* refuse(
            "missing",
            `${branchSaid(task)} has no ${branchVersionName(input.version)}; task_files versions with taskId ${task.taskId} lists the ones it has.`,
          )
        return {
          kind: "tip" as const,
          readAt: yield* nowIso,
          version: (yield* folders
            .getVersion(
              yield* ownerOf(task.taskId),
              yield* decodeVersionId(saved.versionId).pipe(
                Effect.mapError(asRefused("The saved version is unreadable.")),
              ),
            )
            .pipe(
              Effect.mapError(asRefused("The saved version is unreadable.")),
            )).ref,
          from: yield* startOfBranch(task.taskId, folderId),
        }
      }
      const movedOn =
        input.startedAt === null ? null : yield* movedOnHere({ task, folderId })
      if (movedOn !== null) return { kind: "moved_on" as const, why: movedOn }
      return {
        kind: "tip" as const,
        readAt: yield* nowIso,
        version: (yield* tipHere(task, folderId)).version.ref,
        from: yield* startOfBranch(task.taskId, folderId),
      }
    })

  const branchTip = (input: {
    readonly task: TaskView
    readonly folderId: SpaceFolderId
    readonly askingTaskId: string
    readonly startedAt: string | null
    readonly version?: number | undefined
  }) =>
    Effect.gen(function* () {
      const { folderId, task } = input
      const away = yield* branchAway(task, folderId)
      if (away === null) return yield* branchTipHere(input)
      const { pairId, reply } = yield* askElsewhere(
        away,
        {
          kind: "tip",
          taskId: task.taskId,
          folderId,
          askingTaskId: input.askingTaskId,
          startedAt: input.startedAt,
          ...(input.version === undefined ? {} : { version: input.version }),
        },
        branchSaid(task),
      )
      if (reply.kind === "moved_on")
        return { kind: "moved_on" as const, why: reply.why }
      if (reply.kind !== "version")
        return yield* refuse(
          "unsupported",
          `The computer that runs Task ${task.taskId} did not answer with its branch.`,
        )
      const folder = yield* folderNamed(folderId)
      return {
        kind: "tip" as const,
        readAt: reply.readAt,
        version: yield* versionHere({
          spaceId: folder.spaceId,
          folderId,
          versionId: reply.versionId,
          preferPairId: pairId,
        }),
        from: yield* decodeBranchStart(reply.startedFrom).pipe(
          Effect.mapError(asRefused("Where the branch started is unreadable.")),
        ),
      }
    })

  const samePerson = (task: TaskView, other: TaskView) =>
    Effect.gen(function* () {
      if (task.spaceRef.spaceId !== other.spaceRef.spaceId) return false
      return ownerPrincipalRefsEqual(
        yield* ownerOf(task.taskId),
        yield* ownerOf(other.taskId),
      )
    })

  const startableTask = (taskId: string, named: string) =>
    Effect.gen(function* () {
      const asking = yield* taskNamed(taskId)
      const found = yield* taskNamed(named)
      const target =
        found.place?.parentWorkspace === undefined
          ? found
          : yield* taskNamed(found.place.parentWorkspace)
      if (target.taskId === asking.taskId)
        return yield* refuse(
          "unsupported",
          "A checkout starts from another Task's branch; your own is already yours.",
        )
      if (!(yield* samePerson(target, asking)))
        return yield* refuse(
          "unsupported",
          `Task ${target.taskId} is not one of your person's Tasks in this Space, so your checkout cannot start from its branch.`,
        )
      if (!isOpen(target))
        return yield* refuse(
          "missing",
          `Task ${target.taskId} has settled, so it has no branch any more; check out the Folder.`,
        )
      return target
    })

  const startsFrom = (start: BranchStart | null, taskId: string): boolean =>
    start?.kind === "task" &&
    (start.taskId === taskId || startsFrom(start.from, taskId))

  const start: TaskBranchesApi["start"] = (input) =>
    Effect.gen(function* () {
      const folderId = yield* folderIdOf(input.folderId)
      const { asked } = input
      if (asked.kind === "line") {
        const line = { key: asked.key, name: asked.name }
        const read = yield* lineVersion({
          taskId: input.taskId,
          folderId,
          line,
        })
        return read.ownLine
          ? null
          : {
              startedFrom: {
                kind: "line" as const,
                ...line,
                versionId: read.version.versionId,
              },
              version: read.version,
            }
      }
      const target = yield* startableTask(input.taskId, asked.taskId)
      const tip = yield* branchTip({
        task: target,
        folderId,
        askingTaskId: input.taskId,
        startedAt: null,
        ...(asked.version === undefined ? {} : { version: asked.version }),
      })
      if (tip.kind === "moved_on")
        return yield* refuse("missing", `${branchSaid(target)} is gone.`)
      if (startsFrom(tip.from, input.taskId))
        return yield* refuse(
          "unsupported",
          `${branchSaid(target)} started from yours, so your checkout cannot start from it.`,
        )
      return {
        startedFrom: {
          kind: "task" as const,
          taskId: target.taskId,
          startedAt: tip.readAt,
          versionId: tip.version.versionId,
          from: tip.from,
        },
        version: tip.version,
      }
    }).pipe(Effect.withSpan("task_branch.start"))

  const arriveHere = (input: {
    readonly target: TaskView
    readonly childTaskId: string
    readonly folderId: SpaceFolderId
    readonly original: SpaceFolderVersionRef
    readonly proposal: SpaceFolderVersionRef
  }) =>
    Effect.gen(function* () {
      const { folderId, target } = input
      const movedOn = yield* movedOnHere({ task: target, folderId })
      if (movedOn !== null) return { kind: "moved_on" as const, why: movedOn }
      const arrived = yield* runtime.taskBranches
        .arriveOnBranch(yield* ownerOf(target.taskId), {
          parentTaskId: target.taskId,
          parentTitle: target.title ?? `Sealed for ${target.taskId}`,
          childTaskId: input.childTaskId,
          folderId,
          original: input.original,
          proposal: input.proposal,
        })
        .pipe(
          Effect.mapError(
            asRefused(`The changes could not reach ${branchSaid(target)}.`),
          ),
        )
      if (arrived.outcome === "unsupported")
        return yield* refuse("unsupported", arrived.message)
      if (arrived.outcome === "conflict")
        return { kind: "conflict" as const, paths: arrived.paths }
      return {
        kind: "arrived" as const,
        versionId: arrived.versionId,
        changed: arrived.changed,
      }
    })

  const land: TaskBranchesApi["land"] = (input) =>
    Effect.gen(function* () {
      const folderId = yield* folderIdOf(input.copy.folderId)
      const told: Array<string> = []
      let from = input.copy.startedFrom
      while (from?.kind === "task") {
        const target = yield* taskNamed(from.taskId)
        const away = yield* branchAway(target, folderId)
        const asked =
          away === null
            ? yield* arriveHere({
                target,
                childTaskId: input.taskId,
                folderId,
                original: input.original,
                proposal: input.proposal,
              })
            : (yield* askElsewhere(
                away,
                {
                  kind: "arrive",
                  taskId: target.taskId,
                  folderId,
                  childTaskId: input.taskId,
                  startedAt: from.startedAt,
                  originalVersionId: input.original.versionId,
                  proposalVersionId: input.proposal.versionId,
                },
                branchSaid(target),
              )).reply
        if (asked.kind === "conflict")
          return yield* new TaskBranchRefused({
            code: "conflict",
            paths: asked.paths,
            message: `The changes clash with ${branchSaid(target)} at ${asked.paths.join(", ")}, so nothing arrived there. Pull to bring that branch into your working copy, settle the clash there and merge again.`,
          })
        if (asked.kind === "arrived")
          return {
            kind: "arrived" as const,
            taskId: target.taskId,
            said: branchSaid(target),
            versionId: asked.versionId,
            changed: asked.changed,
            told,
          }
        if (asked.kind !== "moved_on")
          return yield* refuse(
            "unsupported",
            `The computer that runs Task ${target.taskId} did not answer the merge.`,
          )
        from = from.from
        told.push(
          `${branchSaid(target)}, which your branch started from, ${asked.why === "merged" ? "has nothing unmerged left" : "is no longer open"}, so your changes merge into ${from === null ? "the Folder" : from.kind === "line" ? lineSaid(from) : `Task ${from.taskId}'s branch`} from now on.`,
        )
      }
      if (told.length > 0)
        yield* stored(
          recordStartedFrom({ copyId: input.copy.copyId, startedFrom: from }),
        ).pipe(
          Effect.mapError(
            asRefused("Where the working copy starts was not recorded."),
          ),
        )
      return { kind: "retargeted" as const, start: from, told }
    }).pipe(Effect.withSpan("task_branch.land"))

  const headOf: TaskBranchesApi["headOf"] = (copy) =>
    Effect.gen(function* () {
      const folderId = yield* folderIdOf(copy.folderId)
      let from = copy.startedFrom
      while (from !== null) {
        if (from.kind === "line") {
          const line = { key: from.key, name: from.name }
          const read = yield* lineVersion({
            taskId: copy.taskId,
            folderId,
            line,
          }).pipe(
            Effect.map(Option.some),
            Effect.catchIf(
              (cause) => cause.code === "missing",
              () => Effect.succeedNone,
            ),
          )
          return Option.map(read, ({ version }) => ({
            kind: "read" as const,
            version,
            said: lineSaid(line),
          }))
        }
        const target = yield* taskNamed(from.taskId)
        const tip = yield* branchTip({
          task: target,
          folderId,
          askingTaskId: copy.taskId,
          startedAt: from.startedAt,
        })
        if (tip.kind === "tip")
          return Option.some({
            kind: "read" as const,
            version: tip.version,
            said: branchSaid(target),
          })
        from = from.from
      }
      return Option.none()
    }).pipe(Effect.withSpan("task_branch.head"))

  const pullHeads: TaskBranchesApi["pullHeads"] = (taskId) =>
    Effect.gen(function* () {
      const here = yield* local.current().pipe(
        Effect.map((computer) => computer.computerId),
        Effect.mapError(asRefused("This computer could not be read.")),
      )
      const copies = (yield* stored(liveCopiesOf(taskId)).pipe(
        Effect.mapError(asRefused("The Task's copies could not be read.")),
      )).filter(
        (copy) =>
          copy.startedFrom !== null &&
          copy.scope === "task" &&
          copy.computerId === here,
      )
      const heads = new Map<string, TaskPullHead>()
      for (const copy of copies) {
        const head = yield* headOf(copy).pipe(
          Effect.catch((cause) =>
            Effect.succeedSome<TaskPullHead>({
              kind: "refused",
              message: cause.message,
            }),
          ),
        )
        if (Option.isSome(head)) heads.set(copy.folderId, head.value)
      }
      return heads
    })

  const deleteLine: TaskBranchesApi["deleteLine"] = (input) =>
    Effect.gen(function* () {
      const folderId = yield* folderIdOf(input.folderId)
      const folder = yield* folderNamed(folderId)
      const away = yield* folderAway(folderId)
      if (away === null)
        return yield* runtime.taskBranches
          .deleteLine(yield* ownerOf(input.taskId), { ...input, folderId })
          .pipe(
            Effect.mapError(
              asRefused(`${lineSaid(input.line)} could not be deleted.`),
            ),
          )
      const { name, reply } = yield* askElsewhere(
        away,
        {
          kind: "delete_line",
          taskId: input.taskId,
          folderId,
          key: input.line.key,
          name: input.line.name,
          confirmed: input.confirmed,
        },
        `The folder of ${folder.displayName}`,
      )
      if (reply.kind === "deleted")
        return { outcome: "deleted" as const, revision: reply.revision }
      if (reply.kind === "unmerged")
        return {
          outcome: "unmerged" as const,
          revision: reply.revision,
          into: reply.into,
          commitCount: reply.commitCount,
          commits: reply.commits,
        }
      return yield* refuse(
        "unsupported",
        `${name} did not say whether it deleted ${lineSaid(input.line)}.`,
      )
    }).pipe(Effect.withSpan("task_branch.delete_line_anywhere"))

  const entitled = (input: {
    readonly computerId: string
    readonly folderId: SpaceFolderId
  }) =>
    Effect.gen(function* () {
      if (Option.isNone(spaces)) return false
      const owner = yield* folders.ownerForFolder(input.folderId)
      const seat = yield* folders.folderHeadSeat(input.folderId)
      return lawEntitles({
        family: "folder",
        law: yield* spaces.value.loadCurrentLaw(seat.spaceId),
        computerId: input.computerId,
        owner,
        at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      })
    }).pipe(
      Effect.mapError(asRefused("Whether the asking computer may is unread.")),
    )

  const startableBy = (taskId: string, otherTaskId: string) =>
    Effect.gen(function* () {
      const target = yield* taskNamed(taskId)
      const asking = yield* taskNamed(otherTaskId).pipe(
        Effect.catchIf(
          (cause) => cause.code === "missing",
          () =>
            pullSpacesFirst(database, [target.spaceRef.spaceId]).pipe(
              Effect.andThen(
                Effect.fail(
                  refuse(
                    "waits",
                    `Task ${otherTaskId}'s record has not reached the computer that runs Task ${taskId} yet.`,
                  ),
                ),
              ),
            ),
        ),
      )
      if (!(yield* samePerson(target, asking)))
        return yield* refuse(
          "unsupported",
          `Task ${otherTaskId} is not one of the same person's Tasks in Task ${taskId}'s Space.`,
        )
      return target
    })

  const keptHere = (task: TaskView, folderId: SpaceFolderId) =>
    keptElsewhere(task, folderId).pipe(
      Effect.flatMap((computerId) =>
        computerId === null
          ? Effect.void
          : Effect.fail(
              refuse(
                "waits",
                `${branchSaid(task)} is on another computer, which has not handed it over yet.`,
              ),
            ),
      ),
    )

  const replyTo = (action: TaskBranchPeerAction) =>
    Effect.gen(function* () {
      const { folderId } = action
      switch (action.kind) {
        case "line": {
          const read = yield* runtime.taskBranches
            .readLineVersion(yield* ownerOf(action.taskId), {
              taskId: action.taskId,
              folderId,
              line: { key: action.key, name: action.name },
            })
            .pipe(Effect.mapError(asRefused("The line could not be read.")))
          if (read.outcome !== "read")
            return yield* refuse(
              read.outcome === "elsewhere" ? "waits" : read.outcome,
              read.message,
            )
          return {
            kind: "version" as const,
            versionId: read.version.ref.versionId,
            ownLine: read.ownLine,
            readAt: yield* nowIso,
            startedFrom: null,
          }
        }
        case "tip": {
          const task = yield* startableBy(action.taskId, action.askingTaskId)
          yield* keptHere(task, folderId)
          const tip = yield* branchTipHere({
            task,
            folderId,
            startedAt: action.startedAt,
            ...(action.version === undefined
              ? {}
              : { version: action.version }),
          })
          if (tip.kind === "moved_on") return tip
          return {
            kind: "version" as const,
            versionId: tip.version.versionId,
            ownLine: false,
            readAt: tip.readAt,
            startedFrom:
              tip.from === null
                ? null
                : yield* encodeBranchStart(tip.from).pipe(Effect.orDie),
          }
        }
        case "arrive": {
          const target = yield* startableBy(action.taskId, action.childTaskId)
          yield* keptHere(target, folderId)
          const folder = yield* folderNamed(folderId)
          const arriving = (versionId: string) =>
            versionHere({
              spaceId: folder.spaceId,
              folderId,
              versionId,
              preferPairId: null,
            })
          return yield* arriveHere({
            target,
            childTaskId: action.childTaskId,
            folderId,
            original: yield* arriving(action.originalVersionId),
            proposal: yield* arriving(action.proposalVersionId),
          })
        }
        case "delete_line": {
          const deleted = yield* runtime.taskBranches
            .deleteLine(yield* ownerOf(action.taskId), {
              taskId: action.taskId,
              folderId,
              line: { key: action.key, name: action.name },
              confirmed: action.confirmed,
            })
            .pipe(Effect.mapError(asRefused("The line could not be deleted.")))
          if (deleted.outcome === "deleted")
            return { kind: "deleted" as const, revision: deleted.revision }
          if (deleted.outcome === "unmerged")
            return {
              kind: "unmerged" as const,
              revision: deleted.revision,
              into: deleted.into,
              commitCount: deleted.commitCount,
              commits: deleted.commits,
            }
          return yield* refuse(
            deleted.outcome === "missing" ? "missing" : "unsupported",
            deleted.message,
          )
        }
      }
      return action satisfies never
    })

  const answer: TaskBranchesApi["answer"] = (input) =>
    Effect.gen(function* () {
      if (
        !(yield* entitled({
          computerId: input.computerId,
          folderId: input.action.folderId,
        }))
      )
        return yield* refuse(
          "unsupported",
          "The asking computer is not one the Space's law lets change this Folder.",
        )
      return yield* replyTo(input.action).pipe(
        Effect.provideService(ForwardedFolderMerge, {
          taskId: input.action.taskId,
          folderIds: [input.action.folderId],
        }),
      )
    }).pipe(
      Effect.catch((cause) =>
        Effect.succeed({
          kind: "refused" as const,
          code:
            cause.code === "conflict" ? ("unsupported" as const) : cause.code,
          message: cause.message,
        }),
      ),
      Effect.withSpan("task_branch.answer"),
    )

  return TaskBranches.of({
    start,
    land,
    headOf,
    pullHeads,
    deleteLine,
    answer,
  })
})

export const taskBranchesLayer = Layer.effect(TaskBranches, makeTaskBranches)
