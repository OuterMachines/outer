import {
  readStoredTask,
  storedTaskOfRow,
} from "#outer/execution-core/task-rows"
import { personRef } from "@outer/gate/contracts/context-identity"
import { taskWithAttempts } from "#outer/task/persistence/task-attempts"
import { requireTaskControlAuthorPrincipal } from "#outer/task/authority/task-control-author"
import { resolveSharedSpaceTaskVisibility } from "#outer/roots/shared-space-visibility"
import { canAdministerSpace } from "#outer/spaces/space-administration"
import { sha256Hex } from "#outer/crypto/hash"
import { TaskCommandService } from "#outer/task/commands/service"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import {
  TaskCommandRefusal,
  TaskCommandSchema,
  taskCommandSubjectTaskId,
  taskControlDomain,
  type TaskCommand,
} from "@outer/gate/contracts/task-commands"
import {
  TASK_TENANCY_OWNER_SCHEMA_VERSION,
  TaskTenancyOwnerQueryService,
} from "@outer/gate/contracts/task-tenancy-owner"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task"
import { and, eq, inArray } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  afterSqliteTransactionCommit,
  flushSqliteTransactionBatches,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { taskCitationResolves } from "#outer/task/outputs/task-evidence"
import { taskRecordEvidenceRefs } from "#outer/task/projections/evidence-refs"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { resolveTaskSpace } from "#outer/spaces/task-space-access"
import {
  taskControlHeads,
  taskControlOf,
  TaskControlCommitError,
  taskCommandEffectRef,
} from "#outer/roots/task-controls"
import {
  commitRestedRootRetention,
  commitTaskCommand,
  readTaskCommandRecords,
} from "#outer/task/commands/task-command-kind"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { Journal } from "#outer/journal/journal"
import { commitTaskGraphRevised } from "#outer/task/persistence/task-stream"
import { subtreeOf } from "#outer/roots/root-space"
import {
  TaskAuthorityRepository,
  TaskAuthorityRepositoryError,
} from "#outer/roots/authority-repository"
import { makeTaskAuthorityQuery } from "#outer/roots/authority-query-service"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import { FleetFactJsonValueSchema } from "@outer/gate/contracts/fleet-fact"
import type { JournalPersonAuthor } from "#outer/journal/journal-service"
import { JournalRefusal, type JournalEntry } from "#outer/journal/entry"
import {
  JournalCommandConflict,
  JournalCommitError,
} from "#outer/journal/journal"
import { retitleTask, TaskTitleRefusal } from "#outer/roots/task-title"
import * as Crypto from "@outer/utils/crypto"

export type TaskCommandActor = {
  readonly ownerPrincipal: OwnerPrincipalRef
  readonly person?: JournalPersonAuthor
  readonly approvedSpaceIds: ReadonlySet<string> | null
}

type TaskCommandOutcome =
  | {
      readonly kind: "viewer"
      readonly committedAt: string
    }
  | {
      readonly kind: "control"
      readonly evidenceRef: Schema.Schema.Type<typeof TaskEvidenceRefSchema>
      readonly committedAt: string
    }
  | {
      readonly kind: "subtree_delete"
      readonly taskId: string
    }
  | {
      readonly kind: "journal"
      readonly status: "committed" | "replayed"
      readonly entries: ReadonlyArray<JournalEntry>
      readonly committedAt: string
    }

const memberAuthoredTaskCommandKinds: ReadonlySet<TaskCommand["kind"]> =
  new Set(["rename", "retention", "select_result"])

const refuse = (message: string) =>
  Effect.fail(
    new TaskControlCommitError({ code: "authority_refused", message }),
  )

const boundary = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.mapError((cause) =>
      cause instanceof TaskControlCommitError
        ? cause
        : new TaskControlCommitError({
            code: "authority_refused",
            message: String(cause),
          }),
    ),
  )

const TASK_COMMAND_DOMAIN_REFUSAL_CODES = new Set([
  "stale_head",
  "idempotency_conflict",
  "not_found",
])

export function isPermanentTaskCommandFailure(cause: unknown) {
  return (
    (cause instanceof TaskCommandRefusal && cause.code !== "seat_not_held") ||
    cause instanceof JournalCommandConflict ||
    (cause instanceof JournalCommitError && cause.code === "secret_detected") ||
    Schema.isSchemaError(cause) ||
    (cause instanceof TaskControlCommitError &&
      (cause.code === "authority_refused" ||
        cause.code === "invalid_record" ||
        TASK_COMMAND_DOMAIN_REFUSAL_CODES.has(cause.code))) ||
    ((cause instanceof TaskAuthorityRepositoryError ||
      cause instanceof TaskTitleRefusal) &&
      TASK_COMMAND_DOMAIN_REFUSAL_CODES.has(cause.code))
  )
}

export function taskCommandRefusalOf(commandId: string) {
  return (cause: unknown) =>
    cause instanceof TaskCommandRefusal
      ? cause
      : new TaskCommandRefusal({
          commandId,
          code:
            cause instanceof JournalCommandConflict
              ? "idempotency_conflict"
              : cause instanceof JournalCommitError &&
                  (cause.code === "seat_not_held" ||
                    cause.code === "secret_detected")
                ? cause.code
                : (cause instanceof TaskControlCommitError ||
                      cause instanceof TaskAuthorityRepositoryError ||
                      cause instanceof TaskTitleRefusal) &&
                    (cause.code === "stale_head" ||
                      cause.code === "idempotency_conflict" ||
                      cause.code === "not_found")
                  ? cause.code
                  : "authority",
          evidenceRef: null,
        })
}

export const decideTaskCommand = (input: {
  readonly actor: TaskCommandActor
  readonly command: TaskCommand
}) =>
  Effect.gen(function* () {
    const command = yield* Schema.decodeUnknownEffect(TaskCommandSchema, {
      onExcessProperty: "error",
    })(input.command)
    if (
      command.kind !== "rename" &&
      command.kind !== "update_viewer" &&
      command.kind !== "select_result" &&
      command.kind !== "retention" &&
      command.kind !== "revise_goal" &&
      command.kind !== "revise_task" &&
      command.kind !== "admit_graph"
    )
      return yield* Effect.fail(
        new TaskCommandRefusal({
          commandId: command.provenance.commandId,
          code: "workflow_required",
          evidenceRef: null,
        }),
      )
    const database = yield* SqliteGatewayDatabase
    const tenancy = yield* TaskTenancyOwnerQueryService
    const authority = yield* TaskAuthorityRepository
    const queries = yield* makeTaskAuthorityQuery
    const kernel = yield* TaskCommandService
    const journal = yield* Journal
    const conversations = yield* ConversationReader
    const scheduler = yield* AttemptSchedulerService
    const crypto = yield* Crypto.Crypto
    const spaceContext =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof resolveTaskSpace>>
      >()
    const graphRevision =
      command.kind === "revise_goal" || command.kind === "revise_task"
        ? command.graphRevision
        : command.kind === "admit_graph"
          ? command.revision
          : null
    if (
      graphRevision?.mutations.some(
        (mutation) =>
          mutation.kind === "admit_task" ||
          mutation.kind === "admit_replay_task" ||
          (command.kind === "admit_graph" &&
            mutation.kind === "revise_task_goal"),
      )
    )
      return yield* Effect.fail(
        new TaskCommandRefusal({
          commandId: command.provenance.commandId,
          code: "workflow_required",
          evidenceRef: null,
        }),
      )
    const contentRecords =
      command.kind === "revise_goal"
        ? [command.goal, command.graphRevision]
        : command.kind === "revise_task"
          ? [command.revision, command.graphRevision]
          : command.kind === "admit_graph"
            ? [command.revision]
            : []
    for (const revision of contentRecords) {
      const { contentAddress, ...body } = revision
      if (
        contentAddress !== `sha256:${yield* sha256Hex([canonicalJson(body)])}`
      )
        return yield* refuse(
          "The authored revision content address does not match its exact bytes.",
        )
    }
    const subjectId = taskCommandSubjectTaskId(command) ?? command.rootId
    const subjectRow = database.db
      .select({ personId: taskRows.personId, spaceId: taskRows.spaceId })
      .from(taskRows)
      .where(
        and(
          eq(taskRows.taskId, subjectId),
          eq(taskRows.rootId, command.rootId),
        ),
      )
      .get()
    const actorPrincipalId =
      input.actor.ownerPrincipal.kind === "context_identity"
        ? input.actor.ownerPrincipal.contextIdentityId
        : input.actor.ownerPrincipal.collectiveContextId
    const commandTenancyOwner = Effect.gen(function* () {
      if (!memberAuthoredTaskCommandKinds.has(command.kind))
        return input.actor.ownerPrincipal
      const visibility = yield* resolveSharedSpaceTaskVisibility({
        rootId: command.rootId,
        viewer: input.actor.ownerPrincipal,
      }).pipe(Effect.provideService(SqliteGatewayDatabase, database))
      if (
        Option.isNone(visibility) ||
        visibility.value.access !== "space_member"
      )
        return input.actor.ownerPrincipal
      if (
        visibility.value.tenancyOwner.kind === "collective" &&
        (yield* canAdministerSpace({
          spaceId: visibility.value.spaceId,
          actor: input.actor.ownerPrincipal,
        }).pipe(Effect.provideService(SqliteGatewayDatabase, database)))
      )
        return visibility.value.tenancyOwner
      const startedBy = yield* subjectRow
      const taskAuthor =
        startedBy === undefined
          ? Option.none<OwnerPrincipalRef>()
          : Option.some<OwnerPrincipalRef>(personRef(startedBy.personId))
      if (
        !Option.exists(taskAuthor, (author) =>
          ownerPrincipalRefsEqual(author, input.actor.ownerPrincipal),
        )
      )
        return yield* refuse(
          `Task ${subjectId} was started by another person; in a shared Space a member commands only a Task they started.`,
        )
      return visibility.value.tenancyOwner
    })
    const authorize = () =>
      boundary(
        Effect.gen(function* () {
          const tenancyOwner = yield* commandTenancyOwner
          const memberAuthorsRoot = !ownerPrincipalRefsEqual(
            tenancyOwner,
            input.actor.ownerPrincipal,
          )
          if (
            !ownerPrincipalRefsEqual(
              input.actor.ownerPrincipal,
              command.provenance.author,
            )
          )
            return yield* refuse(
              "The command must retain its authenticated original author.",
            )
          yield* tenancy.assertOwner({
            schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
            rootRef: { kind: "task", taskId: command.rootId },
            ownerPrincipal: tenancyOwner,
          })
          const snapshot = yield* queries.snapshot({
            rootId: command.rootId,
            taskId: command.rootId,
            viewerPrincipalId: actorPrincipalId,
            minimumGraphHeadRevisionId: null,
          })
          if (Option.isNone(snapshot))
            return yield* refuse(
              "The commanded root Task snapshot does not exist.",
            )
          if (
            command.provenance.admissionDecisionId !==
            snapshot.value.root.admissionDecisionId
          )
            return yield* refuse(
              "The command must retain its root Task's root admission.",
            )
          if (
            command.kind === "update_viewer" &&
            command.state.selectedTaskGoalRef !== null
          ) {
            const selected = command.state.selectedTaskGoalRef
            if (
              !snapshot.value.tasks.some(
                (task) =>
                  task.taskId === selected.taskId &&
                  task.goal.ref.revisionId === selected.revisionId &&
                  task.goal.ref.rootId === selected.rootId,
              )
            )
              return yield* refuse(
                "The viewer selection must resolve an owned Task at its current Goal head.",
              )
          }
          if (
            command.kind === "update_viewer" &&
            command.state.viewedThroughEvidenceRef !== null
          ) {
            const viewed = command.state.viewedThroughEvidenceRef
            const retained = yield* taskCitationResolves({
              database,
              ref: viewed,
            })
            if (
              !snapshot.value.tasks.some(
                (task) => task.taskId === viewed.taskId,
              ) ||
              !retained
            )
              return yield* refuse(
                "The viewer cursor must resolve exact Evidence in its root Task graph.",
              )
          }
          if (snapshot.value.context !== null) {
            const space = yield* resolveTaskSpace({
              rootId: snapshot.value.root.rootId,
              principal: input.actor.ownerPrincipal,
            }).pipe(Effect.provideContext(spaceContext))
            if (
              input.actor.approvedSpaceIds !== null &&
              !input.actor.approvedSpaceIds.has(space.id)
            )
              return yield* refuse(
                "The root Task space is outside the actor's approved Spaces.",
              )
          }
          const controlledTaskIds = [
            ...(command.kind === "revise_task" ? [command.taskId] : []),
            ...(graphRevision?.mutations ?? []).flatMap((mutation) =>
              mutation.kind === "reconcile_task" &&
              mutation.disposition !== "retain"
                ? [mutation.taskGoalRef.taskId]
                : mutation.kind === "revise_task_goal"
                  ? [mutation.goalRef.taskId]
                  : [],
            ),
          ]
          const controlledRows =
            command.kind === "retention" || memberAuthorsRoot
              ? yield* database.db
                  .select()
                  .from(taskRows)
                  .where(eq(taskRows.rootId, command.rootId))
                  .all()
                  .pipe(
                    Effect.map((rows) => {
                      if (
                        command.kind !== "retention" ||
                        subjectId === command.rootId
                      )
                        return rows
                      const subtree = subtreeOf(rows, {
                        rootId: command.rootId,
                        taskId: subjectId,
                      })
                      return rows.filter((row) => subtree.has(row.taskId))
                    }),
                  )
              : controlledTaskIds.length === 0
                ? []
                : yield* database.db
                    .select()
                    .from(taskRows)
                    .where(inArray(taskRows.taskId, controlledTaskIds))
                    .all()
          for (const row of controlledRows) {
            const controlled = yield* storedTaskOfRow(database, row)
            yield* requireTaskControlAuthorPrincipal({
              task: controlled,
              caller: input.actor.ownerPrincipal,
              operation:
                command.kind === "revise_task" ||
                command.kind === "revise_goal" ||
                command.kind === "admit_graph"
                  ? "steer"
                  : "cancel",
              tenancyOwner,
            }).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
              Effect.catchTag("TaskControlAuthorityError", (cause) =>
                refuse(cause.message),
              ),
            )
          }
          if (
            command.kind === "revise_goal" ||
            command.kind === "select_result" ||
            command.kind === "rename" ||
            command.kind === "admit_graph"
          ) {
            const startedBy = yield* subjectRow
            const taskAuthor =
              startedBy === undefined
                ? Option.none<OwnerPrincipalRef>()
                : Option.some<OwnerPrincipalRef>(personRef(startedBy.personId))
            if (
              !Option.exists(taskAuthor, (author) =>
                ownerPrincipalRefsEqual(author, input.actor.ownerPrincipal),
              )
            ) {
              const treeTaskRows = yield* database.db
                .select()
                .from(taskRows)
                .where(eq(taskRows.rootId, command.rootId))
                .all()
              const subtree = subtreeOf(treeTaskRows, {
                rootId: command.rootId,
                taskId: subjectId,
              })
              for (const row of treeTaskRows.filter((candidate) =>
                subtree.has(candidate.taskId),
              )) {
                const curated = yield* storedTaskOfRow(database, row)
                yield* requireTaskControlAuthorPrincipal({
                  task: curated,
                  caller: input.actor.ownerPrincipal,
                  operation:
                    command.kind === "revise_goal" ||
                    command.kind === "admit_graph"
                      ? "steer"
                      : "cancel",
                  tenancyOwner,
                }).pipe(
                  Effect.provideService(SqliteGatewayDatabase, database),
                  Effect.catchTag("TaskControlAuthorityError", (cause) =>
                    refuse(cause.message),
                  ),
                )
              }
            }
          }
          const sourceTask = yield* database.db
            .select()
            .from(taskRows)
            .where(
              eq(
                taskRows.taskId,
                command.provenance.authorityEvidenceRef.taskId,
              ),
            )
            .get()
          const admittedWithTask =
            sourceTask !== undefined &&
            taskRecordEvidenceRefs(
              yield* taskWithAttempts({
                database,
                task: yield* storedTaskOfRow(database, sourceTask),
              }),
            ).some(
              (ref) =>
                canonicalJson(ref) ===
                canonicalJson(command.provenance.authorityEvidenceRef),
            )
          const cited =
            admittedWithTask ||
            (yield* taskCitationResolves({
              database,
              ref: command.provenance.authorityEvidenceRef,
            }))
          if (sourceTask?.rootId !== command.rootId || !cited)
            return yield* refuse(
              "Command authority Evidence must resolve to the exact owned Task record.",
            )
          return yield* Effect.void
        }),
      )
    const ownedTasks = yield* database.db
      .select({ taskId: taskRows.taskId })
      .from(taskRows)
      .where(eq(taskRows.rootId, command.rootId))
      .all()
    const leasedTaskIds =
      graphRevision !== null ? ownedTasks.map((task) => task.taskId) : []
    const cancellationCommands: Array<{
      readonly taskId: string
      readonly commandKey: string
      readonly reason: string
    }> = []
    for (const mutation of graphRevision?.mutations ?? []) {
      if (
        mutation.kind === "reconcile_task" &&
        mutation.disposition !== "retain"
      )
        cancellationCommands.push({
          taskId: mutation.taskGoalRef.taskId,
          commandKey: `${command.provenance.commandId}:${mutation.taskGoalRef.taskId}`,
          reason: `root Task Goal reconciliation: ${mutation.disposition}`,
        })
    }
    const ordinaryRoot = Effect.gen(function* () {
      const root = yield* authority.getRoot(command.rootId)
      if (Option.isNone(root))
        return yield* refuse("The commanded Task root does not exist.")
      return root.value
    })
    const journalCommand = Effect.gen(function* () {
      if (command.kind !== "rename") return null
      yield* ordinaryRoot
      const person = input.actor.person
      if (person === undefined)
        return yield* refuse("A Task's title names the person who sets it.")
      const retitled = yield* subjectRow
      if (retitled === undefined)
        return yield* Effect.fail(
          new TaskTitleRefusal({
            code: "not_found",
            message: `Task ${command.taskId} is not in root Task ${command.rootId}.`,
          }),
        )
      const binding = yield* tenancy.require({
        schemaVersion: TASK_TENANCY_OWNER_SCHEMA_VERSION,
        rootRef: { kind: "task", taskId: command.rootId },
      })
      const committed = yield* retitleTask({
        taskId: command.taskId,
        spaceId: retitled.spaceId,
        owner: binding.ownerPrincipal,
        author: person,
        idempotencyKey: command.provenance.idempotencyKey,
        input: yield* Schema.decodeUnknownEffect(FleetFactJsonValueSchema)(
          command,
        ),
        title: command.title,
        expectedTitleRevision: command.expectedTitleRevision,
        precondition: authorize(),
      })
      const first = committed.entries[0]
      if (first === undefined)
        return yield* refuse("The root Task command committed no entry.")
      return {
        kind: "journal",
        status: committed.status,
        entries: committed.entries,
        committedAt: first.authoredAt,
      } satisfies TaskCommandOutcome
    })
    const transaction = withSqliteTransaction(
      Effect.gen(function* () {
        const journaled = yield* journalCommand
        if (journaled !== null) return journaled
        yield* authorize()
        const root = yield* authority.getRoot(command.rootId)
        if (Option.isNone(root))
          return yield* refuse("The commanded Task root does not exist.")
        if (command.kind === "update_viewer") {
          if (command.provenance.author.kind !== "context_identity")
            return yield* refuse(
              "Viewer filing belongs to its authenticated Context Identity.",
            )
          const filed = yield* authority.updateViewer(
            command.state,
            command.expectedViewerRevision,
            command.provenance.author.contextIdentityId,
          )
          return {
            kind: "viewer",
            committedAt: filed.updatedAt,
          } satisfies TaskCommandOutcome
        }
        if (command.kind === "rename")
          return yield* refuse("A root Task's title is a mergeable setting.")
        const held = yield* readTaskCommandRecords({
          database,
          rootId: command.rootId,
        })
        const prior = held.filter(
          (record) =>
            record.command.provenance.commandId ===
              command.provenance.commandId ||
            record.command.provenance.idempotencyKey ===
              command.provenance.idempotencyKey,
        )
        const retained = prior[0]
        if (retained !== undefined) {
          if (
            prior.length > 1 ||
            canonicalJson(retained.command) !== canonicalJson(command)
          )
            return yield* Effect.fail(
              new TaskControlCommitError({
                code: "idempotency_conflict",
                message:
                  "The root Task command identity already commits different bytes.",
              }),
            )
          return {
            kind: "control",
            evidenceRef: taskCommandEffectRef(retained),
            committedAt: retained.entry.authoredAt,
          } satisfies TaskCommandOutcome
        }
        const domain = taskControlDomain(command)
        const expectedHead =
          "expectedControlHeadRevisionId" in command
            ? command.expectedControlHeadRevisionId
            : null
        const heads = taskControlHeads(
          yield* Effect.forEach(held, taskControlOf),
        )
        if (
          (domain === "result" || domain === "retention") &&
          heads[domain] !== expectedHead
        )
          return yield* Effect.fail(
            new TaskControlCommitError({
              code: "stale_head",
              message:
                "The root Task control command must replace its caller's exact expected head.",
            }),
          )
        if (command.kind === "retention" && subjectId !== command.rootId) {
          if ((yield* subjectRow) === undefined)
            return yield* refuse(
              `Task ${subjectId} is not in root Task ${command.rootId}.`,
            )
          return {
            kind: "subtree_delete",
            taskId: subjectId,
          } satisfies TaskCommandOutcome
        }
        const commandAuthor = input.actor.person ?? {
          kind: "runtime" as const,
          for: input.actor.ownerPrincipal,
        }
        const place = yield* conversations.placeOfTask(command.rootId)
        const restingSettledRoot = readStoredTask(
          database,
          command.rootId,
        ).pipe(
          Effect.map((stored) => stored?.settlement?.lifecycle === "terminal"),
        )
        const committed = yield* commitTaskCommand({
          journal,
          place,
          rootId: command.rootId,
          command,
          kind: command.kind,
          parentRevisionId: expectedHead,
          author: commandAuthor,
          causes: [],
        }).pipe(
          Effect.catchIf(
            (cause) =>
              command.kind === "retention" &&
              command.action !== "delete" &&
              cause instanceof JournalCommitError &&
              cause.code === "seat_not_held",
            (refused) =>
              Effect.flatMap(restingSettledRoot, (resting) =>
                resting && command.kind === "retention"
                  ? commitRestedRootRetention({
                      journal,
                      place,
                      command,
                      parentRevisionId: expectedHead,
                      author: commandAuthor,
                    })
                  : Effect.fail(refused),
              ),
          ),
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.catchIf(
            (cause) =>
              cause instanceof JournalRefusal &&
              cause.code === "domain_refused",
            (cause) =>
              Effect.fail(
                new TaskControlCommitError({
                  code: "invalid_record",
                  message: cause.message,
                }),
              ),
          ),
        )
        const commandEntry = committed.entries[0]
        if (commandEntry === undefined)
          return yield* refuse("The root Task command committed no entry.")
        const record = {
          effectEvidenceRef: taskCommandEffectRef({
            entry: commandEntry,
            command,
          }),
          committedAt: commandEntry.authoredAt,
        }
        const commandCause = [
          { factId: commandEntry.entryId, payloadDigest: commandEntry.entryId },
        ]
        yield* boundary(
          Effect.gen(function* () {
            if (command.kind === "revise_goal") {
              yield* kernel.reconcileAdmittedGoal({
                revision: command.goal,
                causes: commandCause,
                author: commandAuthor,
              })
              yield* authority.reconcileGoal({
                goal: command.goal,
                graph: command.graphRevision,
              })
            }
            if (command.kind === "revise_task") {
              if (command.taskId === command.rootId)
                return yield* refuse(
                  "Revise a root Task through the root Task goal reconciliation command.",
                )
              yield* kernel.reconcileAdmittedGoal({
                revision: command.revision,
                causes: commandCause,
                author: commandAuthor,
              })
            }
            if (
              command.kind === "revise_task" ||
              command.kind === "admit_graph"
            )
              yield* authority.appendGraph(
                command.kind === "revise_task"
                  ? command.graphRevision
                  : command.revision,
              )
            if (graphRevision !== null)
              yield* commitTaskGraphRevised({
                journal,
                place: yield* conversations.placeOfTask(command.rootId),
                revision: graphRevision,
                author: commandAuthor,
              })
            if (graphRevision !== null) {
              for (const mutation of graphRevision.mutations) {
                if (
                  mutation.kind === "reconcile_task" &&
                  mutation.disposition !== "retain"
                )
                  yield* scheduler
                    .recordTaskCancellation({
                      taskId: mutation.taskGoalRef.taskId,
                      commandKey: `${command.provenance.commandId}:${mutation.taskGoalRef.taskId}`,
                      reason: `root Task Goal reconciliation: ${mutation.disposition}`,
                      requestedAt: record.committedAt,
                      evidenceRefs: [
                        record.effectEvidenceRef,
                        mutation.evidenceRef,
                      ],
                    })
                    .pipe(Effect.provideService(Crypto.Crypto, crypto))
              }
              yield* flushSqliteTransactionBatches()
            }
            if (command.kind === "select_result") {
              const row = yield* database.db
                .select()
                .from(taskRows)
                .where(
                  and(
                    eq(taskRows.rootId, command.rootId),
                    eq(taskRows.taskId, command.taskId),
                  ),
                )
                .get()
              const selected = yield* taskCitationResolves({
                database,
                ref: command.resultEvidenceRef,
              })
              if (
                !row ||
                !selected ||
                command.resultEvidenceRef.taskId !== command.taskId
              )
                return yield* refuse(
                  "root Task result selection must resolve the exact owned Task Evidence.",
                )
            }
            return yield* Effect.void
          }),
        )
        return {
          kind: "control",
          evidenceRef: record.effectEvidenceRef,
          committedAt: record.committedAt,
        } satisfies TaskCommandOutcome
      }),
      database,
    )
    const committed = yield* leasedTaskIds.length === 0
      ? transaction
      : kernel.withTaskTransactions(leasedTaskIds, transaction)
    for (const cancellation of cancellationCommands)
      yield* afterSqliteTransactionCommit(
        scheduler
          .cancelTask(cancellation)
          .pipe(Effect.provideService(Crypto.Crypto, crypto), Effect.asVoid),
        database,
        `complete-cancellation:${cancellation.commandKey}`,
      )
    return committed
  })

export const executeTaskCommand = (input: {
  readonly actor: TaskCommandActor
  readonly command: TaskCommand
}) =>
  decideTaskCommand(input).pipe(
    Effect.mapError(taskCommandRefusalOf(input.command.provenance.commandId)),
  )
