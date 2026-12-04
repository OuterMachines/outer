import { personRef } from "@outer/gate/contracts/context-identity"
import { programLanguageOf } from "@outer/gate/contracts/task-execution"
import {
  agentWithoutPlace,
  TaskPlaceAuthority,
} from "#outer/execution-host/task-place"
import {
  inheritedTaskEnvironment,
  taskPlacePin,
} from "@outer/gate/contracts/space-places"
import {
  gatherOfferedPlaces,
  nothingGathered,
  type OfferedPlacesHeld,
  withOfferedPlaces,
} from "#outer/execution-host/space-place-attachments"
import {
  ADMIT_SUBMISSION_SCHEMA_VERSION,
  AdmitSubmissionTaskPlanSchema,
  type AdmitSubmissionCommand,
  type AdmitSubmissionResult,
  type AdmitSubmissionTaskPlan,
} from "@outer/gate/contracts/admit-submission"
import type { ExecutionSelectionTuple } from "@outer/gate/contracts/execution-selection"
import type { TaskAttemptRef, TaskView } from "@outer/gate/contracts/task"
import {
  decodeTaskGraphProposal,
  type TaskCreateNodeEncoded,
  type TaskGraphAdmissionReceipt,
} from "@outer/gate/contracts/task-graph"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  Clock,
  Context,
  Data,
  Effect,
  Layer,
  Option,
  Schema,
  type Types,
} from "effect"
import {
  AdmitSubmissionCommandService,
  type TaskAdmissionAuthority,
} from "#outer/roots/admit-submission-command"
import { TaskAuthorityRepository } from "#outer/roots/authority-repository"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskGraphAdmissionService } from "#outer/task/composition/task-graph-admission"
import { TaskQueryService } from "#outer/task/queries/service"
import { taskAuthorPerson } from "#outer/task/authority/task-control-author"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import { canonicalJson } from "@outer/utils/canonical-json"
import { CollectiveMembershipAuthority } from "#outer/collectives/collective-membership-authority"
import { spaceMemberAdmissionAuthority } from "#outer/spaces/task-space-access"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  AnsweredAsks,
  AskedFromElsewhere,
  AskHeldElsewhere,
} from "#outer/task/core/task-ask-error"
import * as Crypto from "@outer/utils/crypto"

export class RelatedTaskAdmissionError extends Data.TaggedError(
  "RelatedTaskAdmissionError",
)<{
  readonly taskId: string
  readonly message: string
  readonly disposition: "cannot_run" | "retry"
  readonly cause?: unknown
}> {}

export type RelatedTaskAdmissionInput = {
  readonly parent: TaskView
  readonly attempt: TaskAttemptRef | null
  readonly key: string
  readonly label: string
  readonly plan: AdmitSubmissionTaskPlan
  readonly numberedTitle?: Effect.Effect<string, RelatedTaskAdmissionError>
  readonly opening?: string
  readonly selection?: ExecutionSelectionTuple | undefined
  readonly wait: boolean
  readonly returnResult: boolean
}

const freshTitle = (input: RelatedTaskAdmissionInput) =>
  input.numberedTitle === undefined
    ? Effect.succeed({})
    : input.numberedTitle.pipe(Effect.map((title) => ({ title })))

function openingSubmission(
  input: RelatedTaskAdmissionInput,
): AdmitSubmissionCommand["submission"] {
  const brief = input.plan.goal.details ?? input.plan.goal.statement
  return {
    kind: "prompt",
    summary: input.plan.goal.statement,
    parts: [
      {
        kind: "text",
        text:
          input.opening === undefined ? brief : `${input.opening}\n\n${brief}`,
      },
    ],
  }
}

const comparedPlanFields = [
  "title",
  "tools",
  "executor",
  "standing",
  "external",
] as const

function keepsCommittedPlan(child: TaskView, plan: AdmitSubmissionTaskPlan) {
  return (
    canonicalJson(child.goalContent) === canonicalJson(plan.goal) &&
    comparedPlanFields.every(
      (field) =>
        plan[field] === undefined ||
        canonicalJson(child[field] ?? null) === canonicalJson(plan[field]),
    )
  )
}

function relatedChild(
  parentTaskId: string,
  receipt: TaskGraphAdmissionReceipt,
  label: string,
) {
  const child = receipt.labelMap.find((entry) => entry.label === label)
  return child === undefined
    ? Effect.fail(
        new RelatedTaskAdmissionError({
          taskId: parentTaskId,
          message: "The related Task is absent from its admission receipt.",
          disposition: "retry",
        }),
      )
    : Effect.succeed({ taskId: child.taskRef.taskId })
}

export class RelatedTaskAdmission extends Context.Service<
  RelatedTaskAdmission,
  {
    readonly admit: (input: RelatedTaskAdmissionInput) => Effect.Effect<
      {
        readonly taskId: string
      },
      RelatedTaskAdmissionError | AskHeldElsewhere
    >
    readonly beforeTransaction: (input: {
      readonly parent: TaskView
      readonly attempt: boolean
    }) => Effect.Effect<OfferedPlacesHeld>
  }
>()("@outer/distro/RelatedTaskAdmission") {}

function pinsFreshPlacement(input: {
  readonly parent: Pick<TaskView, "place">
  readonly attempt: boolean
}) {
  return input.attempt && input.parent.place === undefined
}

export class RelatedTaskAdmissionFaultProbe extends Context.Service<
  RelatedTaskAdmissionFaultProbe,
  {
    readonly beforeAdmission: (
      input: RelatedTaskAdmissionInput,
    ) => Effect.Effect<void, RelatedTaskAdmissionError>
  }
>()("@outer/distro/RelatedTaskAdmissionFaultProbe") {}

export const relatedTaskAdmissionLayer = Layer.effect(
  RelatedTaskAdmission,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const graph = yield* TaskGraphAdmissionService
    const taskTrees = yield* TaskAuthorityRepository
    const queries = yield* TaskQueryService
    const kernel = yield* TaskCommandService
    const accepts = yield* AdmitSubmissionCommandService
    const database = yield* SqliteGatewayDatabase
    const spaceRepository = yield* SpaceRepository
    const places = yield* TaskPlaceAuthority
    const collectiveMembers = yield* CollectiveMembershipAuthority
    const facts = yield* FleetFactRepository
    const computers = yield* LocalComputerIdentity

    const refuse = (taskId: string, message: string) =>
      new RelatedTaskAdmissionError({
        taskId,
        message,
        disposition: "cannot_run",
      })

    const requireCommittedPlan = (
      parentTaskId: string,
      input: RelatedTaskAdmissionInput,
      child: { readonly taskId: string },
    ) =>
      Effect.gen(function* () {
        const committed = yield* queries.getTask(child.taskId)
        if (Option.isNone(committed))
          return yield* new RelatedTaskAdmissionError({
            taskId: parentTaskId,
            message: `The related Task committed under key ${input.key} is not held on this computer.`,
            disposition: "retry",
          })
        const plan = yield* Schema.decodeUnknownEffect(
          AdmitSubmissionTaskPlanSchema,
        )(input.plan).pipe(
          Effect.mapError(() =>
            refuse(parentTaskId, `The plan under key ${input.key} is invalid.`),
          ),
        )
        if (!keepsCommittedPlan(committed.value, plan))
          return yield* refuse(
            parentTaskId,
            `Key ${input.key} already admitted a related Task with a different plan.`,
          )
        return yield* Effect.void
      })

    const freshPlacement = (input: {
      readonly related: RelatedTaskAdmissionInput
      readonly spaceId: string
      readonly author: OwnerPrincipalRef
    }) =>
      Effect.gen(function* () {
        const executor = input.related.plan.executor
        const choice = yield* places
          .pin({
            spaceId: input.spaceId,
            author: input.author,
            executor: executor?.kind === "program" ? "program" : "agent",
            isolatedOnly: programLanguageOf(executor) === "code_mode",
          })
          .pipe(
            agentWithoutPlace(
              executor?.kind === "program" ? "program" : "agent",
            ),
          )
        return taskPlacePin({
          choice,
          withoutWorkspace: programLanguageOf(executor) === "code_mode",
        })
      })

    const admitHosted = (input: RelatedTaskAdmissionInput) =>
      Effect.gen(function* () {
        const task = input.parent
        const actor = personRef(task.identity.personId)
        const binding = yield* queries.getTaskOwnerBinding(task.taskId)
        if (binding === null)
          return yield* refuse(
            task.taskId,
            "A host-raised Task requires its parent root Task's exact owner.",
          )
        const owner = binding.ownerPrincipal
        const authority: TaskAdmissionAuthority =
          owner.kind === "collective"
            ? yield* Effect.gen(function* () {
                const membership = yield* collectiveMembers.current({
                  owner,
                  actor,
                })
                return {
                  ownerPrincipal: owner,
                  actingPrincipal: actor,
                  source: "collective_authority" as const,
                  authorityRef: membership.member.membershipId,
                }
              })
            : yield* spaceMemberAdmissionAuthority({
                authority: {
                  ownerPrincipal: actor,
                  actingPrincipal: actor,
                  source: "local_auth_context",
                  authorityRef: `person:${task.identity.personId}`,
                },
                spaceId: task.spaceRef.spaceId,
              })
        const committed = yield* accepts.getCommandState({
          ownerPrincipal: owner,
          identity: task.identity,
          idempotencyKey: input.key,
        })
        const keep = (accepted: AdmitSubmissionResult) =>
          Effect.gen(function* () {
            if (accepted.rootRef.taskId !== task.rootRef.taskId)
              return yield* refuse(
                task.taskId,
                "A host-raised Task must stay in its Task's root Task.",
              )
            const askedFrom = yield* AskedFromElsewhere
            if (input.wait && askedFrom?.askingTaskId === task.taskId)
              askedFrom.waits.add(accepted.taskRef.taskId)
            else if (input.wait)
              yield* kernel.addDependencies({
                taskId: task.taskId,
                dependsOn: [{ taskId: accepted.taskRef.taskId }],
                reason: `Task ${task.taskId} waits on its ${input.label}.`,
              })
            return { taskId: accepted.taskRef.taskId }
          })
        if (Option.isSome(committed)) {
          yield* requireCommittedPlan(task.taskId, input, {
            taskId: committed.value.result.taskRef.taskId,
          })
          return yield* keep(committed.value.result)
        }
        const requestedAt = new Date(
          yield* Clock.currentTimeMillis,
        ).toISOString()
        const submission = openingSubmission(input)
        const inherited = inheritedTaskEnvironment(task.place)
        const titled = yield* freshTitle(input)
        const accepted = yield* accepts.acceptWithAuthority({
          authority,
          hostRaised: true,
          command: {
            schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
            idempotencyKey: input.key,
            identity: task.identity,
            target: { kind: "root", rootRef: task.rootRef },
            sender: { kind: "outer", reason: `task.${input.label}` },
            origin: {
              kind: "system",
              spaceId: task.identity.spaceId,
              source: `task.${input.label}`,
              occurredAt: requestedAt,
            },
            submission,
            resourceScope: { kind: "space_wide" },
            task: {
              ...input.plan,
              ...titled,
              executionSelection: {
                selection: input.selection,
                source: "default",
              },
              returnTo: input.returnResult
                ? { taskId: task.taskId, rootRef: task.rootRef }
                : undefined,
              consequenceClass:
                input.plan.consequenceClass ??
                task.consequenceClass ??
                "reversible",
              lineage: [
                {
                  relation: "parent",
                  rootRef: task.rootRef,
                  taskRef: { kind: "task", taskId: task.taskId },
                  evidenceRefs: task.initiatingEvidenceRefs,
                  createdAt: requestedAt,
                },
              ],
              ...(inherited === undefined ? {} : { place: inherited }),
            },
            originEvidence: {
              kind: "fact",
              source: { kind: "system", label: `Task ${input.label}` },
              summary: input.plan.goal.statement,
              visibility: "task",
            },
            requestedAt,
          },
        })
        return yield* keep(accepted)
      })

    const askElsewhereOr = <E>(input: RelatedTaskAdmissionInput, cause: E) =>
      Effect.gen(function* () {
        const task = input.parent
        const rootSeat = yield* taskSeatRoute({
          taskId: task.rootRef.taskId,
          spaceId: task.spaceRef.spaceId,
        }).pipe(
          Effect.provideService(FleetFactRepository, facts),
          Effect.provideService(LocalComputerIdentity, computers),
          Effect.option,
        )
        if (Option.isNone(rootSeat) || rootSeat.value.kind !== "remote")
          return yield* Effect.fail(cause)
        const title =
          input.numberedTitle === undefined
            ? undefined
            : yield* input.numberedTitle
        const asked = yield* graph
          .askedOnItsBehalf({
            parent: task,
            trees: [],
            actorAttemptId:
              input.attempt?.execution.attemptRef.attemptId ?? null,
          })
          .pipe(Effect.orElseSucceed(() => ({ anchorTurnId: undefined })))
        return yield* new AskHeldElsewhere({
          rootId: task.rootRef.taskId,
          spaceId: task.spaceRef.spaceId,
          person: personRef(task.identity.personId),
          askingTaskId: task.taskId,
          attemptId: input.attempt?.execution.attemptRef.attemptId ?? null,
          anchorTurnId: asked.anchorTurnId,
          message: `The computer that holds this Task's tree has to admit its ${input.label}.`,
          ask: {
            kind: "related",
            key: input.key,
            label: input.label,
            plan: input.plan,
            opening: input.opening,
            selection: input.selection,
            title,
            wait: input.wait,
            returnResult: input.returnResult,
          },
        })
      })

    const beforeTransaction: RelatedTaskAdmission["Service"]["beforeTransaction"] =
      (input) =>
        pinsFreshPlacement(input)
          ? gatherOfferedPlaces(places.declarations).pipe(
              Effect.map(withOfferedPlaces),
            )
          : Effect.succeed(nothingGathered)

    return RelatedTaskAdmission.of({
      beforeTransaction,
      admit: (input) =>
        Effect.gen(function* () {
          const answered = (yield* AnsweredAsks).get(input.key)
          const answeredChild = answered?.created.find(
            (created) => created.label === input.label,
          )
          if (answeredChild !== undefined)
            return { taskId: answeredChild.taskId }
          const fault = yield* Effect.serviceOption(
            RelatedTaskAdmissionFaultProbe,
          )
          if (Option.isSome(fault)) yield* fault.value.beforeAdmission(input)
          const task = input.parent
          const root = yield* taskTrees.getRoot(task.rootRef.taskId)
          if (Option.isNone(root))
            return yield* new RelatedTaskAdmissionError({
              taskId: task.taskId,
              message:
                "The parent Task's root Task is not held on this computer.",
              disposition: "retry",
            })
          if (input.attempt === null) return yield* admitHosted(input)
          const attempt = input.attempt
          const current = yield* queries.getTask(task.taskId)
          const committed = Option.isNone(current)
            ? Option.none()
            : yield* graph.admittedReceipt({
                parent: current.value,
                proposalId: input.key,
              })
          if (Option.isSome(committed)) {
            const child = yield* relatedChild(
              task.taskId,
              committed.value,
              input.label,
            )
            yield* requireCommittedPlan(task.taskId, input, child)
            return child
          }
          const originEvidenceRef = task.initiatingEvidenceRefs[0]
          if (originEvidenceRef === undefined)
            return yield* refuse(
              task.taskId,
              "A related Task requires admitted Evidence from its parent.",
            )
          const proposed: Types.Mutable<TaskCreateNodeEncoded> = {
            key: input.label,
            goal: input.plan.goal,
          }
          if (input.selection !== undefined)
            proposed.executionSelection = input.selection
          if (!input.wait) proposed.parentWaits = false
          const proposal = decodeTaskGraphProposal({
            proposalId: input.key,
            rootId: root.value.rootId,
            expectedPriorHeadRevisionId: root.value.graphHeadRevisionId,
            rootGoalRef: root.value.goalHead,
            parentTaskId: task.taskId,
            originEvidenceRef,
            trees: [proposed],
          })
          const proposedAt = new Date(
            yield* Clock.currentTimeMillis,
          ).toISOString()
          const author =
            task.place === undefined
              ? Option.getOrUndefined(
                  yield* taskAuthorPerson(task).pipe(
                    Effect.provideService(SqliteGatewayDatabase, database),
                  ),
                )
              : undefined
          const placement =
            author === undefined
              ? undefined
              : yield* freshPlacement({
                  related: input,
                  spaceId: task.spaceRef.spaceId,
                  author,
                })
          const titled = yield* freshTitle(input)
          const receipt = yield* graph
            .admit({
              proposal,
              actorAttemptId: attempt.execution.attemptRef.attemptId,
              proposedAt,
              materializationOverrides: {
                [input.label]: {
                  returnResult: input.returnResult,
                  ...(input.opening === undefined
                    ? {}
                    : { submission: openingSubmission(input) }),
                  task: {
                    ...input.plan,
                    ...titled,
                    returnTo: input.returnResult
                      ? { taskId: task.taskId, rootRef: task.rootRef }
                      : undefined,
                    ...(placement === undefined ? {} : { place: placement }),
                    consequenceClass:
                      input.plan.consequenceClass ??
                      task.consequenceClass ??
                      "reversible",
                    lineage: [
                      {
                        relation: "parent",
                        rootRef: task.rootRef,
                        taskRef: { kind: "task", taskId: task.taskId },
                        evidenceRefs: [originEvidenceRef],
                        createdAt: proposedAt,
                      },
                    ],
                  },
                },
              },
            })
            .pipe(
              Effect.catchTags({
                TaskGraphAdmissionRefused: (cause) =>
                  Effect.fail(
                    new RelatedTaskAdmissionError({
                      taskId: task.taskId,
                      message: cause.message,
                      cause,
                      disposition:
                        cause.refusal.kind === "stale_task_head"
                          ? "retry"
                          : "cannot_run",
                    }),
                  ),
              }),
            )
          return yield* relatedChild(task.taskId, receipt, input.label)
        }).pipe(
          Effect.tap((child) => kernel.releaseWithin([child.taskId])),
          (admission) =>
            beforeTransaction({
              parent: input.parent,
              attempt: input.attempt !== null,
            }).pipe(
              Effect.flatMap((held) =>
                kernel.withTaskTransactions(
                  [input.parent.taskId],
                  held(admission),
                ),
              ),
            ),
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.provideService(SqliteGatewayDatabase, database),
          Effect.provideService(SpaceRepository, spaceRepository),
          Effect.catch((cause) => askElsewhereOr(input, cause)),
          Effect.mapError((cause) =>
            cause instanceof RelatedTaskAdmissionError ||
            cause instanceof AskHeldElsewhere
              ? cause
              : new RelatedTaskAdmissionError({
                  taskId: input.parent.taskId,
                  message: "The related Task could not be admitted.",
                  disposition: "retry",
                  cause,
                }),
          ),
          Effect.retry({
            times: 2,
            while: (error) =>
              error instanceof RelatedTaskAdmissionError &&
              error.disposition === "retry",
          }),
        ),
    })
  }),
)
