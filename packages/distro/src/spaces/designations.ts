import { personRef } from "@outer/gate/contracts/context-identity"
import {
  decodePersonalRootRef,
  decodeSpaceMountRef,
  decodeSpaceRef,
  type SpaceBotLook,
  type SpaceDesignation,
  type SpaceDesignationRefusalCode,
  type SpaceDesignations,
} from "@outer/gate/contracts/space-refs"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  ACCOUNT_SPACE_SLUG,
  accountSpaceIdOf,
  isAccountSpace,
} from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, or } from "drizzle-orm"
import { Clock, Data, Effect, Option } from "effect"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { dispatchOutbox } from "#outer/journal/command-outbox"
import { SPACE_TREE_JOINS_COMMAND } from "#outer/spaces/space-mount-stream"
import { announceFleetChange } from "#outer/fleet/fleet-changes"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { personMainMount } from "#outer/spaces/main-mount"
import { PersonalRootService } from "#outer/spaces/personal-root-service"
import {
  SpaceMountRepository,
  type SpaceMountRecord,
  SpaceMountRepositoryError,
} from "#outer/spaces/space-mount-repository"
import { spaceStanding, standsInSpace } from "#outer/spaces/space-standing"

export class SpaceDesignationRefused extends Data.TaggedError(
  "SpaceDesignationRefused",
)<{
  readonly code: SpaceDesignationRefusalCode
  readonly message: string
  readonly cause?: unknown
}> {}

const refuse = (code: SpaceDesignationRefusalCode, message: string) =>
  Effect.fail(new SpaceDesignationRefused({ code, message }))

const mainDoesNotMove = () =>
  refuse(
    "main_does_not_move",
    "Main is already designated, and Main does not move.",
  )

const setupNotFinished = () =>
  refuse(
    "setup_not_finished",
    "Setup is not finished: onboarding has not designated Main yet.",
  )

function heldSpaces(spaceIds: ReadonlyArray<string>) {
  return Effect.gen(function* () {
    if (spaceIds.length === 0) return new Map<string, HeldSpace>()
    const { db } = yield* SqliteGatewayDatabase
    const rows = yield* db
      .select({
        id: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        displayName: outerUserSpaces.displayName,
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(inArray(outerUserSpaces.id, [...spaceIds]))
      .all()
    return new Map(rows.map((row) => [row.id, row] as const))
  })
}

type HeldSpace = {
  readonly id: string
  readonly slug: string
  readonly displayName: string
  readonly ownerKind: string
  readonly ownerId: string
}

function spaceBySlug(person: ContextIdentityRef, spaceSlug: string) {
  return Effect.gen(function* () {
    const named = yield* standingSpaceIdOf(person.contextIdentityId, spaceSlug)
    const space = Option.isSome(named)
      ? (yield* heldSpaces([named.value])).get(named.value)
      : undefined
    if (space === undefined)
      return yield* refuse(
        "not_found",
        `The person has no Space ${spaceSlug} here.`,
      )
    if (isAccountSpace(space))
      return yield* refuse(
        "account_space",
        "The account Space is never a bot and is never mounted.",
      )
    return space
  })
}

function treeOf(person: ContextIdentityRef) {
  return Effect.flatMap(SpaceMountRepository, (mounts) =>
    mounts.listViewerMountStructure(person),
  )
}

function rootOf(tree: ReadonlyArray<SpaceMountRecord>) {
  return tree.find((record) => record.mount.parentMountRef === null)
}

function lookOf(record: SpaceMountRecord, space: HeldSpace | undefined) {
  return (
    record.presentation.bot ?? {
      agentName: space?.displayName ?? record.mount.spaceRef.spaceId,
      avatar: null,
      color: null,
    }
  )
}

export function spaceDesignations(personId: string) {
  return Effect.gen(function* () {
    const person = personRef(personId)
    const tree = yield* treeOf(person)
    const root = rootOf(tree)
    const spaces = yield* heldSpaces(
      tree.map((record) => record.mount.spaceRef.spaceId),
    )
    const spaceOfMount = new Map(
      tree.map(
        (record) =>
          [
            record.mount.mountRef.mountId,
            record.mount.spaceRef.spaceId,
          ] as const,
      ),
    )
    const bots = tree.flatMap((record): ReadonlyArray<SpaceDesignation> => {
      const main = record === root
      if (!main && record.presentation.bot === undefined) return []
      const space = spaces.get(record.mount.spaceRef.spaceId)
      if (space === undefined) return []
      return [
        {
          spaceId: space.id,
          spaceSlug: space.slug,
          main,
          look: lookOf(record, space),
          parentSpaceId:
            record.mount.parentMountRef === null
              ? null
              : (spaceOfMount.get(record.mount.parentMountRef.mountId) ?? null),
        },
      ]
    })
    return {
      setupFinished: root !== undefined,
      bots: [...bots].sort((left, right) =>
        left.main === right.main
          ? left.spaceSlug < right.spaceSlug
            ? -1
            : left.spaceSlug > right.spaceSlug
              ? 1
              : 0
          : left.main
            ? -1
            : 1,
      ),
    } satisfies SpaceDesignations
  })
}

type HeldSpaceRow = {
  readonly id: string
  readonly slug: string
  readonly ownerKind: string
  readonly ownerId: string
}

const sharedByAnotherPerson =
  (person: ContextIdentityRef) => (row: HeldSpaceRow) =>
    row.ownerKind === "context_identity" &&
    row.ownerId !== person.contextIdentityId

function mountEveryHeldSpaceUnderMain(
  person: ContextIdentityRef,
  include: (row: HeldSpaceRow) => boolean = () => true,
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const mounts = yield* SpaceMountRepository
    const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const rows = yield* database.db
      .select({
        id: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .all()
    for (const row of rows) {
      if (isAccountSpace(row)) continue
      if (!include(row)) continue
      const standing = yield* spaceStanding(database, {
        spaceId: row.id,
        contextIdentityId: person.contextIdentityId,
      })
      if (standing === null) continue
      yield* mounts.mountUnderMain({
        viewer: person,
        spaceId: row.id,
        createdAt,
        unlessUnmounted: true,
      })
    }
  })
}

export function deliverSpaceTreeJoins() {
  return dispatchOutbox({
    kind: SPACE_TREE_JOINS_COMMAND,
    deliver: (command) =>
      Effect.gen(function* () {
        const { db } = yield* SqliteGatewayDatabase
        const account = yield* db
          .select({ id: outerLocalAuthContextBindings.contextIdentityId })
          .from(outerLocalAuthContextBindings)
          .where(
            and(
              eq(
                outerLocalAuthContextBindings.contextIdentityId,
                command.target,
              ),
              eq(outerLocalAuthContextBindings.status, "active"),
            ),
          )
          .get()
        if (account === undefined) return "placed" as const
        if (yield* mainNotHeldHere(command.target))
          return "waits_for_main" as const
        const person = personRef(command.target)
        yield* mountEveryHeldSpaceUnderMain(
          person,
          sharedByAnotherPerson(person),
        )
        return "placed" as const
      }),
    isDelivered: (outcome) => outcome === "placed",
    heldUntilMadeDue: (outcome) => outcome === "waits_for_main",
    holdStillStands: (command) => mainNotHeldHere(command.target),
    recordOutcome: () => Effect.void,
  })
}

function mainNotHeldHere(personId: string) {
  return Effect.gen(function* () {
    const { db } = yield* SqliteGatewayDatabase
    const main = yield* personMainMount(db, personId)
    if (main === undefined) return false
    const held = yield* db
      .select({ id: outerUserSpaces.id })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, main.spaceId))
      .get()
    return held === undefined
  })
}

function designateMain(input: {
  readonly personId: string
  readonly person: ContextIdentityRef
  readonly space: HeldSpace
  readonly look: SpaceBotLook
}) {
  return Effect.gen(function* () {
    if (
      input.space.ownerKind !== "context_identity" ||
      input.space.ownerId !== input.person.contextIdentityId
    )
      return yield* refuse(
        "not_owned",
        "Main is a Space the person owns; a shared Space cannot be Main.",
      )
    const held = yield* personMainMount(
      (yield* SqliteGatewayDatabase).db,
      input.person.contextIdentityId,
    )
    if (held !== undefined && held.spaceId !== input.space.id)
      return yield* mainDoesNotMove()
    const createdAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* (yield* PersonalRootService).ensure({
      rootRef: decodePersonalRootRef({
        kind: "personal_root",
        treeOwner: input.person,
        rootSpaceRef: decodeSpaceRef({ spaceId: input.space.id }),
        rootMountRef: decodeSpaceMountRef({
          kind: "space_mount",
          treeOwner: input.person,
          mountId: `personal-root-mount:${input.person.contextIdentityId}`,
          revision: 1,
        }),
      }),
      createdAt,
      look: input.look,
    })
    yield* mountEveryHeldSpaceUnderMain(input.person)
    return yield* Effect.void
  })
}

function nextPosition(
  tree: ReadonlyArray<SpaceMountRecord>,
  parentMountId: string,
  movingMountId: string,
) {
  return tree.reduce(
    (next, record) =>
      record.mount.parentMountRef?.mountId === parentMountId &&
      record.mount.mountRef.mountId !== movingMountId
        ? Math.max(next, record.position + 1)
        : next,
    0,
  )
}

function mountRecordOf(input: {
  readonly person: ContextIdentityRef
  readonly tree: ReadonlyArray<SpaceMountRecord>
  readonly spaceId: string
}) {
  return Effect.gen(function* () {
    const held = input.tree.find(
      (record) => record.mount.spaceRef.spaceId === input.spaceId,
    )
    if (held !== undefined) return held
    const mounted = yield* (yield* SpaceMountRepository).mountUnderMain({
      viewer: input.person,
      spaceId: input.spaceId,
      createdAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
    if (mounted === null)
      return yield* refuse(
        "not_found",
        `Space ${input.spaceId} is not in the person's tree.`,
      )
    return mounted
  })
}

const mountRefusal = (error: SpaceMountRepositoryError) =>
  error.code === "cycle"
    ? new SpaceDesignationRefused({
        code: "cycle",
        message: "That mount would put a Space under itself.",
        cause: error,
      })
    : error

export function designateBot(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly main: boolean
  readonly look: SpaceBotLook
}) {
  return Effect.gen(function* () {
    const person = personRef(input.personId)
    const space = yield* spaceBySlug(person, input.spaceSlug)
    const database = yield* SqliteGatewayDatabase
    const main = yield* personMainMount(database.db, person.contextIdentityId)
    if (input.main) {
      if (main !== undefined && main.spaceId !== space.id)
        return yield* mainDoesNotMove()
      yield* withSqliteTransaction(
        designateMain({
          personId: input.personId,
          person,
          space,
          look: input.look,
        }).pipe(Effect.tap(() => announceFleetChange(database, "designated"))),
        database,
      ).pipe(
        Effect.catchIf(
          (cause) =>
            cause instanceof SpaceMountRepositoryError &&
            (cause.code === "conflict" || cause.code === "stale_revision"),
          (cause) =>
            Effect.gen(function* () {
              const now = yield* personMainMount(
                database.db,
                person.contextIdentityId,
              )
              return yield* now !== undefined && now.spaceId !== space.id
                ? mainDoesNotMove()
                : Effect.fail(cause)
            }),
        ),
      )
      if (main === undefined) return yield* spaceDesignations(input.personId)
    } else if (main === undefined) return yield* setupNotFinished()
    const tree = yield* treeOf(person)
    const record = yield* mountRecordOf({ person, tree, spaceId: space.id })
    yield* (yield* SpaceMountRepository).updateMount({
      mountRef: record.mount.mountRef,
      expectedRevision: record.mount.mountRef.revision,
      parentMountRef: record.mount.parentMountRef,
      position: record.position,
      presentation: { ...record.presentation, bot: input.look },
    })
    return yield* spaceDesignations(input.personId)
  })
}

export function undesignateBot(input: {
  readonly personId: string
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const person = personRef(input.personId)
    const space = yield* spaceBySlug(person, input.spaceSlug)
    const mounts = yield* SpaceMountRepository
    const tree = yield* treeOf(person)
    const root = rootOf(tree)
    if (root === undefined) return yield* setupNotFinished()
    if (root.mount.spaceRef.spaceId === space.id)
      return yield* refuse(
        "main_does_not_move",
        "Main stays the person's bot; Main does not move.",
      )
    const record = tree.find(
      (candidate) => candidate.mount.spaceRef.spaceId === space.id,
    )
    if (record === undefined || record.presentation.bot === undefined)
      return yield* spaceDesignations(input.personId)
    const { bot: _bot, ...plain } = record.presentation
    const children = tree.filter(
      (candidate) =>
        candidate.mount.parentMountRef?.mountId ===
        record.mount.mountRef.mountId,
    )
    yield* withSqliteTransaction(
      Effect.gen(function* () {
        yield* mounts.updateMount({
          mountRef: record.mount.mountRef,
          expectedRevision: record.mount.mountRef.revision,
          parentMountRef: record.mount.parentMountRef,
          position: record.position,
          presentation: plain,
        })
        let position = nextPosition(tree, root.mount.mountRef.mountId, "")
        for (const child of children) {
          yield* mounts.updateMount({
            mountRef: child.mount.mountRef,
            expectedRevision: child.mount.mountRef.revision,
            parentMountRef: root.mount.mountRef,
            position,
            presentation: child.presentation,
          })
          position += 1
        }
      }),
      yield* SqliteGatewayDatabase,
    )
    return yield* spaceDesignations(input.personId)
  })
}

function mountParentIn(
  tree: ReadonlyArray<SpaceMountRecord>,
  parentSpaceId: string | null,
) {
  return Effect.gen(function* () {
    const root = rootOf(tree)
    if (root === undefined) return yield* setupNotFinished()
    const parent =
      parentSpaceId === null
        ? root
        : tree.find(
            (candidate) => candidate.mount.spaceRef.spaceId === parentSpaceId,
          )
    if (
      parent === undefined ||
      (parent !== root && parent.presentation.bot === undefined)
    )
      return yield* refuse(
        "parent_not_a_bot",
        "A Space mounts under Main or under another of the person's bots.",
      )
    return parent
  })
}

export function heldMountParent(input: {
  readonly person: ContextIdentityRef
  readonly parentSpaceId: string | null
}) {
  return Effect.flatMap(treeOf(input.person), (tree) =>
    mountParentIn(tree, input.parentSpaceId),
  ).pipe(Effect.asVoid)
}

export function mountHeldSpaceUnder(input: {
  readonly person: ContextIdentityRef
  readonly spaceId: string
  readonly parentSpaceId: string | null
  readonly expected?: {
    readonly mountId: string
    readonly revision: number
  }
}) {
  return Effect.gen(function* () {
    const tree = yield* treeOf(input.person)
    const root = rootOf(tree)
    if (root === undefined) return yield* setupNotFinished()
    if (root.mount.spaceRef.spaceId === input.spaceId)
      return yield* refuse(
        "main_does_not_move",
        "Main is the top of the person's tree and does not move.",
      )
    if (
      input.expected !== undefined &&
      !tree.some(
        (candidate) => candidate.mount.spaceRef.spaceId === input.spaceId,
      )
    )
      return yield* refuse(
        "not_found",
        `Space ${input.spaceId} is no longer mounted for the person.`,
      )
    const parent = yield* mountParentIn(tree, input.parentSpaceId)
    const record = yield* mountRecordOf({
      person: input.person,
      tree,
      spaceId: input.spaceId,
    })
    if (input.expected !== undefined) {
      if (
        input.expected.mountId !== record.mount.mountRef.mountId ||
        (input.expected.revision !== record.mount.mountRef.revision &&
          record.mount.parentMountRef?.mountId !==
            parent.mount.mountRef.mountId)
      )
        return yield* Effect.fail(
          new SpaceMountRepositoryError({
            code: "stale_revision",
            message:
              "The Space was mounted again or moved after this was asked.",
            mountId: record.mount.mountRef.mountId,
          }),
        )
      if (
        record.mount.parentMountRef?.mountId === parent.mount.mountRef.mountId
      )
        return yield* Effect.void
    }
    yield* (yield* SpaceMountRepository)
      .updateMount({
        mountRef: record.mount.mountRef,
        expectedRevision: record.mount.mountRef.revision,
        parentMountRef: parent.mount.mountRef,
        position: nextPosition(
          tree,
          parent.mount.mountRef.mountId,
          record.mount.mountRef.mountId,
        ),
        presentation: record.presentation,
      })
      .pipe(Effect.mapError(mountRefusal))
    return yield* Effect.void
  })
}

export function mountSpaceUnder(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly parentSpaceSlug: string | null
}) {
  return Effect.gen(function* () {
    const person = personRef(input.personId)
    const space = yield* spaceBySlug(person, input.spaceSlug)
    const parentSpace =
      input.parentSpaceSlug === null
        ? null
        : yield* spaceBySlug(person, input.parentSpaceSlug)
    yield* mountHeldSpaceUnder({
      person,
      spaceId: space.id,
      parentSpaceId: parentSpace?.id ?? null,
    })
    return yield* spaceDesignations(input.personId)
  })
}

export function mainSpaceSlugOf(personId: string) {
  return Effect.gen(function* () {
    const person = personRef(personId)
    const database = yield* SqliteGatewayDatabase
    const main = yield* personMainMount(database.db, person.contextIdentityId)
    if (main === undefined) return Option.none<string>()
    const space = (yield* heldSpaces([main.spaceId])).get(main.spaceId)
    return Option.fromNullishOr(space?.slug)
  })
}

export function otherMainSpaceNameOf(personId: string, spaceId: string) {
  return Effect.gen(function* () {
    const person = personRef(personId)
    const database = yield* SqliteGatewayDatabase
    const main = yield* personMainMount(database.db, person.contextIdentityId)
    if (main === undefined || main.spaceId === spaceId)
      return Option.none<string>()
    const space = (yield* heldSpaces([main.spaceId])).get(main.spaceId)
    return Option.fromNullishOr(space?.displayName || undefined)
  })
}

export function requireMainSpaceSlug(personId: string) {
  return mainSpaceSlugOf(personId).pipe(
    Effect.flatMap(
      Option.match({
        onNone: setupNotFinished,
        onSome: Effect.succeed,
      }),
    ),
  )
}

export function spaceSlugOrMain(
  personId: string,
  named: string | null | undefined,
) {
  const trimmed = named?.trim()
  return trimmed
    ? standingSpaceOf(personId, trimmed).pipe(
        Effect.map((space) =>
          Option.isSome(space) ? space.value.slug : trimmed,
        ),
      )
    : mainSpaceSlugOf(personId).pipe(
        Effect.map(Option.getOrElse(() => ACCOUNT_SPACE_SLUG)),
      )
}

export function standingSpaceOf(personId: string, spaceRef: string) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const rows = yield* database.db
      .select({
        id: outerUserSpaces.id,
        slug: outerUserSpaces.slug,
        ownerKind: outerUserSpaces.ownerPrincipalKind,
        ownerId: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(
        or(
          eq(outerUserSpaces.slug, spaceRef),
          eq(outerUserSpaces.id, spaceRef),
        ),
      )
      .all()
    const owned = (row: (typeof rows)[number]) =>
      row.ownerKind === "context_identity" && row.ownerId === personId
    const rank = (row: (typeof rows)[number]) =>
      Number(row.slug === spaceRef) * 2 + Number(owned(row))
    for (const row of [...rows].sort((left, right) => rank(right) - rank(left)))
      if (
        owned(row) ||
        (yield* standsInSpace(database, {
          spaceId: row.id,
          contextIdentityId: personId,
        }))
      )
        return Option.some({ id: row.id, slug: row.slug })
    return Option.none<{ readonly id: string; readonly slug: string }>()
  })
}

export function standingSpaceIdOf(personId: string, spaceRef: string) {
  return standingSpaceOf(personId, spaceRef).pipe(
    Effect.map(Option.map((space) => space.id)),
  )
}

export function spaceIdOrMain(
  personId: string,
  named: string | null | undefined,
) {
  return Effect.gen(function* () {
    const trimmed = named?.trim()
    if (trimmed) {
      const found = yield* standingSpaceIdOf(personId, trimmed)
      if (Option.isSome(found)) return found.value
      return yield* refuse(
        "not_found",
        `The person has no Space ${trimmed} here.`,
      )
    }
    const main = yield* personMainMount(
      (yield* SqliteGatewayDatabase).db,
      personId,
    )
    return main?.spaceId ?? accountSpaceIdOf(personRef(personId))
  })
}
