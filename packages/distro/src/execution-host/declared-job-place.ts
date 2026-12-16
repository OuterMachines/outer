import type { personRef } from "@outer/gate/contracts/context-identity"
import type { DeclaredJobRequest } from "@outer/gate/contracts/space-resources"
import { Effect } from "effect"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { fileFailure } from "#outer/folders/job-file-identity"

const isolated = () =>
  jobFailure(
    "denied",
    "The job requires a currently authorized isolated Place on this computer.",
  )

export function checkedWorker(
  actor: ReturnType<typeof personRef>,
  spaceId: string,
  executor: DeclaredJobRequest["executor"],
) {
  return Effect.gen(function* () {
    const authority = yield* TaskPlaceAuthority
    const here = yield* authority.localComputerId
    if (executor.computerId !== here) return yield* Effect.fail(isolated())
    const choice = {
      placeId: executor.placeId,
      source: "chosen",
      host: { computerId: here },
    } as const
    const checked = yield* authority.check({
      spaceId,
      author: actor,
      choice,
      isolatedOnly: true,
      needs: ["commands"],
    })
    if (
      checked.refusal ||
      checked.waitsForSetup ||
      checked.attachment?.computer.computerId !== here ||
      checked.declaration?.host.computerId !== here ||
      checked.declaration.placeId !== executor.placeId ||
      checked.declaration.confinement === "unconfined" ||
      !checked.declaration.available
    )
      return yield* Effect.fail(isolated())
    return {
      placement: { spaceId, place: choice, packet: false, checkPlace: true },
      vmSize: checked.attachment.vmSize ?? null,
      checked,
    } as const
  }).pipe(Effect.mapError(fileFailure))
}
