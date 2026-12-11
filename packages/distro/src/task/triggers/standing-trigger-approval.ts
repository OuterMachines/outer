import { answerApproves } from "#outer/task/authority/request-approval"
import { TaskGraphAdmissionService } from "#outer/task/composition/task-graph-admission"
import { AdmitSubmissionContractError } from "#outer/roots/admit-submission-command"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskQueryService } from "#outer/task/queries/service"
import {
  admitTaskTriggerSources,
  scheduleProviderOrUnavailable,
} from "#outer/task/triggers/trigger-admission"
import { readSpaceRulesView } from "#outer/spaces/space-rules-read"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { RuntimeSchedulerProviderService } from "@outer/services/scheduler"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import type { RuntimeInteractionRecord } from "#outer/runtime/interaction-repository"
import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskView } from "@outer/gate/contracts/task"
import type { RequestRefusal } from "@outer/gate/contracts/task-external"
import {
  flattenTaskCreateTrees,
  type TaskGraphProposal,
  TaskGraphProposalSchema,
} from "@outer/gate/contracts/task-graph"
import {
  taskTriggerLabel,
  TaskTriggerSchema,
  type TaskTrigger,
} from "@outer/gate/contracts/task-trigger"
import { TaskForkedTurnSchema } from "@outer/gate/contracts/task-execution"
import { Clock, Effect, Option, Predicate, Schema } from "effect"

const STANDING_TRIGGER_APPROVAL_REQUESTER = "standing-triggers"

const StandingTriggerApprovalSchema = Schema.Struct({
  proposal: TaskGraphProposalSchema,
  actorAttemptId: Schema.NonEmptyString,
  authorityRefs: Schema.Array(Schema.String),
  proposedAt: Schema.NonEmptyString,
  forkedConversation: Schema.optional(Schema.Array(TaskForkedTurnSchema)),
})
type StandingTriggerApproval = Schema.Schema.Type<
  typeof StandingTriggerApprovalSchema
>

const encodeApproval = Schema.encodeEffect(StandingTriggerApprovalSchema)
const decodeApproval = Schema.decodeUnknownEffect(StandingTriggerApprovalSchema)
const decodeJsonObject = Schema.decodeUnknownEffect(GatewayJsonObjectSchema)

export function standingTriggerTasks(
  proposal: Pick<TaskGraphProposal, "trees">,
) {
  return flattenTaskCreateTrees(proposal.trees)
    .map(({ node }) => node)
    .filter((task) => task.standing === true && task.triggers !== undefined)
}

function standingTriggerApprovalRequestId(proposalId: string) {
  return `standing-triggers:${proposalId}`
}

function approvalMessage(proposal: TaskGraphProposal) {
  return [
    "Allow these standing Tasks to run each time their triggers fire?",
    ...standingTriggerTasks(proposal).map(
      (task) =>
        `${task.goal.statement}: ${(task.triggers ?? [])
          .map((trigger) => taskTriggerLabel(trigger.source))
          .join("; ")}`,
    ),
  ].join("\n")
}

export const requestStandingTriggerApproval = <A, E, R>(input: {
  readonly request: (interaction: {
    readonly requester: string
    readonly interaction: Omit<
      RuntimeInteractionRecord,
      "spaceSlug" | "rootId" | "taskId" | "attemptId" | "addressing"
    >
  }) => Effect.Effect<A, E, R>
  readonly task: Pick<TaskView, "taskId" | "identity">
  readonly author: OwnerPrincipalRef
  readonly approval: StandingTriggerApproval
}) =>
  Effect.gen(function* () {
    const id = standingTriggerApprovalRequestId(
      input.approval.proposal.proposalId,
    )
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const requested = yield* input.request({
      requester: STANDING_TRIGGER_APPROVAL_REQUESTER,
      interaction: {
        id,
        personId: input.task.identity.personId,
        spaceId: input.task.identity.spaceId,
        kind: "permission",
        status: "pending",
        response: null,
        createdAt: at,
        updatedAt: at,
        payload: {
          addressee: { kind: "person", principals: [input.author] },
          scope: {
            taskId: input.task.taskId,
            attemptId: input.approval.actorAttemptId,
          },
          wait: true,
          standingTriggers: yield* decodeJsonObject(
            yield* encodeApproval(input.approval),
          ),
          presentation: {
            message: approvalMessage(input.approval.proposal),
            options: [
              { id: "approve", label: "Allow" },
              { id: "deny", label: "Deny" },
            ],
          },
          optionResolution: {
            approve: { outcome: "grant" },
            deny: { outcome: "reject" },
          },
        },
      },
    })
    return { id, requested }
  })

const AddedTriggerApprovalSchema = Schema.Struct({
  taskId: Schema.NonEmptyString,
  trigger: TaskTriggerSchema,
})
const encodeAddedTrigger = Schema.encodeEffect(AddedTriggerApprovalSchema)
const decodeAddedTrigger = Schema.decodeUnknownEffect(
  AddedTriggerApprovalSchema,
)

export const requestAddedTriggerApproval = <A, E, R>(input: {
  readonly request: (interaction: {
    readonly requester: string
    readonly interaction: Omit<
      RuntimeInteractionRecord,
      "spaceSlug" | "rootId" | "taskId" | "attemptId" | "addressing"
    >
  }) => Effect.Effect<A, E, R>
  readonly asking: Pick<TaskView, "taskId" | "identity">
  readonly attemptId: string
  readonly author: OwnerPrincipalRef
  readonly taskId: string
  readonly trigger: TaskTrigger
}) =>
  Effect.gen(function* () {
    const id = `standing-trigger:${input.taskId}:${input.trigger.key}:${input.attemptId}`
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const requested = yield* input.request({
      requester: STANDING_TRIGGER_APPROVAL_REQUESTER,
      interaction: {
        id,
        personId: input.asking.identity.personId,
        spaceId: input.asking.identity.spaceId,
        kind: "permission",
        status: "pending",
        response: null,
        createdAt: at,
        updatedAt: at,
        payload: {
          addressee: { kind: "person", principals: [input.author] },
          scope: { taskId: input.asking.taskId, attemptId: input.attemptId },
          wait: true,
          addedStandingTrigger: yield* decodeJsonObject(
            yield* encodeAddedTrigger({
              taskId: input.taskId,
              trigger: input.trigger,
            }),
          ),
          presentation: {
            message: `Allow standing Task ${input.taskId} to run each time this trigger fires?\n${input.trigger.label}`,
            options: [
              { id: "approve", label: "Allow" },
              { id: "deny", label: "Deny" },
            ],
          },
          optionResolution: {
            approve: { outcome: "grant" },
            deny: { outcome: "reject" },
          },
        },
      },
    })
    return { id, requested }
  })

export function isStandingTriggerApproval(
  interaction: Pick<RuntimeInteractionRecord, "payload">,
) {
  return (
    interaction.payload.standingTriggers !== undefined ||
    interaction.payload.addedStandingTrigger !== undefined
  )
}

const admitApprovedAddedTrigger = (interaction: RuntimeInteractionRecord) =>
  Effect.gen(function* () {
    const decoded = yield* decodeAddedTrigger(
      interaction.payload.addedStandingTrigger,
    ).pipe(Effect.option)
    if (Option.isNone(decoded))
      return Option.some<RequestRefusal>({
        code: "failed",
        message: "The approved trigger could not be read, so it was not added.",
      })
    const { taskId, trigger } = decoded.value
    const queries = yield* Effect.serviceOption(TaskQueryService)
    if (Option.isSome(queries)) {
      const task = yield* queries.value.getTask(taskId)
      if (
        Option.isNone(task) ||
        task.value.settlement?.lifecycle === "terminal"
      )
        return Option.some<RequestRefusal>({
          code: "not_authorized",
          message:
            "The Task is no longer open, so the approved trigger was not added.",
        })
      const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
      const loadedPlugins = yield* Effect.serviceOption(LoadedPlugins)
      if (Option.isSome(database) && Option.isSome(loadedPlugins)) {
        const rulesView = yield* readSpaceRulesView({
          database: database.value,
          spaceId: task.value.identity.spaceId,
          versionId: null,
          mainVersionId: undefined,
        }).pipe(Effect.orElseSucceed(() => null))
        const scheduler = yield* scheduleProviderOrUnavailable
        const admitted = yield* admitTaskTriggerSources({
          triggers: [trigger],
          task: {
            standing: task.value.standing === true,
            lineage: task.value.lineage,
            ...(task.value.external === undefined
              ? {}
              : { external: task.value.external }),
          },
          spaceId: task.value.identity.spaceId,
          personId: task.value.identity.personId,
          rules: rulesView?.rules ?? null,
        }).pipe(
          Effect.provideService(SqliteGatewayDatabase, database.value),
          Effect.provideService(LoadedPlugins, loadedPlugins.value),
          Effect.provideService(RuntimeSchedulerProviderService, scheduler),
          Effect.as(Option.none<RequestRefusal>()),
          Effect.catchTag("TaskTriggerAdmissionError", (error) =>
            Effect.succeed(
              Option.some<RequestRefusal>({
                code: "not_authorized",
                message: error.message,
              }),
            ),
          ),
        )
        if (Option.isSome(admitted)) return admitted
      }
    }
    yield* (yield* TaskCommandService).replaceTriggers({
      taskId,
      change: (current) => [
        ...current.filter((candidate) => candidate.key !== trigger.key),
        trigger,
      ],
    })
    return Option.none<RequestRefusal>()
  })

function contractErrorWithin(
  error: unknown,
): Option.Option<AdmitSubmissionContractError> {
  for (
    let current: unknown = error;
    current !== null && current !== undefined;
    current = Predicate.hasProperty(current, "cause")
      ? current.cause
      : undefined
  )
    if (current instanceof AdmitSubmissionContractError)
      return Option.some(current)
  return Option.none()
}

export const admitApprovedStandingTriggers = (
  interaction: RuntimeInteractionRecord,
) =>
  Effect.gen(function* () {
    if (
      !isStandingTriggerApproval(interaction) ||
      !answerApproves(interaction.response)
    )
      return Option.none<RequestRefusal>()
    if (interaction.payload.addedStandingTrigger !== undefined)
      return yield* admitApprovedAddedTrigger(interaction)
    const decoded = yield* decodeApproval(
      interaction.payload.standingTriggers,
    ).pipe(Effect.option)
    if (Option.isNone(decoded))
      return Option.some<RequestRefusal>({
        code: "failed",
        message:
          "The approved standing Tasks could not be read, so none was created.",
      })
    const approval = decoded.value
    const graphAdmission = yield* Effect.serviceOption(
      TaskGraphAdmissionService,
    )
    if (Option.isNone(graphAdmission))
      return Option.some<RequestRefusal>({
        code: "failed",
        message: "This computer cannot admit the approved standing Tasks.",
      })
    const roots = yield* Effect.serviceOption(TaskAuthorityRepository)
    const root = Option.isSome(roots)
      ? yield* roots.value.getRoot(approval.proposal.rootId)
      : Option.none()
    const proposal =
      Option.isSome(root) && root.value.kind === "ordinary"
        ? {
            ...approval.proposal,
            expectedPriorHeadRevisionId: root.value.graphHeadRevisionId,
          }
        : approval.proposal
    const commands = yield* TaskCommandService
    return yield* graphAdmission.value
      .admit({
        proposal,
        actorAttemptId: approval.actorAttemptId,
        authorityRefs: approval.authorityRefs,
        proposedAt: approval.proposedAt,
        ...(approval.forkedConversation === undefined
          ? {}
          : { forkedConversation: approval.forkedConversation }),
        onCommitted: (receipt) =>
          commands.releaseWithin(
            receipt.labelMap.map((entry) => entry.taskRef.taskId),
          ),
      })
      .pipe(
        Effect.as(Option.none<RequestRefusal>()),
        Effect.catchTag("TaskGraphAdmissionRefused", (refusal) =>
          Effect.succeed(
            Option.some<RequestRefusal>({
              code: "not_authorized",
              message: refusal.message,
            }),
          ),
        ),
        Effect.catchTag("TaskGraphAdmissionError", (error) =>
          Option.match(contractErrorWithin(error), {
            onSome: (contract) =>
              Effect.succeed(
                Option.some<RequestRefusal>({
                  code: "not_authorized",
                  message: contract.message,
                }),
              ),
            onNone: () => Effect.fail(error),
          }),
        ),
      )
  })
