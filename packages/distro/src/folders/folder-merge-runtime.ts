import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  Cause,
  Context,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Stream,
} from "effect"
import type { TaskView } from "@outer/gate/contracts/task"
import { NO_COMMITS } from "#outer/commits/commits-made"
import { FolderCommits } from "#outer/commits/folder-commits"
import { TaskBranches } from "#outer/folders/branches/task-branches"
import { FolderMerge } from "#outer/folders/folder-merge"
import {
  openFolderHeadHub,
  takeHeadPublish,
} from "#outer/folders/folder-head-changes"
import {
  type SealedTaskCopy,
  SpaceFolderRuntimeService,
} from "#outer/folders/service"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { offerCopyMergeDecider } from "#outer/folders/copy-merge-relay"
import { makeHeldCopyDecider } from "#outer/folders/held-copy-merges"
import { makeTaskMerges } from "#outer/folders/task-merges"
import {
  askSpaceRulesChange,
  type SpaceRulesChangeAskRequirements,
} from "#outer/spaces/space-rules-change-ask"
import {
  type AccountTaskCopyRequirements,
  accountCopyRevision,
  askAccountCopyChanges,
  writeAccountCopy,
} from "#outer/users/account-task-copy"
import {
  type TaskMessageFilesRequirements,
  taskMessageFileSources,
} from "#outer/conversation/task-message-files-copy"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { OuterInteractionRepository } from "#outer/runtime/interaction-repository"
import {
  askOwnerFolderPin,
  closeOwnerFolderPin,
  ownerFolderPin,
  settledOwnerFolderPin,
} from "#outer/folders/owner-folder-pin"
import { RequestTaskService } from "#outer/task/core/request-task"
import { openTaskCommitHub } from "#outer/task/persistence/task-commits"
import { TaskQueryService } from "#outer/task/queries/service"
import { TaskCommandService } from "#outer/task/commands/service"
import { announceRefusedFolderMerge } from "#outer/folders/folder-merge-refusals"
import { survivingARound } from "#outer/effect/surviving-round"
import * as Crypto from "@outer/utils/crypto"

const PUBLISH_RETRY_FIRST = Duration.millis(500)
const PUBLISH_RETRY_LONGEST = Duration.seconds(30)

function publishRetryDelay(failures: number) {
  return Duration.min(
    Duration.times(PUBLISH_RETRY_FIRST, 2 ** Math.min(failures - 1, 16)),
    PUBLISH_RETRY_LONGEST,
  )
}

const publishOnHeadChanges = (
  runtime: Context.Service.Shape<typeof SpaceFolderRuntimeService>,
  database: SqliteGatewayDatabaseService,
  interactions: Context.Context<OuterInteractionRepository | TaskQueryService>,
) =>
  Effect.gen(function* () {
    const due = yield* Queue.unbounded<string>()
    const failures = new Map<string, number>()
    const publishOne = (folderId: string) =>
      runtime.publishOwnerFolder(folderId).pipe(
        Effect.withSpan("owner_folder.publish_on_head_change"),
        Effect.tap(() => Effect.sync(() => failures.delete(folderId))),
        Effect.catch((cause) =>
          Effect.gen(function* () {
            const failed = (failures.get(folderId) ?? 0) + 1
            failures.set(folderId, failed)
            yield* Effect.logWarning(
              "Writing the owner's folder failed and will be retried",
              { folderId, failures: failed, message: cause.message },
            )
            yield* Effect.sleep(publishRetryDelay(failed)).pipe(
              Effect.andThen(Queue.offer(due, folderId)),
              Effect.forkScoped,
            )
          }),
        ),
      )
    yield* Queue.take(due).pipe(
      Effect.flatMap(publishOne),
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning("Writing an owner's folder failed", {
              cause: Cause.pretty(cause),
            }),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
    const commits = yield* openTaskCommitHub(database)
    const reofferWaiting = (question: string) =>
      TaskQueryService.use((queries) =>
        queries.listTaskDependingOn(question),
      ).pipe(
        Effect.provide(interactions),
        Effect.flatMap((waiting) =>
          Effect.forEach(
            waiting,
            (task) =>
              announceRefusedFolderMerge(database, {
                taskId: task.taskId,
                offerAgain: "at_once",
              }),
            { discard: true },
          ),
        ),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The changes that waited on an owner's folder's question are offered again on recovery",
            { taskId: question, message: cause.message },
          ),
        ),
      )
    yield* Stream.fromPubSub(commits).pipe(
      Stream.runForEach((taskId) =>
        settledOwnerFolderPin(taskId).pipe(
          Effect.provide(interactions),
          Effect.flatMap((answered) =>
            Option.isSome(answered)
              ? runtime.syncFolderById(answered.value).pipe(
                  Effect.catch((cause) =>
                    Effect.logWarning(
                      "An owner's folder whose question was settled is written on its next change",
                      { taskId, message: cause.message },
                    ),
                  ),
                  Effect.andThen(reofferWaiting(taskId)),
                )
              : Effect.void,
          ),
          survivingARound(
            "owner_folder_settled_write_died",
            "Writing an owner's folder after its question settled died; the folder is written on its next change.",
            { taskId },
          ),
        ),
      ),
      Effect.forkScoped,
    )
    const heads = yield* openFolderHeadHub(database)
    yield* Stream.fromPubSub(heads).pipe(
      Stream.runForEach((change) =>
        takeHeadPublish(database, change.versionId).pipe(
          Effect.flatMap((held) =>
            held === undefined
              ? Queue.offer(due, change.folderId).pipe(Effect.asVoid)
              : Deferred.await(held).pipe(
                  Effect.flatMap((published) =>
                    published ? Effect.void : Queue.offer(due, change.folderId),
                  ),
                  Effect.forkScoped,
                  Effect.asVoid,
                ),
          ),
        ),
      ),
      Effect.forkScoped,
    )
    yield* runtime.publishOwnerFolders.pipe(
      Effect.catch((cause) =>
        Effect.logWarning(
          "The owners' folders are written on their next change",
          {
            message: cause.message,
          },
        ),
      ),
      Effect.forkScoped,
    )
  })

function namedIn(task: TaskView, folderId: string) {
  const bound = task.folderBindings.bindings.find(
    (binding) => binding.folderId === folderId,
  )
  return bound === undefined ? {} : { named: bound.folderName }
}

export class FolderMergeRuntime extends Context.Service<
  FolderMergeRuntime,
  { readonly registered: true }
>()("@outer/distro/FolderMergeRuntime") {}

export const folderMergeRuntimeLayer = Layer.effect(
  FolderMergeRuntime,
  Effect.gen(function* () {
    const merges = yield* FolderMerge
    const commits = yield* FolderCommits
    const queries = yield* TaskQueryService
    const taskBranches = yield* TaskBranches
    const runtime = yield* SpaceFolderRuntimeService
    const interactions = yield* Effect.serviceOption(TaskInteractionService)
    const requests = yield* Effect.serviceOption(RequestTaskService)
    const context = yield* Effect.context<SpaceRulesChangeAskRequirements>()
    const accounts =
      yield* Effect.context<
        Exclude<AccountTaskCopyRequirements, TaskInteractionService>
      >()
    const messageFiles = yield* Effect.context<TaskMessageFilesRequirements>()
    const askRules = (taskId: string, sealed: ReadonlyArray<SealedTaskCopy>) =>
      Option.isSome(interactions)
        ? askSpaceRulesChange(taskId, sealed).pipe(
            Effect.provideService(TaskInteractionService, interactions.value),
            Effect.provide(context),
          )
        : askSpaceRulesChange(taskId, sealed).pipe(Effect.provide(context))
    const askAccount = (taskId: string) =>
      Option.isNone(interactions)
        ? Effect.succeed(false)
        : askAccountCopyChanges(taskId).pipe(
            Effect.provideService(TaskInteractionService, interactions.value),
            Effect.provide(accounts),
          )
    const ask = (taskId: string, sealed: ReadonlyArray<SealedTaskCopy>) =>
      Effect.all([askRules(taskId, sealed), askAccount(taskId)]).pipe(
        Effect.map(([rules, account]) => rules || account),
      )
    const database = yield* SqliteGatewayDatabase
    const pinContext = yield* Effect.context<
      | OuterInteractionRepository
      | Crypto.Crypto
      | TaskQueryService
      | SpaceFolderRepository
      | TaskCommandService
    >()
    const started = yield* (yield* Crypto.Crypto).randomUUIDv4
    const taskMerges = yield* makeTaskMerges({
      askRules: (taskId, sealed) =>
        Option.isSome(interactions)
          ? askSpaceRulesChange(taskId, sealed, "these_copies").pipe(
              Effect.provideService(TaskInteractionService, interactions.value),
              Effect.provide(context),
            )
          : askSpaceRulesChange(taskId, sealed, "these_copies").pipe(
              Effect.provide(context),
            ),
    })
    yield* offerCopyMergeDecider(
      database,
      yield* makeHeldCopyDecider(taskMerges),
    )
    yield* runtime.registerFolderMergePlumbing({
      holdFolderHead: merges.holdFolderHead,
      ask,
      accountCopy: (input) =>
        writeAccountCopy(input).pipe(Effect.provide(accounts)),
      accountRevision: (input) =>
        accountCopyRevision({ ...input, started }).pipe(
          Effect.provide(accounts),
        ),
      messageFileSources: (input) =>
        taskMessageFileSources(input).pipe(Effect.provide(messageFiles)),
      merge: merges.merge,
      taskBranches,
      taskMerges,
      ownerFolderPin: (folder) =>
        ownerFolderPin(folder).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.provide(pinContext),
        ),
      askOwnerFolderPin: (input) =>
        Option.isNone(interactions)
          ? Effect.succeed(false)
          : askOwnerFolderPin(input).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.provideService(TaskInteractionService, interactions.value),
              Effect.provide(pinContext),
            ),
      closeOwnerFolderPin: (pin) =>
        Option.isNone(requests)
          ? Effect.void
          : closeOwnerFolderPin(pin).pipe(
              Effect.provideService(RequestTaskService, requests.value),
            ),
      taskCommits: ({ taskId, folderId }) =>
        queries.getTask(taskId).pipe(
          Effect.orElseSucceed(() => Option.none<TaskView>()),
          Effect.flatMap((found) =>
            Option.isNone(found)
              ? Effect.succeed(NO_COMMITS)
              : commits.forFolder({
                  spaceId: found.value.spaceRef.spaceId,
                  folderId,
                  personId: found.value.identity.personId,
                  keptIsEnough: true,
                  ...namedIn(found.value, folderId),
                }),
          ),
        ),
      ownerCommits: (folder) =>
        commits.forFolder({
          spaceId: folder.spaceId,
          folderId: folder.folderId,
          personId: null,
          named: folder.displayName,
        }),
    })
    yield* publishOnHeadChanges(runtime, database, pinContext)
    return FolderMergeRuntime.of({ registered: true })
  }),
)
