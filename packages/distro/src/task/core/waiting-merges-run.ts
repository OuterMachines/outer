import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  MERGE_FAILED_SOURCE,
  type TaskView,
  UNMERGED_SOURCE,
} from "@outer/gate/contracts/task"
import {
  Cause,
  Clock,
  Duration,
  Effect,
  FiberMap,
  Option,
  Stream,
} from "effect"
import { DISK_FULL_MERGE_WAITING, diskIsFull } from "#outer/database/disk-full"
import { ExecutionCoreComputer } from "#outer/execution-core/ports"
import { AttemptWakes } from "#outer/execution-host/attempt-wakes"
import {
  dropSettleRequest,
  settleRequestOf,
  settleRequests,
  turnEndRequestOf,
  waitsOnItsDecider,
} from "#outer/execution-core/turn-end-requests"
import {
  openClashedFolderChangeHub,
  openDiscardedEditHub,
  openRefusedFolderMergeHub,
} from "#outer/folders/folder-merge-refusals"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { waitsToLand } from "#outer/folders/task-merge-types"
import {
  dropTaskMerges,
  dropWaitingMerge,
  noteWaitingMerge,
  type WaitingMerge,
  waitingMergesOf,
} from "#outer/folders/waiting-merges"
import { afterDeclaredRootEnded } from "#outer/spaces/declared-root-switch"
import { TaskCommandService } from "#outer/task/commands/service"
import { tellConversationOfMerge } from "#outer/task/core/merge-raise"
import {
  folderNameIn,
  mayTellOfUnmerged,
  mergeClashReason,
  namedPaths,
  unmergedKeptText,
  unmergedTurnText,
  waitingMergeFailedText,
} from "#outer/task/core/merge-turns"
import { isDoneTask, latestOwnAttempt } from "#outer/task/core/progress"
import { unmergedWithin } from "#outer/task/core/unmerged"
import {
  AttemptSchedulerService,
  type AttemptSchedulerAdmissionRequirements,
} from "#outer/task/invocation/scheduler-contracts"
import { OuterTaskRepository } from "#outer/task/persistence/repository"
import { TaskQueryService } from "#outer/task/queries/service"

const RETRY_FIRST = Duration.millis(500)
const RETRY_LONGEST = Duration.seconds(5)
const STALLED_RETRY_FIRST = Duration.seconds(2)
const STALLED_RETRY_LONGEST = Duration.seconds(30)
const WAIT_SHOWN_AFTER = Duration.seconds(5)

function retryAfter(round: number, stalled: boolean) {
  return Duration.min(
    Duration.times(
      stalled ? STALLED_RETRY_FIRST : RETRY_FIRST,
      2 ** Math.min(round, 16),
    ),
    stalled ? STALLED_RETRY_LONGEST : RETRY_LONGEST,
  )
}

type Landing =
  | { readonly kind: "landed" }
  | { readonly kind: "approval" }
  | {
      readonly kind: "waits"
      readonly reason: string
      readonly stalled: boolean
    }
  | { readonly kind: "failed"; readonly reason: string }

export const startWaitingMerges = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const tasks = yield* OuterTaskRepository
  const queries = yield* TaskQueryService
  const commands = yield* TaskCommandService
  const folders = yield* Effect.serviceOption(SpaceFolderRuntimeService)
  const wakes = yield* Effect.serviceOption(AttemptWakes)
  const scheduler = yield* Effect.serviceOption(AttemptSchedulerService)
  const admission =
    yield* Effect.context<AttemptSchedulerAdmissionRequirements>()
  const computer = yield* Effect.serviceOption(ExecutionCoreComputer)
  if (Option.isNone(folders) || Option.isNone(scheduler)) return
  const merges = folders.value.taskMerges
  const stored = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(Effect.provideService(SqliteGatewayDatabase, database))
  const nowIso = Clock.currentTimeMillis.pipe(
    Effect.map((millis) => new Date(millis).toISOString()),
  )

  const tell = (
    task: TaskView,
    input: {
      readonly guidance: string
      readonly source: string
      readonly key: string
    },
  ) =>
    Effect.gen(function* () {
      const at = yield* nowIso
      yield* scheduler.value
        .accept({
          actorTaskId: task.taskId,
          taskId: task.taskId,
          guidance: input.guidance,
          origin: {
            kind: "system",
            personId: task.identity.personId,
            source: input.source,
            occurredAt: at,
          },
          commandKey: `${input.source}:${input.key}:${task.taskId}`,
          whenBusy: "followUp",
          requestedAt: at,
        })
        .pipe(Effect.provide(admission))
    })

  const land = (waiting: WaitingMerge) =>
    Effect.gen(function* () {
      const tried = yield* (yield* merges)
        .landWaiting(waiting)
        .pipe(Effect.result)
      if (tried._tag === "Failure") {
        const cause = tried.failure
        if (diskIsFull(cause)) return yield* Effect.fail(cause)
        if (cause.approval === true)
          return { kind: "approval" } satisfies Landing
        if (waitsToLand(cause))
          return {
            kind: "waits",
            reason: cause.message,
            stalled: cause.stalled === true,
          } satisfies Landing
        return (
          cause.code === "not_waiting"
            ? { kind: "landed" }
            : { kind: "failed", reason: cause.message }
        ) satisfies Landing
      }
      const outcome = tried.success
      return (
        outcome.outcome === "conflict"
          ? { kind: "failed", reason: mergeClashReason(outcome.paths) }
          : outcome.outcome === "refused"
            ? { kind: "failed", reason: outcome.message }
            : { kind: "landed" }
      ) satisfies Landing
    })

  const failed = (task: TaskView, waiting: WaitingMerge, reason: string) =>
    Effect.gen(function* () {
      const folder = folderNameIn(task, waiting.folderId)
      if (task.executor?.kind === "program") {
        const said =
          task.currentRevision?.settlement.terminalOutcome?.summary ?? ""
        yield* commands.settleTask({
          taskId: task.taskId,
          outcome: "failed",
          summary: [
            said,
            `Its merge into ${folder}, which had to wait, did not land: ${reason} Its changes there were thrown away.`,
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
        })
      } else
        yield* tell(task, {
          guidance: waitingMergeFailedText(folder, reason),
          source: MERGE_FAILED_SOURCE,
          key: waiting.mergeId,
        })
      yield* tellConversationOfMerge({
        task,
        attemptId: waiting.attemptId,
        summary: `Its merge into ${folder}, which had to wait, did not land: ${reason}`,
        key: `merge-failed:${waiting.mergeId}`,
        at: yield* nowIso,
      })
    })

  const settleWhenDue = (task: TaskView) =>
    Effect.gen(function* () {
      const latest = latestOwnAttempt(task)
      if (latest === undefined || !isDoneTask(task)) return
      const asked = yield* stored(settleRequestOf(task.taskId))
      const ended = yield* stored(turnEndRequestOf(latest.attemptId))
      const settles =
        asked !== null ||
        ended?.settle === true ||
        task.executor?.kind === "program" ||
        !(yield* stored(waitsOnItsDecider(task)))
      if (!settles) return
      const found = yield* unmergedWithin({
        merges: yield* merges,
        task,
        recordOf: (taskId) =>
          queries.getTask(taskId).pipe(Effect.map(Option.getOrUndefined)),
      }).pipe(stored)
      if (found.waits) return
      if (found.text === "" || task.executor?.kind === "program") {
        yield* commands
          .settleTask({
            taskId: task.taskId,
            outcome: "succeeded",
            summary:
              asked?.reason ?? "The Task settled after merging its changes.",
            ...(asked?.endsStanding === true
              ? { endsStanding: true as const }
              : {}),
          })
          .pipe(Effect.withSpan("waiting_merges.settle"))
        return
      }
      if (mayTellOfUnmerged(task.content))
        yield* tell(task, {
          guidance: unmergedTurnText(found.text),
          source: UNMERGED_SOURCE,
          key: latest.attemptId,
        })
      else
        yield* tellConversationOfMerge({
          task,
          attemptId: latest.attemptId,
          summary: unmergedKeptText(found.text),
          key: `unmerged:${latest.attemptId}`,
          at: yield* nowIso,
        })
    })

  const heldForDisk = (taskId: string, held: boolean) =>
    Effect.gen(function* () {
      if (Option.isNone(computer)) return
      computer.value.phases.mergeHeld(
        taskId,
        held
          ? {
              kind: "merge_waiting",
              reason: DISK_FULL_MERGE_WAITING,
              recordedAt: yield* nowIso,
            }
          : null,
      )
    })

  const passedOnForDisk = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) =>
        !Cause.hasInterruptsOnly(cause) && diskIsFull(Cause.squash(cause))
          ? Effect.succeed("disk-full" as const)
          : Effect.failCause(cause),
      ),
    )

  const shown = (task: TaskView, waiting: WaitingMerge, reason: string) =>
    Effect.gen(function* () {
      const hasNote = task.landing?.some(
        (note) => note.kind === "merge_waiting" && note.reason === reason,
      )
      if (!hasNote)
        yield* commands.setMergeNote({
          taskId: task.taskId,
          note: { kind: "merge_waiting", reason },
        })
      const at = yield* nowIso
      if (waiting.toldAt === null || reason !== waiting.reason) {
        yield* stored(
          noteWaitingMerge({
            mergeId: waiting.mergeId,
            reason,
            approval: false,
            toldAt: at,
          }),
        )
        if (Option.isSome(wakes)) yield* wakes.value.wake(["space"])
      }
      if (waiting.toldAt === null)
        yield* tellConversationOfMerge({
          task,
          attemptId: waiting.attemptId,
          summary: `Its merge into ${folderNameIn(task, waiting.folderId)} has not landed yet: ${reason} It lands by itself once it can.`,
          key: `merge-waits:${waiting.mergeId}`,
          at,
        })
    })

  const round = (taskId: string) =>
    Effect.gen(function* () {
      const waiting = yield* stored(waitingMergesOf(taskId))
      const asked =
        waiting.length === 0 ? yield* stored(settleRequestOf(taskId)) : null
      if (waiting.length === 0 && asked === null) return "done" as const
      const found = yield* queries.getTask(taskId)
      if (Option.isNone(found)) return "done" as const
      const task = found.value
      if (task.settlement?.lifecycle === "terminal") {
        yield* stored(dropTaskMerges(taskId))
        if (asked === null) return "done" as const
        yield* stored(dropSettleRequest(taskId))
        if (task.declaration !== undefined && asked.personId !== null)
          yield* afterDeclaredRootEnded({
            rootId: taskId,
            author: { kind: "person", personId: asked.personId },
          }).pipe(
            Effect.provide(admission),
            Effect.catch((cause) =>
              Effect.logError(
                "A declared root that ended was not switched off or replaced in its Space",
                { taskId, cause },
              ),
            ),
          )
        return "done" as const
      }
      let waits = false
      let stalled = false
      let landedAny = false
      for (const held of waiting) {
        const landing = yield* land(held)
        if (landing.kind === "approval") continue
        if (landing.kind === "waits") {
          waits = true
          stalled = stalled || landing.stalled
          const since = Date.parse(held.requestedAt)
          if (
            (yield* Clock.currentTimeMillis) - since >=
            Duration.toMillis(WAIT_SHOWN_AFTER)
          )
            yield* shown(task, held, landing.reason)
          continue
        }
        if (!(yield* stored(dropWaitingMerge(held)))) continue
        landedAny = true
        if (landing.kind === "failed") yield* failed(task, held, landing.reason)
      }
      if (landedAny && !waits)
        yield* commands.setMergeNote({ taskId, note: null })
      if (waits) return stalled ? ("stalled" as const) : ("again" as const)
      const after = yield* queries.getTask(taskId)
      if (
        Option.isSome(after) &&
        (landedAny || (asked !== null && isDoneTask(after.value)))
      )
        yield* settleWhenDue(after.value)
      return "done" as const
    })

  const withRetries = (taskId: string) =>
    Effect.gen(function* () {
      for (let tries = 0; ; tries += 1) {
        const went = yield* passedOnForDisk(round(taskId))
        yield* heldForDisk(taskId, went === "disk-full")
        if (went === "done") return
        if (went === "disk-full")
          yield* passedOnForDisk(
            commands.setMergeNote({
              taskId,
              note: { kind: "merge_waiting", reason: DISK_FULL_MERGE_WAITING },
            }),
          )
        yield* Effect.sleep(retryAfter(tries, went === "stalled"))
      }
    }).pipe(
      Effect.ensuring(heldForDisk(taskId, false)),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "A merge that waits is tried again on recovery.",
              {
                taskId,
                cause: Cause.pretty(cause),
              },
            ),
      ),
    )

  const running = yield* FiberMap.make<string>()
  const offer = (taskId: string) =>
    FiberMap.run(running, taskId, withRetries(taskId), {
      onlyIfMissing: true,
    }).pipe(Effect.asVoid)

  yield* tasks.committed.pipe(
    Stream.runForEach(offer),
    Effect.interruptible,
    Effect.forkScoped,
  )
  yield* Stream.fromPubSub(yield* openRefusedFolderMergeHub(database)).pipe(
    Stream.runForEach((refused) => offer(refused.taskId)),
    Effect.interruptible,
    Effect.forkScoped,
  )
  yield* Stream.fromPubSub(yield* openClashedFolderChangeHub(database)).pipe(
    Stream.runForEach((clashed) =>
      Effect.gen(function* () {
        const at = yield* nowIso
        yield* commands.recordLandingNotes({
          taskId: clashed.taskId,
          notes: [
            {
              kind: "merge_set_aside",
              folderId: clashed.folderId,
              versionId: clashed.versionId,
              computer: clashed.computer,
              paths: [...clashed.paths],
              recordedAt: at,
            },
          ],
        })
        const found = yield* queries.getTask(clashed.taskId)
        if (Option.isSome(found))
          yield* tellConversationOfMerge({
            task: found.value,
            attemptId: null,
            summary: `Its merged changes to ${namedPaths(clashed.paths)} in ${folderNameIn(found.value, clashed.folderId)} were taken back out: while your computers could not reach each other, ${clashed.computer} changed the same files. The changes are kept as a version of the Folder.`,
            key: `set-aside:${clashed.versionId}`,
            at,
          })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "A Task's merged change that clashed after a lost contact could not be noted on the Task.",
            { taskId: clashed.taskId, cause },
          ),
        ),
      ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
  yield* Stream.fromPubSub(yield* openDiscardedEditHub(database)).pipe(
    Stream.runForEach((discarded) =>
      Effect.gen(function* () {
        const found = yield* queries.getTask(discarded.taskId)
        if (Option.isSome(found))
          yield* tellConversationOfMerge({
            task: found.value,
            attemptId: null,
            summary: `Its changes to ${folderNameIn(found.value, discarded.folderId)} were discarded, not merged, because its person was restricted from that Folder.`,
            key: `restricted:${discarded.folderId}`,
            at: discarded.at,
          })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "The Space's conversation was not told that a Task's changes were discarded.",
            { taskId: discarded.taskId, cause },
          ),
        ),
      ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
  const pending = yield* Effect.all([
    stored(waitingMergesOf()),
    stored(settleRequests()),
  ]).pipe(
    Effect.map(([waiting, asked]) => [
      ...new Set([...waiting, ...asked].map((row) => row.taskId)),
    ]),
    Effect.catch((cause) =>
      Effect.logWarning("The merges that wait to land are unreadable.", {
        cause,
      }).pipe(Effect.as<ReadonlyArray<string>>([])),
    ),
  )
  for (const taskId of pending) yield* offer(taskId)
})
