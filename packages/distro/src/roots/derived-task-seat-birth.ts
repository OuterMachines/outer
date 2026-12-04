import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type { TaskEvidenceRef, TaskRecord } from "@outer/gate/contracts/task"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect, Option } from "effect"
import { CollectiveTaskProvisionService } from "#outer/collectives/collective-task-provision"
import { sha256Hex } from "#outer/crypto/hash"
import { TaskSeatBirthAuthority } from "#outer/fleet/task-seat-birth-authority"
import { ContextTaskProvisionService } from "#outer/roots/context-task-provision"
import {
  makeCollectiveTaskSeatBirthAdmission,
  makeContextLawTaskSeatBirthAdmission,
} from "#outer/roots/task-seat-birth-admission"

export class DerivedTaskSeatBirthError extends Data.TaggedError(
  "DerivedTaskSeatBirthError",
)<{ readonly message: string; readonly cause?: unknown }> {}

const refused = (message: string) => (cause: { readonly message: string }) =>
  new DerivedTaskSeatBirthError({
    message: `${message} ${cause.message}`,
    cause,
  })

export function birthDerivedTaskSeat(input: {
  readonly parent: TaskRecord
  readonly taskId: string
  readonly owner: OwnerPrincipalRef
  readonly actor: ContextIdentityRef
  readonly evidenceRefs: ReadonlyArray<TaskEvidenceRef>
  readonly admittedAt: string
}) {
  return Effect.gen(function* () {
    const seats = yield* TaskSeatBirthAuthority
    const admissionFingerprint = `sha256:${yield* sha256Hex([
      canonicalJson({
        derivedFrom: input.parent.taskId,
        taskId: input.taskId,
        admittedAt: input.admittedAt,
      }),
    ])}`
    const consequenceClass =
      input.parent.admissionDisposition?.consequenceClass ??
      input.parent.consequenceClass
    if (
      consequenceClass !== "reversible" &&
      consequenceClass !== "consequential" &&
      consequenceClass !== "irreversible"
    )
      return yield* Effect.fail(
        new DerivedTaskSeatBirthError({
          message:
            "A derived Task inherits an effectful consequence class from the Task it derives from.",
        }),
      )
    const taskIdentity = input.parent.identity
    const owner = input.owner
    const admission =
      owner.kind === "collective"
        ? yield* Effect.gen(function* () {
            const provisions = yield* Effect.serviceOption(
              CollectiveTaskProvisionService,
            )
            if (Option.isNone(provisions))
              return yield* Effect.fail(
                new DerivedTaskSeatBirthError({
                  message:
                    "A collective's derived Task needs the collective's Task provision.",
                }),
              )
            const witness = yield* provisions.value
              .issue({
                owner,
                actor: input.actor,
                taskId: input.taskId,
                admissionFingerprint,
                consequenceClass,
              })
              .pipe(
                Effect.mapError(
                  refused("The collective refused the derived Task."),
                ),
              )
            return yield* makeCollectiveTaskSeatBirthAdmission({
              taskIdentity,
              witness,
              acceptedAt: input.admittedAt,
            })
          })
        : yield* Effect.gen(function* () {
            const provisions = yield* Effect.serviceOption(
              ContextTaskProvisionService,
            )
            if (Option.isNone(provisions))
              return yield* Effect.fail(
                new DerivedTaskSeatBirthError({
                  message:
                    "A person's derived Task needs the owner-law Task provision.",
                }),
              )
            const witness = yield* provisions.value
              .issue({
                owner,
                actor: input.actor,
                taskId: input.taskId,
                admissionFingerprint,
                consequenceClass,
              })
              .pipe(
                Effect.mapError(
                  refused("The owner law refused the derived Task."),
                ),
              )
            return yield* makeContextLawTaskSeatBirthAdmission({
              taskIdentity,
              witness,
              acceptedAt: input.admittedAt,
            })
          })
    yield* seats
      .birth(admission)
      .pipe(Effect.mapError(refused("The derived Task's seat was refused.")))
    return yield* Effect.void
  })
}
