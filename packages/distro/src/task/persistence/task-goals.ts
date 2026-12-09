import {
  FleetEd25519Verifier,
  type FleetFactJsonValue,
} from "@outer/gate/contracts/fleet-fact"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import {
  TaskAuthorityIdSchema,
  RootGoalRefSchema,
  TaskMutationProvenanceSchema,
  RootRevisionNumberSchema,
  TASK_GOAL_SCHEMA_VERSION,
  TaskGoalRefSchema,
  TaskGoalRevisionSchema,
  type TaskGoalRef,
  type TaskGoalRevision,
} from "@outer/gate/contracts/root-goal"
import {
  AuthoredSubmissionSchema,
  type AuthoredSubmission,
} from "@outer/gate/contracts/task"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import { flushSqliteTransactionBatches } from "#outer/database/sqlite-transaction"
import { cachedTaskSpaceId } from "#outer/task/persistence/task-space"
import { makeWeighedCache, type WeighedCache } from "#outer/util/weighed-cache"
import {
  taskRowEpoch,
  taskRowReaderOf,
} from "#outer/task/persistence/task-row-generations"
import {
  directJournalReads,
  type JournalReads,
} from "#outer/journal/journal-reads"
import {
  journalCommandId,
  journalPersistence,
  journalRefusal,
  journalSpaceScope,
  journalReadableRecordSchemaVersions,
  type JournalEntry,
} from "#outer/journal/entry"
import {
  CONVERSATION_TURN,
  conversationTurnKind,
} from "#outer/conversation/conversation-kinds"
import { ConversationTurnSchema } from "#outer/conversation/conversation-values"
import { turnText } from "#outer/conversation/turn-text"
import { asWritten } from "#outer/journal/as-written"
import {
  TASK_ADMITTED,
  TASK_GOAL_REVISED,
  TASK_KIND_VERSION,
} from "#outer/task/persistence/task-admission-author"

const decodeGoal = Schema.decodeUnknownEffect(TaskGoalRevisionSchema, {
  onExcessProperty: "error",
})

export function goalOf(value: FleetFactJsonValue | undefined) {
  return value === undefined
    ? Effect.fail(
        journalRefusal(
          "content_missing",
          "A Task's goal arrived without its content.",
        ),
      )
    : decodeGoal(value).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Task's goal is not an exact current goal revision.",
            cause,
          ),
        ),
      )
}

const TurnGoalSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TASK_GOAL_SCHEMA_VERSION),
  ref: TaskGoalRefSchema,
  revision: RootRevisionNumberSchema,
  parentRevisionId: Schema.NullOr(TaskAuthorityIdSchema),
  rootGoalRef: Schema.NullOr(RootGoalRefSchema),
  goal: Schema.Struct({ turnId: TaskAuthorityIdSchema }),
  provenance: TaskMutationProvenanceSchema,
  contentAddress: GatewayContentAddressSchema,
})
type TurnGoal = Schema.Schema.Type<typeof TurnGoalSchema>

export type AdmittedGoal = TaskGoalRevision | TurnGoal

function namesItsTurn(goal: AdmittedGoal): goal is TurnGoal {
  return "turnId" in goal.goal
}

const decodeAdmittedGoal = Schema.decodeUnknownEffect(
  Schema.Union([TaskGoalRevisionSchema, TurnGoalSchema]),
  { onExcessProperty: "error" },
)

export function admittedGoalOf(value: FleetFactJsonValue | undefined) {
  return value === undefined
    ? Effect.fail(
        journalRefusal(
          "content_missing",
          "A Task's admission arrived without its goal.",
        ),
      )
    : decodeAdmittedGoal(value).pipe(
        Effect.mapError((cause) =>
          journalRefusal(
            "invalid_entry",
            "A Task's admission carries no exact initial goal.",
            cause,
          ),
        ),
      )
}

export function admittedGoalContent(input: {
  readonly goal: TaskGoalRevision
  readonly turn:
    | {
        readonly turnId: string
        readonly submission: AuthoredSubmission
      }
    | undefined
}): AdmittedGoal {
  return input.turn !== undefined &&
    input.goal.goal.details === null &&
    input.goal.goal.statement === turnText(input.turn.submission)
    ? { ...input.goal, goal: { turnId: input.turn.turnId } }
    : input.goal
}

function goalFromTurn(input: {
  readonly reads: JournalReads
  readonly spaceId: string
  readonly taskId: string
  readonly goal: TurnGoal
}) {
  return Effect.gen(function* () {
    const verifier = yield* Effect.serviceOption(FleetEd25519Verifier)
    const commandId = Option.isNone(verifier)
      ? undefined
      : yield* journalCommandId({
          kind: CONVERSATION_TURN,
          subject: input.taskId,
          idempotencyKey: input.goal.goal.turnId,
        }).pipe(
          Effect.provideService(FleetEd25519Verifier, verifier.value),
          Effect.mapError((cause) =>
            journalRefusal(
              "invalid_entry",
              "The turn a Task's goal names has no command identity.",
              cause,
            ),
          ),
        )
    const turns = yield* input.reads.entries({
      scope: journalSpaceScope(input.spaceId),
      groups: ["conversation"],
      subject: input.taskId,
      commandId,
      recordSchemaVersions: conversationTurnKind.recordSchemaVersions,
    })
    const decodeTurn = Schema.decodeUnknownOption(ConversationTurnSchema)
    const turn = turns.find((entry) => {
      const value = decodeTurn(entry.value)
      return (
        Option.isSome(value) && value.value.turnId === input.goal.goal.turnId
      )
    })
    const digest = turn?.content[0]
    if (digest === undefined) return Option.none<TaskGoalRevision>()
    const submission = (yield* input.reads.content([digest])).get(digest)
    if (submission === undefined) return Option.none<TaskGoalRevision>()
    const authored = yield* Schema.decodeUnknownEffect(
      AuthoredSubmissionSchema,
    )(yield* asWritten(submission)).pipe(
      Effect.mapError((cause) =>
        journalRefusal(
          "invalid_entry",
          "The turn a Task's goal names carries no exact submission.",
          cause,
        ),
      ),
    )
    return Option.some(
      yield* goalOf({
        ...input.goal,
        goal: { statement: turnText(authored), details: null },
      }),
    )
  })
}

export function taskGoalRecordSchemaVersions() {
  return [TASK_ADMITTED, TASK_GOAL_REVISED].flatMap((kind) =>
    journalReadableRecordSchemaVersions(kind, TASK_KIND_VERSION),
  )
}

export function taskGoalDigests(
  entry: Pick<JournalEntry, "kind" | "content">,
): ReadonlyArray<string> {
  const digest =
    entry.kind === TASK_ADMITTED ? entry.content[1] : entry.content[0]
  return digest === undefined ? [] : [digest]
}

function readHeldGoals(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly reads?: JournalReads | undefined
}) {
  return Effect.gen(function* () {
    const reads = input.reads ?? directJournalReads(input.database)
    const taskSpace = cachedTaskSpaceId(input.database, input.taskId).pipe(
      Effect.mapError(journalPersistence("The Task row is unreadable.")),
    )
    const spaceId =
      (yield* taskSpace) ??
      (yield* flushSqliteTransactionBatches().pipe(
        Effect.mapError(
          journalPersistence("Pending Task rows could not be written."),
        ),
        Effect.andThen(taskSpace),
      ))
    if (spaceId === undefined) return { goals: [], awaitingTurn: [] }
    const entries = yield* reads.entries({
      scope: journalSpaceScope(spaceId),
      groups: ["conversation"],
      subject: input.taskId,
      recordSchemaVersions: taskGoalRecordSchemaVersions(),
    })
    const digests = entries.flatMap(taskGoalDigests)
    const content = yield* reads.content(digests)
    const goals: Array<TaskGoalRevision> = []
    const awaitingTurn: Array<TaskGoalRef> = []
    for (const digest of digests) {
      const value = content.get(digest)
      if (value === undefined) continue
      const goal = yield* admittedGoalOf(value)
      if (!namesItsTurn(goal)) {
        goals.push(goal)
        continue
      }
      const fromTurn = yield* goalFromTurn({
        reads,
        spaceId,
        taskId: input.taskId,
        goal,
      })
      if (Option.isSome(fromTurn)) goals.push(fromTurn.value)
      else awaitingTurn.push(goal.ref)
    }
    return {
      goals: goals.toSorted((left, right) => left.revision - right.revision),
      awaitingTurn,
    }
  })
}

export function readTaskGoals(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly reads?: JournalReads | undefined
}) {
  return readHeldGoals(input).pipe(Effect.map((held) => held.goals))
}

export function taskGoalAwaitsItsTurn(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly ref: TaskGoalRef
}) {
  return readHeldGoals({
    database: input.database,
    taskId: input.ref.taskId,
  }).pipe(
    Effect.map((held) =>
      held.awaitingTurn.some(
        (ref) =>
          ref.rootId === input.ref.rootId &&
          ref.revisionId === input.ref.revisionId,
      ),
    ),
  )
}

const GOALS_KEPT = 1_024
const GOAL_BYTES_KEPT = 8 * 1024 * 1024
const GOAL_OVERHEAD_BYTES = 256

type KeptGoal = { readonly epoch: number; readonly goal: TaskGoalRevision }

const keptGoals = new Map<string, WeighedCache<string, KeptGoal>>()

function keptGoalsOf(database: SqliteGatewayDatabaseService) {
  const held = keptGoals.get(database.path)
  if (held !== undefined) return held
  const made = makeWeighedCache<string, KeptGoal>({
    entries: GOALS_KEPT,
    bytes: GOAL_BYTES_KEPT,
    weigh: ({ goal }) =>
      GOAL_OVERHEAD_BYTES +
      2 * (goal.goal.statement.length + (goal.goal.details?.length ?? 0)),
  })
  keptGoals.set(database.path, made)
  return made
}

export function readTaskGoal(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly ref: TaskGoalRef
  readonly reads?: JournalReads | undefined
}) {
  return Effect.gen(function* () {
    const kept = keptGoalsOf(input.database)
    const key = `${input.ref.rootId}\u0000${input.ref.taskId}\u0000${input.ref.revisionId}`
    const epoch = taskRowEpoch(input.database)
    const held = kept.get(key)
    if (input.reads === undefined && held?.epoch === epoch)
      return Option.some(held.goal)
    const found = Option.fromNullishOr(
      (yield* readTaskGoals({
        database: input.database,
        taskId: input.ref.taskId,
        reads: input.reads,
      })).find(
        (goal) =>
          goal.ref.rootId === input.ref.rootId &&
          goal.ref.revisionId === input.ref.revisionId,
      ),
    )
    if (
      input.reads !== undefined ||
      Option.isNone(found) ||
      taskRowEpoch(input.database) !== epoch ||
      (yield* taskRowReaderOf(input.database)).kind === "write"
    )
      return found
    kept.set(key, { epoch, goal: found.value })
    return found
  })
}
