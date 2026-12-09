import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Context, Data, Effect, Layer } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { spaceStanding } from "#outer/spaces/space-standing"

export class AttemptProvisionRefused extends Data.TaggedError(
  "AttemptProvisionRefused",
)<{
  readonly code: "space_refused" | "unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

export type ProvisionUsePurpose =
  | "dispatch"
  | "read"
  | "effect"
  | "lease"
  | "settlement"
  | "publication"

export type AttemptProvisionUse = {
  readonly taskId: string
  readonly purpose: ProvisionUsePurpose
  readonly evaluatedAt: string
}

export type AttemptProvisionAuthorityApi = {
  readonly authorizeUse: (
    input: AttemptProvisionUse,
  ) => Effect.Effect<void, AttemptProvisionRefused>
}

export class AttemptProvisionAuthority extends Context.Service<
  AttemptProvisionAuthority,
  AttemptProvisionAuthorityApi
>()("@outer/distro/AttemptProvisionAuthority") {}

function refused(message: string) {
  return new AttemptProvisionRefused({ code: "space_refused", message })
}

function unavailable(message: string) {
  return (cause: unknown) =>
    cause instanceof AttemptProvisionRefused
      ? cause
      : new AttemptProvisionRefused({ code: "unavailable", message, cause })
}

type ProvisionStanding = {
  readonly spaceId: string
  readonly admitted: boolean
}

type HeldProvisionStandingMap = Map<
  string,
  Effect.Effect<ProvisionStanding, unknown>
>

export const HeldProvisionStandings =
  Context.Reference<HeldProvisionStandingMap | null>(
    "@outer/distro/HeldProvisionStandings",
    { defaultValue: () => null },
  )

export const attemptProvisionAuthorityLayer = Layer.effect(
  AttemptProvisionAuthority,
  Effect.gen(function* () {
    const repository = yield* SpaceRepository
    const database = yield* SqliteGatewayDatabase

    const authorStanding = (taskId: string, spaceId: string) =>
      Effect.gen(function* () {
        const author = yield* database.db
          .select({ contextIdentityId: taskRows.personId })
          .from(taskRows)
          .where(eq(taskRows.taskId, taskId))
          .get()
        if (author === undefined) return null
        return yield* spaceStanding(database, {
          spaceId,
          contextIdentityId: author.contextIdentityId,
        })
      })

    const standingOf = (taskId: string) =>
      Effect.gen(function* () {
        const { spaceId } = yield* repository.loadTaskSpace(taskId)
        const law = yield* repository.loadTaskLaw({ taskId, spaceId })
        const standing: ProvisionStanding = {
          spaceId,
          admitted:
            !law.membershipRequired ||
            (yield* authorStanding(taskId, spaceId)) !== null,
        }
        return standing
      })

    const heldStandingOf = (taskId: string) =>
      Effect.gen(function* () {
        const held = yield* HeldProvisionStandings
        if (held === null) return yield* standingOf(taskId)
        const known = held.get(taskId)
        if (known !== undefined) return yield* known
        const once: Effect.Effect<ProvisionStanding, unknown> =
          yield* Effect.cached(standingOf(taskId))
        held.set(taskId, once)
        return yield* once
      })

    return AttemptProvisionAuthority.of({
      authorizeUse: (input) =>
        Effect.gen(function* () {
          if (!Number.isFinite(Date.parse(input.evaluatedAt)))
            return yield* Effect.fail(
              refused(
                `Provision use for ${input.purpose} requires a valid evaluation instant.`,
              ),
            )
          const standing = yield* heldStandingOf(input.taskId)
          if (!standing.admitted)
            return yield* Effect.fail(
              refused(
                `Task ${input.taskId} in Space ${standing.spaceId} requires its author to be the Space's owner, a member of its owning collective, or an active member for ${input.purpose}.`,
              ),
            )
          return yield* Effect.void
        }).pipe(
          Effect.mapError(
            unavailable(
              `The law and author standing of Task ${input.taskId} could not be read for ${input.purpose}.`,
            ),
          ),
        ),
    })
  }),
)
