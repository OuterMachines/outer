import { personRef } from "@outer/gate/contracts/context-identity"
import type { GatewayCommandDefinition } from "@outer/gate"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Data, Effect, Option } from "effect"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { spaceStanding } from "#outer/spaces/space-standing"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import {
  requireMainSpaceSlug,
  standingSpaceIdOf,
} from "#outer/spaces/designations"

export class CommandSpaceRefused extends Data.TaggedError(
  "CommandSpaceRefused",
)<{
  readonly message: string
}> {}

type CommandSpace = {
  readonly spaceSlug: string
  readonly spaceId: string | null
  readonly own: boolean
}

export function resolveCommandSpace(input: {
  readonly personId: string
  readonly requestedThread: TaskSnapshot | null
  readonly spaceId?: string | undefined
  readonly spaceSlug?: string | undefined
}) {
  return Effect.gen(function* () {
    const named = input.spaceSlug?.trim() || undefined
    const threadSpaceId =
      input.requestedThread === null
        ? undefined
        : (yield* (yield* SpaceRepository).loadRootSpace(
            input.requestedThread.root.rootId,
          )).spaceId
    if (
      input.spaceId !== undefined &&
      threadSpaceId !== undefined &&
      input.spaceId !== threadSpaceId
    )
      return yield* new CommandSpaceRefused({
        message: `Command root Task/thread ${input.requestedThread?.root.rootId} does not belong to Space ${input.spaceId}.`,
      })
    const requestedSpaceId = input.spaceId ?? threadSpaceId
    if (requestedSpaceId !== undefined)
      return yield* commandSpaceById({
        personId: input.personId,
        spaceId: requestedSpaceId,
        named,
      })
    const spaceSlug =
      named ??
      (yield* requireMainSpaceSlug(input.personId).pipe(
        Effect.catchTag("SpaceDesignationRefused", (refusal) =>
          Effect.fail(
            new CommandSpaceRefused({
              message: `${refusal.code}: ${refusal.message}`,
            }),
          ),
        ),
      ))
    const addressed = yield* standingSpaceIdOf(input.personId, spaceSlug)
    if (Option.isNone(addressed))
      return { spaceSlug, spaceId: null, own: true } satisfies CommandSpace
    return yield* commandSpaceById({
      personId: input.personId,
      spaceId: addressed.value,
      named: undefined,
    })
  })
}

function commandSpaceById(input: {
  readonly personId: string
  readonly spaceId: string
  readonly named: string | undefined
}) {
  return Effect.gen(function* () {
    const { spaceId, named } = input
    const viewer = personRef(input.personId)
    const database = yield* SqliteGatewayDatabase
    const row = yield* database.db
      .select({
        slug: outerUserSpaces.slug,
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
    if (row === undefined)
      return yield* new CommandSpaceRefused({
        message: `Space ${spaceId} is not held on this computer.`,
      })
    if (named !== undefined && named !== row.slug)
      return yield* new CommandSpaceRefused({
        message: `Space ${spaceId} is named ${row.slug}, not ${named}.`,
      })
    const own =
      row.ownerKind === "context_identity" &&
      row.ownerId === viewer.contextIdentityId
    if (
      !own &&
      (yield* spaceStanding(database, {
        spaceId,
        contextIdentityId: viewer.contextIdentityId,
      })) === null
    )
      return yield* new CommandSpaceRefused({
        message: `You do not stand in Space ${row.slug}, so its commands are not yours to run.`,
      })
    return { spaceSlug: row.slug, spaceId, own } satisfies CommandSpace
  })
}

export function commandActsBySpaceId(command: GatewayCommandDefinition) {
  return command.action.type === "task.inspect"
}

export function threadHasConversationHistory(input: {
  readonly rootId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const conversations = yield* ConversationReader
    const place = yield* conversations.placeOfRoot(input.rootId)
    return yield* conversations.hasConversation({
      place,
      reader: { kind: "person", personId: input.personId },
    })
  })
}
