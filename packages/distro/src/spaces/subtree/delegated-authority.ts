import {
  type ContextIdentityOwnerPrincipalRef,
  ContextIdentityOwnerPrincipalRefSchema,
} from "@outer/gate/contracts/owner-principal"
import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import { type TaskRecord, type TaskView } from "@outer/gate/contracts/task"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq, inArray } from "drizzle-orm"
import { Context, Effect, Layer, Option, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { answerApproves } from "#outer/task/authority/request-approval"
import {
  requestAnswerAwaitsDomain,
  requestPersonOf,
  requestRecordOf,
} from "#outer/task/persistence/request-task-projection"
import { CollectiveMembershipAuthority } from "#outer/collectives/collective-membership-authority"
import { isCurrentTargetApprover } from "#outer/spaces/subtree/delegation-approval"
import { TaskQueryService } from "#outer/task/queries/service"
import { SpaceRepository } from "#outer/spaces/space-repository"

export const DelegatedAuthoritySchema = Schema.Struct({
  author: ContextIdentityOwnerPrincipalRefSchema,
  approver: Schema.NullOr(ContextIdentityOwnerPrincipalRefSchema),
  expiresAt: Schema.NullOr(Schema.NonEmptyString),
})
export type DelegatedAuthority = Schema.Schema.Type<
  typeof DelegatedAuthoritySchema
>

export class DelegatedTaskAuthorityRefused extends Schema.TaggedError<DelegatedTaskAuthorityRefused>()(
  "DelegatedTaskAuthorityRefused",
  {
    code: Schema.Literals([
      "authority_expired",
      "author_not_member",
      "approver_not_member",
      "member_approval_missing",
      "delegation_refused",
      "authority_unavailable",
    ]),
    message: Schema.String,
  },
) {}

function delegatedAuthorityOf(
  task: Pick<TaskView, "metadata">,
): Effect.Effect<
  Option.Option<DelegatedAuthority>,
  DelegatedTaskAuthorityRefused
> {
  if (task.metadata === undefined || !("delegatedAuthority" in task.metadata))
    return Effect.succeedNone
  return Schema.decodeUnknownEffect(DelegatedAuthoritySchema)(
    task.metadata["delegatedAuthority"],
    { onExcessProperty: "error" },
  ).pipe(
    Effect.map(Option.some),
    Effect.mapError(
      () =>
        new DelegatedTaskAuthorityRefused({
          code: "authority_unavailable",
          message:
            "The delegated Task's recorded authority cannot be read, so it is refused rather than run unchecked.",
        }),
    ),
  )
}

const decodeDelegationCommand = Schema.decodeUnknownOption(
  Schema.Struct({
    authoredFrom: Schema.Struct({
      commandId: Schema.String,
      commandDigest: Schema.String,
    }),
  }),
)
const decodeMemberApproval = Schema.decodeUnknownOption(
  Schema.Struct({ commandId: Schema.String }),
)

function memberApprovalOf(
  task: Pick<TaskView, "taskId" | "dependsOn" | "metadata">,
) {
  return Effect.gen(function* () {
    const dependencies = task.dependsOn.map((dependency) => dependency.taskId)
    const none = {
      approver: Option.none<ContextIdentityOwnerPrincipalRef>(),
      asked: false,
    }
    if (dependencies.length === 0) return none
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select()
      .from(taskRows)
      .where(inArray(taskRows.taskId, dependencies))
      .all()
    let asked = false
    for (const row of rows) {
      const request = yield* storedTaskOfRow(database, row)
      const external = request.external
      if (external?.kind !== "request" || external.askingAttemptId !== null)
        continue
      const record = yield* requestRecordOf({ database, task: request })
      if (record === null && !requestDecided(request)) {
        asked = true
        continue
      }
      if (record === null || record.payload.delegationApproval === undefined)
        continue
      if (external.askingTaskId !== task.taskId) {
        const command = decodeDelegationCommand(task.metadata)
        const approval = decodeMemberApproval(record.payload.delegationApproval)
        if (
          Option.isNone(command) ||
          Option.isNone(approval) ||
          command.value.authoredFrom.commandId !== approval.value.commandId
        )
          continue
        const asking = yield* database.db
          .select()
          .from(taskRows)
          .where(eq(taskRows.taskId, external.askingTaskId))
          .get()
        const askingCommand =
          asking === undefined
            ? Option.none()
            : decodeDelegationCommand(
                (yield* storedTaskOfRow(database, asking)).metadata,
              )
        if (
          Option.isNone(askingCommand) ||
          askingCommand.value.authoredFrom.commandDigest !==
            command.value.authoredFrom.commandDigest
        )
          continue
      }
      const result = request.settlement?.externalResult
      if (!requestDecided(request)) {
        asked = true
        continue
      }
      if (
        result?.kind === "request" &&
        result.outcome === "answered" &&
        result.applied?.refusal === null &&
        answerApproves(record.response)
      )
        return { approver: requestPersonOf(request), asked: true }
    }
    return { ...none, asked }
  })
}

function requestDecided(request: Pick<TaskRecord, "external" | "settlement">) {
  return (
    request.settlement?.lifecycle === "terminal" &&
    !requestAnswerAwaitsDomain(request)
  )
}

function inboundDelegationLaw(spaceId: string) {
  return Effect.gen(function* () {
    return yield* (yield* SpaceRepository).loadCurrentLaw(spaceId).pipe(
      Effect.map((law) => law.inboundDelegation),
      Effect.catchTag("SpaceRepositoryError", (error) =>
        error.code === "not_found"
          ? Effect.succeed<
              "allow" | "member_approval_required" | "refuse" | undefined
            >(undefined)
          : Effect.fail(error),
      ),
    )
  })
}

function authorizeDelegatedTask(input: {
  readonly task: Pick<
    TaskView,
    "metadata" | "spaceRef" | "taskId" | "dependsOn" | "returnTo"
  >
  readonly evaluatedAt: string
}) {
  return Effect.gen(function* () {
    const authority = yield* delegatedAuthorityOf(input.task)
    if (Option.isNone(authority)) return yield* Effect.void
    const spaceId = input.task.spaceRef.spaceId
    if (
      authority.value.expiresAt !== null &&
      authority.value.expiresAt <= input.evaluatedAt
    )
      return yield* new DelegatedTaskAuthorityRefused({
        code: "authority_expired",
        message: `The delegated Task's authority expired at ${authority.value.expiresAt}.`,
      })
    if (
      !(yield* isCurrentTargetApprover({
        spaceId,
        principal: authority.value.author,
      }))
    )
      return yield* new DelegatedTaskAuthorityRefused({
        code: "author_not_member",
        message:
          "The person who delegated this Task no longer stands in its Space.",
      })
    const member =
      authority.value.approver === null
        ? yield* memberApprovalOf(input.task)
        : null
    const approver =
      authority.value.approver ??
      (member === null ? null : Option.getOrNull(member.approver))
    const crossSpace =
      input.task.returnTo?.route !== undefined &&
      input.task.returnTo.route.spaceId !== spaceId
    const inboundLaw = crossSpace
      ? yield* inboundDelegationLaw(spaceId)
      : undefined
    if (inboundLaw === "refuse")
      return yield* new DelegatedTaskAuthorityRefused({
        code: "delegation_refused",
        message: "This Space refuses delegated Tasks from other Spaces.",
      })
    if (
      approver === null &&
      member?.asked !== true &&
      inboundLaw === "member_approval_required"
    )
      return yield* new DelegatedTaskAuthorityRefused({
        code: "member_approval_missing",
        message:
          "This Space runs delegated Task from another computer only after one of its members approves it, and no member was asked or approved this Task.",
      })
    if (
      approver !== null &&
      !(yield* isCurrentTargetApprover({ spaceId, principal: approver }))
    )
      return yield* new DelegatedTaskAuthorityRefused({
        code: "approver_not_member",
        message:
          "The member who approved this delegated Task is no longer a member of its Space.",
      })
    return yield* Effect.void
  })
}

type DelegatedTaskAuthorityApi = {
  readonly authorize: (input: {
    readonly taskId: string
    readonly evaluatedAt: string
  }) => Effect.Effect<void, DelegatedTaskAuthorityRefused>
}

export class DelegatedTaskAuthority extends Context.Service<
  DelegatedTaskAuthority,
  DelegatedTaskAuthorityApi
>()("@outer/distro/DelegatedTaskAuthority") {}

export const delegatedTaskAuthorityLayer = Layer.effect(
  DelegatedTaskAuthority,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const collectives = yield* CollectiveMembershipAuthority
    const spaceRepository = yield* SpaceRepository
    const tasks = yield* TaskQueryService
    return DelegatedTaskAuthority.of({
      authorize: (input) =>
        Effect.gen(function* () {
          const task = yield* tasks.getTask(input.taskId)
          if (Option.isNone(task))
            return yield* new DelegatedTaskAuthorityRefused({
              code: "authority_unavailable",
              message: `Task ${input.taskId} is unavailable for its authority check.`,
            })
          yield* authorizeDelegatedTask({
            task: task.value,
            evaluatedAt: input.evaluatedAt,
          })
          return yield* Effect.void
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.provideService(CollectiveMembershipAuthority, collectives),
          Effect.provideService(SpaceRepository, spaceRepository),
          Effect.catch((cause) =>
            cause instanceof DelegatedTaskAuthorityRefused
              ? Effect.fail(cause)
              : Effect.fail(
                  new DelegatedTaskAuthorityRefused({
                    code: "authority_unavailable",
                    message: `The delegated Task's current authority could not be read: ${String(cause)}`,
                  }),
                ),
          ),
        ),
    })
  }),
)
