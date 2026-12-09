import { Cause, Effect, Option, PubSub, Queue } from "effect"
import { and, eq } from "drizzle-orm"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { personRef } from "@outer/gate/contracts/context-identity"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import { TASK_VERB_COMMAND_SCHEMA_VERSION } from "@outer/gate/contracts/task-commands"
import { outerSpaceFolders } from "#outer/database/space-folder-schema"
import { taskSeatRoute } from "#outer/journal/person-command"
import { LeadConnections } from "#outer/lead/lead-connections"
import { relayTaskCommand } from "#outer/roots/task-command-relay"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { declaredRootOf } from "#outer/spaces/declared-root"
import {
  type DeclaredRootEndForHolder,
  SpaceConverge,
} from "#outer/spaces/space-converge-service"
import { readSpaceIdentity } from "#outer/spaces/space-identity"

const declaredRootEndId = (end: DeclaredRootEndForHolder) =>
  `declared-root-ended:${end.taskId}:${end.rulesVersionId}`

const sendEnd = (end: DeclaredRootEndForHolder) =>
  Effect.gen(function* () {
    const root = yield* declaredRootOf(end.taskId)
    if (Option.isNone(root) || root.value.settlement !== null) return false
    const route = yield* taskSeatRoute({
      taskId: end.taskId,
      spaceId: end.spaceId,
    })
    if (route.kind === "local") return false
    const relayed = yield* relayTaskCommand({
      person: personRef(end.personId),
      rootId: end.taskId,
      taskId: end.taskId,
      spaceId: end.spaceId,
      sentBy: "runtime",
      command: {
        schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
        commandId: declaredRootEndId(end),
        taskId: end.taskId,
        kind: "task.cancel",
        reason: "The Space no longer declares this root.",
        endsDeclaredRoot: {
          rulesVersionId: end.rulesVersionId,
          rulesRevision: end.rulesRevision,
        },
      },
      holderComputerId: route.computer.computerId,
    })
    yield* Effect.logInfo(
      "This computer sent the end of a declared root the Space no longer declares to the computer that holds it.",
      {
        code: "declared_root_end_sent",
        taskId: end.taskId,
        spaceId: end.spaceId,
        holder: route.computer.computerId,
        decided: relayed.kind === "decided",
      },
    )
    return true
  })

const heldSpacesOf = (owner: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const folders = yield* database.db
      .select({ spaceId: outerSpaceFolders.spaceId })
      .from(outerSpaceFolders)
      .where(
        and(
          eq(outerSpaceFolders.role, "space_folder"),
          eq(outerSpaceFolders.status, "active"),
        ),
      )
      .all()
    const held = new Set<string>()
    for (const { spaceId } of folders) {
      const space = yield* readSpaceIdentity(database, spaceId)
      if (
        space !== undefined &&
        leadOwnerId(spaceOwnerPrincipalOf(space)) === owner
      )
        held.add(spaceId)
    }
    return held
  })

export const startDeclaredRootUpkeep = Effect.gen(function* () {
  const converge = yield* SpaceConverge
  const connections = yield* LeadConnections
  const levelled = yield* connections.levelled
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof sendEnd>>
    | Effect.Services<ReturnType<typeof heldSpacesOf>>
  >()
  const sent = new Set<string>()
  yield* Queue.take(converge.endsForHolders).pipe(
    Effect.flatMap((end) =>
      sent.has(declaredRootEndId(end))
        ? Effect.void
        : sendEnd(end).pipe(
            Effect.tap((addressed) =>
              Effect.sync(() => {
                if (addressed) sent.add(declaredRootEndId(end))
              }),
            ),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.failCause(cause)
                : Effect.logWarning(
                    "The end of a declared root the Space no longer declares was not sent to the computer that holds it; that computer ends it when it converges the Space.",
                    {
                      taskId: end.taskId,
                      spaceId: end.spaceId,
                      cause: Cause.pretty(cause),
                    },
                  ),
            ),
          ),
    ),
    Effect.provideContext(context),
    Effect.forever,
    Effect.forkScoped,
  )
  yield* PubSub.take(levelled).pipe(
    Effect.flatMap((owner) =>
      heldSpacesOf(owner).pipe(
        Effect.flatMap((held) =>
          held.size === 0 ? Effect.succeed(0) : converge.convergeHeld(held),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "The Spaces held here did not converge once this computer was level with its lead; the next change converges them.",
                { owner, cause: Cause.pretty(cause) },
              ),
        ),
      ),
    ),
    Effect.provideContext(context),
    Effect.forever,
    Effect.forkScoped,
  )
})
