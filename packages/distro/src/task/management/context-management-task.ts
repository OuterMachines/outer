import { ADMIT_SUBMISSION_SCHEMA_VERSION } from "@outer/gate/contracts/admit-submission"
import type { SpaceOperationContext } from "@outer/gate/contracts/spaces"
import { Data, Effect, Context as EffectContext, Layer, Option } from "effect"
import { AdmitSubmissionCommandService } from "#outer/roots/admit-submission-command"
import { TaskCommandService } from "#outer/task/commands/service"
import { TaskStructuralQueryService } from "#outer/task/queries/service"
import * as Crypto from "@outer/utils/crypto"

export class ContextManagementTaskError extends Data.TaggedError(
  "ContextManagementTaskError",
)<{
  readonly operation: string
  readonly message: string
  readonly cause?: unknown
}> {}

type ContextManagementTaskInput = {
  readonly context: SpaceOperationContext
  readonly spaceId: string
  readonly idempotencyKey: string
  readonly summary: string
  readonly requestedAt: string
  readonly actionBinding?: {
    readonly action: string
    readonly commandDigest: string
    readonly actorContextIdentityId: string
  }
  readonly presentation: {
    readonly kind:
      | "space_instruction_management"
      | "context_authority_management"
    readonly title: string
    readonly label: string
    readonly authorityPrefix: string
    readonly completedReason: string
  }
}

type ContextManagementTaskServiceApi = {
  readonly run: <A, E, R>(
    input: ContextManagementTaskInput,
    operation: (taskId: string) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ContextManagementTaskError, R>
}

export class ContextManagementTaskService extends EffectContext.Service<
  ContextManagementTaskService,
  ContextManagementTaskServiceApi
>()("@outer/distro/ContextManagementTaskService") {}

function managementError(operation: string, message: string, cause: unknown) {
  return new ContextManagementTaskError({
    operation,
    message,
    cause,
  })
}

export const contextManagementTaskServiceLayer = Layer.effect(
  ContextManagementTaskService,
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const admission = yield* AdmitSubmissionCommandService
    const commands = yield* TaskCommandService
    const taskQueries = yield* TaskStructuralQueryService

    const run: ContextManagementTaskServiceApi["run"] = (input, operation) =>
      Effect.gen(function* () {
        const authorityRef = `${input.presentation.authorityPrefix}:${input.context.actingPrincipal.kind}:${input.context.actingPrincipal.contextIdentityId}:${input.spaceId}`
        const command = {
          schemaVersion: ADMIT_SUBMISSION_SCHEMA_VERSION,
          idempotencyKey: input.idempotencyKey,
          identity: {
            personId: input.context.actingPrincipal.contextIdentityId,
            spaceId: input.spaceId,
          },
          target: {
            kind: "create_task" as const,
            title: input.presentation.title,
            metadata: {
              kind: input.presentation.kind,
              spaceId: input.spaceId,
              ...(input.actionBinding
                ? { actionBinding: input.actionBinding }
                : {}),
            },
          },
          sender: {
            kind: "person" as const,
            personId: input.context.actingPrincipal.contextIdentityId,
          },
          origin: {
            kind: "user" as const,
            personId: input.context.actingPrincipal.contextIdentityId,
            spaceId: input.spaceId,
            source: input.presentation.kind,
            occurredAt: input.requestedAt,
          },
          submission: {
            kind: "command" as const,
            summary: input.summary,
            parts: [
              {
                kind: input.presentation.kind,
                text: input.summary,
                metadata: { spaceId: input.spaceId },
              },
            ],
          },
          task: {
            goal: {
              statement: input.summary,
              details: null,
            },
            consequenceClass: "consequential" as const,
            metadata: {
              kind: input.presentation.kind,
              spaceId: input.spaceId,
            },
          },
          originEvidence: {
            kind: "fact" as const,
            source: {
              kind: "user" as const,
              label: input.presentation.label,
            },
            summary: `Accepted ${input.presentation.label}.`,
            visibility: "task" as const,
            metadata: {
              kind: input.presentation.kind,
              spaceId: input.spaceId,
            },
          },
          requestedAt: input.requestedAt,
          metadata: {
            kind: input.presentation.kind,
            spaceId: input.spaceId,
            ...(input.actionBinding
              ? { actionBinding: input.actionBinding }
              : {}),
          },
        }
        const authority = {
          ownerPrincipal: input.context.actingPrincipal,
          actingPrincipal: input.context.actingPrincipal,
          source: "local_auth_context" as const,
          authorityRef,
        }
        const prepareAdmission =
          admission.prepareReentrantAdmissionWithAuthority
        const acceptPrepared = admission.acceptPreparedWithAuthority
        if (!prepareAdmission || !acceptPrepared) {
          return yield* Effect.fail(
            managementError(
              "prepare_admission",
              "Context management requires the owner-prepared reentrant root Task/Task identity boundary.",
              {
                prepareAdmission: !!prepareAdmission,
                acceptPrepared: !!acceptPrepared,
              },
            ),
          )
        }
        const prepared = yield* prepareAdmission({ command, authority }).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError((cause) =>
            managementError(
              "prepare_admission",
              "The Context management Task identity could not be prepared.",
              cause,
            ),
          ),
        )

        return yield* commands.withTaskTransaction(
          prepared.taskId,
          Effect.gen(function* () {
            const admissionResult = yield* acceptPrepared({
              command,
              authority,
              prepared,
            }).pipe(
              Effect.provideService(Crypto.Crypto, crypto),
              Effect.mapError((cause) =>
                managementError(
                  "admit",
                  "The Context management Task could not be admitted from its prepared identity.",
                  cause,
                ),
              ),
            )
            if (admissionResult.taskRef.taskId !== prepared.taskId) {
              return yield* Effect.fail(
                managementError(
                  "admit",
                  "The admitted Space instruction management Task substituted its prepared identity.",
                  { prepared, admissionResult },
                ),
              )
            }

            const result = yield* operation(prepared.taskId)
            const maybeTask = yield* taskQueries
              .getTask(prepared.taskId)
              .pipe(
                Effect.mapError((cause) =>
                  managementError(
                    "read",
                    "The admitted Space instruction management Task could not be read.",
                    cause,
                  ),
                ),
              )
            if (Option.isNone(maybeTask)) {
              return yield* Effect.fail(
                managementError(
                  "read",
                  "The admitted Space instruction management Task is absent.",
                  admissionResult.taskRef,
                ),
              )
            }
            if (
              maybeTask.value.settlement?.terminalOutcome?.kind === "succeeded"
            )
              return result

            yield* commands
              .settleTask({
                taskId: prepared.taskId,
                outcome: "succeeded",
                summary: input.presentation.completedReason,
                evidenceRefs: [],
              })
              .pipe(
                Effect.mapError((cause) =>
                  managementError(
                    "complete_task",
                    "The Context management Task could not be completed.",
                    cause,
                  ),
                ),
              )
            return result
          }),
        )
      })

    return ContextManagementTaskService.of({ run })
  }),
)
