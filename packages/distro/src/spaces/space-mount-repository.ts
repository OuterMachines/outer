import { isAccountSpace } from "@outer/gate/contracts/space-rules"
import {
  decodePersonalRootRef,
  decodeSpaceMountRef,
  decodeSpaceRef,
  SPACE_REFS_SCHEMA_VERSION,
  PersonalRootRefSchema,
  type PersonalRootRef,
  SpaceMountRefSchema,
  type SpaceMountRef,
  type SpaceMountPresentation,
  SpaceMountPresentationSchema,
  SpaceMountSchema,
} from "@outer/gate/contracts/space-refs"
import { standsInSpace } from "#outer/spaces/space-standing"
import { personMainMount } from "#outer/spaces/main-mount"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq, inArray } from "drizzle-orm"
import { Cause, Context, Effect, Layer, Option, Schema } from "effect"
import { outerCollectiveContexts } from "#outer/database/collective-context-schema"
import {
  outerContextIdentities,
  outerLocalAuthContextBindings,
} from "#outer/database/context-identity-schema"
import {
  outerSpaceMountRemovals,
  outerSpaceMounts,
  PERSONAL_ROOT_SCHEMA_VERSION,
} from "#outer/database/space-mount-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_SPACE_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import { createRuntimeEvent } from "#outer/runtime/events"
import { publishToSpaceViewer } from "#outer/spaces/space-reader-events"
import { Journal, JournalCommitError } from "#outer/journal/journal-service"
import {
  spaceMountRemovedKind,
  spaceMountSetKind,
  type SpaceMountSet,
} from "#outer/spaces/space-mount-stream"

const NonNegativeInteger = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

export type { SpaceMountPresentation }

export const SpaceMountRecordSchema = Schema.Struct({
  mount: SpaceMountSchema,
  position: NonNegativeInteger,
  presentation: SpaceMountPresentationSchema,
})
export type SpaceMountRecord = Schema.Schema.Type<typeof SpaceMountRecordSchema>

export const PersonalRootRecordSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PERSONAL_ROOT_SCHEMA_VERSION),
  rootRef: PersonalRootRefSchema,
})
export type PersonalRootRecord = Schema.Schema.Type<
  typeof PersonalRootRecordSchema
>

const keptPersonalRoots = tableReadFamily<PersonalRootRecord>()

export class SpaceMountRepositoryError extends Schema.TaggedError<SpaceMountRepositoryError>()(
  "SpaceMountRepositoryError",
  {
    code: Schema.Literals([
      "not_found",
      "conflict",
      "stale_revision",
      "cycle",
      "foreign_viewer",
      "unauthorized",
      "root_delete",
      "root_reparent",
      "corrupt",
      "storage_failed",
    ]),
    message: Schema.String,
    mountId: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export type SpaceMountRepositoryApi = {
  readonly createMount: (
    mount: SpaceMountRecord,
  ) => Effect.Effect<SpaceMountRecord, SpaceMountRepositoryError>
  readonly updateMount: (input: {
    readonly mountRef: SpaceMountRef
    readonly expectedRevision: number
    readonly parentMountRef: SpaceMountRef | null
    readonly position: number
    readonly presentation: SpaceMountPresentation
  }) => Effect.Effect<SpaceMountRecord, SpaceMountRepositoryError>
  readonly deleteMount: (input: {
    readonly mountRef: SpaceMountRef
    readonly expectedRevision: number
  }) => Effect.Effect<void, SpaceMountRepositoryError>
  readonly loadMount: (
    mountRef: SpaceMountRef,
  ) => Effect.Effect<SpaceMountRecord, SpaceMountRepositoryError>
  readonly listViewerMounts: (
    treeOwner: OwnerPrincipalRef,
  ) => Effect.Effect<ReadonlyArray<SpaceMountRecord>, SpaceMountRepositoryError>
  readonly listViewerMountStructure: (
    treeOwner: OwnerPrincipalRef,
  ) => Effect.Effect<ReadonlyArray<SpaceMountRecord>, SpaceMountRepositoryError>
  readonly createPersonalRoot: (input: {
    readonly rootRef: PersonalRootRef
    readonly rootMount: SpaceMountRecord
  }) => Effect.Effect<PersonalRootRecord, SpaceMountRepositoryError>
  readonly loadPersonalRoot: (
    contextIdentityId: string,
  ) => Effect.Effect<PersonalRootRecord, SpaceMountRepositoryError>
  readonly retirePersonalTreeForContextDeprovision: (
    rootRef: PersonalRootRef,
  ) => Effect.Effect<void, SpaceMountRepositoryError>
  readonly mountUnderMain: (input: {
    readonly viewer: OwnerPrincipalRef
    readonly spaceId: string
    readonly createdAt: string
    readonly unlessUnmounted?: boolean
  }) => Effect.Effect<SpaceMountRecord | null, SpaceMountRepositoryError>
  readonly unmountFromViewer: (input: {
    readonly viewer: OwnerPrincipalRef
    readonly spaceId: string
  }) => Effect.Effect<boolean, SpaceMountRepositoryError>
  readonly unmountEverywhere: (
    spaceId: string,
  ) => Effect.Effect<void, SpaceMountRepositoryError>
}

export class SpaceMountRepository extends Context.Service<
  SpaceMountRepository,
  SpaceMountRepositoryApi
>()("@outer/distro/SpaceMountRepository") {}

function failure(
  code: SpaceMountRepositoryError["code"],
  message: string,
  options: { readonly mountId?: string; readonly cause?: unknown } = {},
) {
  return new SpaceMountRepositoryError({ code, message, ...options })
}

function principalColumns(principal: OwnerPrincipalRef) {
  return principal.kind === "context_identity"
    ? {
        viewerPrincipalKind: principal.kind,
        viewerPrincipalId: principal.contextIdentityId,
      }
    : {
        viewerPrincipalKind: principal.kind,
        viewerPrincipalId: principal.collectiveContextId,
      }
}

function principalFromColumns(kind: string, id: string): OwnerPrincipalRef {
  return Schema.decodeUnknownSync(OwnerPrincipalRefSchema, {
    onExcessProperty: "error",
  })(
    kind === "context_identity"
      ? { kind, contextIdentityId: id }
      : { kind, collectiveContextId: id },
  )
}

function samePresentation(
  left: SpaceMountPresentation,
  right: SpaceMountPresentation,
) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function settleMountParents<
  Row extends {
    readonly mountId: string
    readonly parentMountId: string | null
  },
>(rows: ReadonlyArray<Row>): Array<Row> {
  const present = new Set(rows.map((row) => row.mountId))
  const top = rows.find((row) => row.parentMountId === null)?.mountId ?? null
  const parentOf = new Map(
    rows.map((row) => [
      row.mountId,
      row.parentMountId === null || present.has(row.parentMountId)
        ? row.parentMountId
        : top,
    ]),
  )
  const ordered = [...present].sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0,
  )
  for (const start of ordered) {
    const walked = new Set<string>()
    let current = parentOf.get(start) ?? null
    walked.add(start)
    while (current !== null && !walked.has(current)) {
      walked.add(current)
      current = parentOf.get(current) ?? null
    }
    if (current === null) continue
    const cycle = [current]
    let next = parentOf.get(current) ?? null
    while (next !== null && next !== current) {
      cycle.push(next)
      next = parentOf.get(next) ?? null
    }
    const breaker = cycle.reduce((least, candidate) =>
      candidate < least ? candidate : least,
    )
    parentOf.set(breaker, top === breaker ? null : top)
  }
  return rows.map((row) => ({
    ...row,
    parentMountId: parentOf.get(row.mountId) ?? null,
  }))
}

const makeSpaceMountRepository = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const heldJournal = yield* Effect.serviceOption(Journal)
  const db = database.db
  const currentJournal = Option.isSome(heldJournal)
    ? Effect.succeed(heldJournal.value)
    : Effect.serviceOption(Journal).pipe(
        Effect.flatMap((journal) =>
          Option.isSome(journal)
            ? Effect.succeed(journal.value)
            : Effect.fail(
                failure(
                  "storage_failed",
                  "The Journal that records the person's Space tree is not running.",
                ),
              ),
        ),
      )

  const personViewer = (viewer: OwnerPrincipalRef) =>
    viewer.kind === "context_identity"
      ? Effect.succeed(viewer)
      : Effect.fail(
          failure(
            "foreign_viewer",
            "A Space tree belongs to one person and lives on their own stream.",
          ),
        )

  const authorFor = (viewer: ContextIdentityRef) =>
    Effect.gen(function* () {
      const binding = yield* db
        .select({ person: outerLocalAuthContextBindings.contextIdentityId })
        .from(outerLocalAuthContextBindings)
        .where(
          and(
            eq(
              outerLocalAuthContextBindings.contextIdentityId,
              viewer.contextIdentityId,
            ),
            eq(outerLocalAuthContextBindings.status, "active"),
          ),
        )
        .get()
      if (!binding)
        return yield* Effect.fail(
          failure(
            "foreign_viewer",
            "This computer does not hold the person whose Space tree would change.",
          ),
        )
      return { kind: "runtime" as const, personId: binding.person }
    })

  const parentSpaces = (mountIds: ReadonlyArray<string | null>) =>
    Effect.gen(function* () {
      const present = [
        ...new Set(mountIds.filter((mountId) => mountId !== null)),
      ]
      if (present.length === 0) return []
      return yield* db
        .select({ spaceId: outerSpaceMounts.spaceId })
        .from(outerSpaceMounts)
        .where(inArray(outerSpaceMounts.mountId, present))
        .all()
    })

  const announceTreeChange = (
    viewer: ContextIdentityRef,
    parents: ReadonlyArray<{ readonly spaceId: string }>,
  ) =>
    Effect.gen(function* () {
      const bus = yield* Effect.serviceOption(GatewayEventBus)
      if (Option.isNone(bus)) return
      for (const parent of parents)
        yield* afterSqliteTransactionCommit(
          publishToSpaceViewer({
            bus: bus.value,
            viewerContextIdentityId: viewer.contextIdentityId,
            spaceIds: [parent.spaceId],
            event: ({ personId, spaceId }) =>
              createRuntimeEvent({
                personId,
                type: RUNTIME_EVENT_SPACE_CHANGED,
                source: "space-tree",
                spaceId,
                properties: { spaceId },
              }),
          }).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "A Space tree change was committed but its live update was not published.",
                    cause,
                  ),
            ),
          ),
          database,
          `space-tree-changed:${viewer.contextIdentityId}:${parent.spaceId}`,
        )
    })

  const storedParent = (mountId: string) =>
    db
      .select({ parentMountId: outerSpaceMounts.parentMountId })
      .from(outerSpaceMounts)
      .where(eq(outerSpaceMounts.mountId, mountId))
      .get()
      .pipe(Effect.map((row) => row?.parentMountId ?? null))

  const commitSet = (
    viewer: ContextIdentityRef,
    mount: Omit<SpaceMountSet, "owner" | "presentation"> & {
      readonly presentation: SpaceMountPresentation
    },
  ) =>
    Effect.gen(function* () {
      const parents = yield* parentSpaces([
        yield* storedParent(mount.mountId),
        mount.parentMountId,
      ])
      const space = yield* db
        .select({
          ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
          ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
        })
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.id, mount.spaceId))
        .get()
      if (!space)
        return yield* Effect.fail(
          failure("not_found", `Space ${mount.spaceId} does not exist.`),
        )
      const { presentation, ...metadata } = mount
      const value: SpaceMountSet = {
        ...metadata,
        owner: principalFromColumns(
          space.ownerPrincipalKind,
          space.ownerPrincipalId,
        ),
      }
      const encoded = yield* spaceMountSetKind.encode(value)
      const journal = yield* currentJournal
      const content = yield* journal.content(
        yield* Schema.encodeEffect(SpaceMountPresentationSchema)(presentation),
      )
      yield* journal.commit({
        owner: viewer,
        kind: spaceMountSetKind.kind,
        subject: value.mountId,
        idempotencyKey: `revision:${value.revision}`,
        input: yield* spaceMountSetKind.encode({ ...value, presentation }),
        author: yield* authorFor(viewer),
        decide: Effect.succeed([
          {
            kind: spaceMountSetKind,
            value: encoded,
            changes: [],
            causes: [],
            content: [content],
          },
        ]),
      })
      yield* announceTreeChange(viewer, parents)
      return yield* Effect.void
    })

  const commitRemoval = (
    viewer: ContextIdentityRef,
    mountId: string,
    spaceId: string,
    revision: number,
  ) =>
    Effect.gen(function* () {
      const parents = yield* parentSpaces([yield* storedParent(mountId)])
      const encoded = yield* spaceMountRemovedKind.encode({
        mountId,
        spaceId,
        revision,
      })
      yield* (yield* currentJournal).commit({
        owner: viewer,
        kind: spaceMountRemovedKind.kind,
        subject: mountId,
        idempotencyKey: `revision:${revision}`,
        input: encoded,
        author: yield* authorFor(viewer),
        decide: Effect.succeed([
          {
            kind: spaceMountRemovedKind,
            value: encoded,
            changes: [],
            causes: [],
            content: [],
          },
        ]),
      })
      yield* announceTreeChange(viewer, parents)
    })

  const storageBoundary = <A, E>(effect: Effect.Effect<A, E>) =>
    effect.pipe(
      Effect.catch((cause) =>
        cause instanceof SpaceMountRepositoryError
          ? Effect.fail(cause)
          : Effect.fail(
              failure(
                "storage_failed",
                `Space mount persistence failed: ${String(cause)}`,
                { cause },
              ),
            ),
      ),
    )

  const assertViewerExists = (viewer: OwnerPrincipalRef) =>
    Effect.gen(function* () {
      const row =
        viewer.kind === "context_identity"
          ? yield* db
              .select({ id: outerContextIdentities.contextIdentityId })
              .from(outerContextIdentities)
              .where(
                eq(
                  outerContextIdentities.contextIdentityId,
                  viewer.contextIdentityId,
                ),
              )
              .get()
          : yield* db
              .select({ id: outerCollectiveContexts.collectiveContextId })
              .from(outerCollectiveContexts)
              .where(
                eq(
                  outerCollectiveContexts.collectiveContextId,
                  viewer.collectiveContextId,
                ),
              )
              .get()
      if (!row) {
        return yield* Effect.fail(
          failure("foreign_viewer", "The mount viewer does not exist."),
        )
      }
      return undefined
    })

  const accountSpace = (spaceId: string) =>
    db
      .select({ slug: outerUserSpaces.slug })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
      .pipe(Effect.map((space) => space !== undefined && isAccountSpace(space)))

  const assertAuthorized = (viewer: OwnerPrincipalRef, spaceId: string) =>
    Effect.gen(function* () {
      yield* assertViewerExists(viewer)
      const space = yield* db
        .select({
          ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
          ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
        })
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.id, spaceId))
        .get()
      if (!space) {
        return yield* Effect.fail(
          failure("not_found", `Space ${spaceId} does not exist.`),
        )
      }
      const owner = principalFromColumns(
        space.ownerPrincipalKind,
        space.ownerPrincipalId,
      )
      if (ownerPrincipalRefsEqual(owner, viewer)) return undefined
      if (
        viewer.kind === "context_identity" &&
        (yield* standsInSpace(database, {
          spaceId,
          contextIdentityId: viewer.contextIdentityId,
        }))
      )
        return undefined
      return yield* Effect.fail(
        failure(
          "unauthorized",
          `The viewer is not authorized to mount Space ${spaceId}.`,
        ),
      )
    })

  const assertPersonalRootOwned = (
    viewer: OwnerPrincipalRef,
    spaceId: string,
  ) =>
    Effect.gen(function* () {
      if (viewer.kind !== "context_identity") {
        return yield* Effect.fail(
          failure(
            "foreign_viewer",
            "A personal root requires a personal context tree owner.",
          ),
        )
      }
      const space = yield* db
        .select({
          ownerPrincipalKind: outerUserSpaces.ownerPrincipalKind,
          ownerPrincipalId: outerUserSpaces.ownerPrincipalId,
        })
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.id, spaceId))
        .get()
      if (
        !space ||
        space.ownerPrincipalKind !== "context_identity" ||
        space.ownerPrincipalId !== viewer.contextIdentityId
      ) {
        return yield* Effect.fail(
          failure(
            "unauthorized",
            "A personal root must use a Space owned by its exact personal context.",
          ),
        )
      }
      return undefined
    })

  type MountRow = typeof outerSpaceMounts.$inferSelect

  const listRows = (treeOwner: OwnerPrincipalRef) =>
    Effect.gen(function* () {
      const columns = principalColumns(treeOwner)
      const rows = yield* db
        .select({ mount: outerSpaceMounts, spaceId: outerUserSpaces.id })
        .from(outerSpaceMounts)
        .leftJoin(
          outerUserSpaces,
          eq(outerUserSpaces.id, outerSpaceMounts.spaceId),
        )
        .where(
          and(
            eq(
              outerSpaceMounts.viewerPrincipalKind,
              columns.viewerPrincipalKind,
            ),
            eq(outerSpaceMounts.viewerPrincipalId, columns.viewerPrincipalId),
          ),
        )
        .orderBy(asc(outerSpaceMounts.position), asc(outerSpaceMounts.mountId))
        .all()
      const settled = settleMountParents(rows.map((row) => row.mount))
      const spaceOf = new Map(
        rows.map((row) => [row.mount.mountId, row.spaceId]),
      )
      const hidden = new Set(
        settled.flatMap((mount) =>
          spaceOf.get(mount.mountId) === null ? [mount.mountId] : [],
        ),
      )
      let grew = hidden.size > 0
      while (grew) {
        grew = false
        for (const mount of settled)
          if (
            mount.parentMountId !== null &&
            hidden.has(mount.parentMountId) &&
            !hidden.has(mount.mountId)
          ) {
            hidden.add(mount.mountId)
            grew = true
          }
      }
      return settled.filter((mount) => !hidden.has(mount.mountId))
    })

  const decodeRows = (
    treeOwner: OwnerPrincipalRef,
    rows: ReadonlyArray<MountRow>,
  ) => {
    const byId = new Map(rows.map((row) => [row.mountId, row]))
    return Schema.decodeUnknownSync(Schema.Array(SpaceMountRecordSchema), {
      onExcessProperty: "error",
    })(
      rows.map((row) => {
        const parent = row.parentMountId
          ? byId.get(row.parentMountId)
          : undefined
        if (row.parentMountId && !parent) {
          throw failure(
            "corrupt",
            `Mount ${row.mountId} has a parent outside its viewer tree.`,
            { mountId: row.mountId },
          )
        }
        return {
          mount: {
            schemaVersion: row.schemaVersion,
            mountRef: {
              kind: "space_mount",
              treeOwner,
              mountId: row.mountId,
              revision: row.revision,
            },
            spaceRef: { spaceId: row.spaceId },
            parentMountRef: parent
              ? {
                  kind: "space_mount",
                  treeOwner,
                  mountId: parent.mountId,
                  revision: parent.revision,
                }
              : null,
            createdAt: row.createdAt,
          },
          position: row.position,
          presentation: JSON.parse(row.presentationJson),
        }
      }),
    )
  }

  const loadViewerMountStructure = (treeOwner: OwnerPrincipalRef) =>
    Effect.gen(function* () {
      const decodedOwner = Schema.decodeUnknownSync(OwnerPrincipalRefSchema, {
        onExcessProperty: "error",
      })(treeOwner)
      yield* assertViewerExists(decodedOwner)
      return {
        decodedOwner,
        records: decodeRows(decodedOwner, yield* listRows(decodedOwner)),
      }
    })

  const listViewerMountStructure: SpaceMountRepositoryApi["listViewerMountStructure"] =
    (treeOwner) =>
      storageBoundary(
        loadViewerMountStructure(treeOwner).pipe(
          Effect.map(({ records }) => records),
        ),
      )

  const listViewerMounts: SpaceMountRepositoryApi["listViewerMounts"] = (
    treeOwner,
  ) =>
    storageBoundary(
      Effect.gen(function* () {
        const { decodedOwner, records } =
          yield* loadViewerMountStructure(treeOwner)
        yield* Effect.forEach(
          records,
          (record) =>
            assertAuthorized(decodedOwner, record.mount.spaceRef.spaceId),
          { concurrency: 1, discard: true },
        )
        return records
      }),
    )

  const loadStoredMount = (mountRef: SpaceMountRef) =>
    Effect.gen(function* () {
      const decodedRef = Schema.decodeUnknownSync(SpaceMountRefSchema, {
        onExcessProperty: "error",
      })(mountRef)
      yield* assertViewerExists(decodedRef.treeOwner)
      const mounts = decodeRows(
        decodedRef.treeOwner,
        yield* listRows(decodedRef.treeOwner),
      )
      const mount = mounts.find(
        ({ mount }) => mount.mountRef.mountId === decodedRef.mountId,
      )
      if (!mount) {
        return yield* Effect.fail(
          failure("not_found", `Mount ${decodedRef.mountId} was not found.`, {
            mountId: decodedRef.mountId,
          }),
        )
      }
      return mount
    })

  const loadMount: SpaceMountRepositoryApi["loadMount"] = (mountRef) =>
    storageBoundary(
      Effect.gen(function* () {
        const mount = yield* loadStoredMount(mountRef)
        yield* assertAuthorized(
          mount.mount.mountRef.treeOwner,
          mount.mount.spaceRef.spaceId,
        )
        return mount
      }),
    )

  const assertParent = (input: {
    readonly mountId: string
    readonly treeOwner: OwnerPrincipalRef
    readonly parentMountRef: SpaceMountRef | null
  }) =>
    Effect.gen(function* () {
      if (input.parentMountRef === null) return undefined
      if (
        !ownerPrincipalRefsEqual(
          input.treeOwner,
          input.parentMountRef.treeOwner,
        )
      ) {
        return yield* Effect.fail(
          failure(
            "foreign_viewer",
            "A mount parent must belong to the same viewer tree.",
            { mountId: input.mountId },
          ),
        )
      }
      let current = yield* loadMount(input.parentMountRef)
      if (current.mount.mountRef.revision !== input.parentMountRef.revision) {
        return yield* Effect.fail(
          failure("stale_revision", "The parent mount revision is stale.", {
            mountId: input.mountId,
          }),
        )
      }
      const visited = new Set<string>()
      while (true) {
        const currentId = current.mount.mountRef.mountId
        if (currentId === input.mountId || visited.has(currentId)) {
          return yield* Effect.fail(
            failure("cycle", "The proposed mount parent creates a cycle.", {
              mountId: input.mountId,
            }),
          )
        }
        visited.add(currentId)
        if (current.mount.parentMountRef === null) return undefined
        current = yield* loadMount(current.mount.parentMountRef)
      }
    })

  const mainMountOf = (contextIdentityId: string) =>
    personMainMount(db, contextIdentityId)

  const isMainMount = (mountRef: SpaceMountRef) =>
    mountRef.treeOwner.kind === "context_identity"
      ? mainMountOf(mountRef.treeOwner.contextIdentityId).pipe(
          Effect.map((main) => main?.mountId === mountRef.mountId),
        )
      : Effect.succeed(false)

  const assertTopLevelLaw = (input: {
    readonly mountId: string
    readonly treeOwner: OwnerPrincipalRef
    readonly parentMountRef: SpaceMountRef | null
  }) =>
    Effect.gen(function* () {
      if (
        input.parentMountRef !== null ||
        input.treeOwner.kind !== "context_identity"
      ) {
        return undefined
      }
      const root = yield* mainMountOf(input.treeOwner.contextIdentityId)
      if (root && root.mountId !== input.mountId) {
        return yield* Effect.fail(
          failure(
            "root_reparent",
            "Only the personal root may be top-level in its viewer tree.",
            { mountId: input.mountId },
          ),
        )
      }
      return undefined
    })

  const createMount: SpaceMountRepositoryApi["createMount"] = (value) =>
    storageBoundary(
      withSqliteTransaction(
        Effect.gen(function* () {
          if (
            value.mount.parentMountRef !== null &&
            !ownerPrincipalRefsEqual(
              value.mount.mountRef.treeOwner,
              value.mount.parentMountRef.treeOwner,
            )
          ) {
            return yield* Effect.fail(
              failure(
                "foreign_viewer",
                "A mount parent must belong to the same viewer tree.",
                { mountId: value.mount.mountRef.mountId },
              ),
            )
          }
          const record = Schema.decodeUnknownSync(SpaceMountRecordSchema, {
            onExcessProperty: "error",
          })(value)
          if (record.mount.mountRef.revision !== 1) {
            return yield* Effect.fail(
              failure(
                "stale_revision",
                "A new mount must begin at revision 1.",
                { mountId: record.mount.mountRef.mountId },
              ),
            )
          }
          if (yield* accountSpace(record.mount.spaceRef.spaceId))
            return yield* Effect.fail(
              failure(
                "unauthorized",
                "An account Space is never placed in a Space tree, so it cannot be mounted or moved.",
                { mountId: record.mount.mountRef.mountId },
              ),
            )
          yield* assertAuthorized(
            record.mount.mountRef.treeOwner,
            record.mount.spaceRef.spaceId,
          )
          yield* assertParent({
            mountId: record.mount.mountRef.mountId,
            treeOwner: record.mount.mountRef.treeOwner,
            parentMountRef: record.mount.parentMountRef,
          })
          yield* assertTopLevelLaw({
            mountId: record.mount.mountRef.mountId,
            treeOwner: record.mount.mountRef.treeOwner,
            parentMountRef: record.mount.parentMountRef,
          })
          const retired = yield* db
            .select({ mountId: outerSpaceMountRemovals.mountId })
            .from(outerSpaceMountRemovals)
            .where(
              and(
                eq(
                  outerSpaceMountRemovals.viewerPrincipalId,
                  principalColumns(record.mount.mountRef.treeOwner)
                    .viewerPrincipalId,
                ),
                eq(
                  outerSpaceMountRemovals.mountId,
                  record.mount.mountRef.mountId,
                ),
              ),
            )
            .get()
          if (retired) {
            return yield* Effect.fail(
              failure(
                "conflict",
                "A removed mount identity is never placed again; a new placement takes a new mount identity.",
                { mountId: record.mount.mountRef.mountId },
              ),
            )
          }
          const existing = yield* db
            .select()
            .from(outerSpaceMounts)
            .where(eq(outerSpaceMounts.mountId, record.mount.mountRef.mountId))
            .get()
          if (existing) {
            const replay = yield* loadMount(record.mount.mountRef)
            if (
              replay.mount.spaceRef.spaceId === record.mount.spaceRef.spaceId &&
              replay.mount.parentMountRef?.mountId ===
                record.mount.parentMountRef?.mountId &&
              replay.position === record.position &&
              samePresentation(replay.presentation, record.presentation)
            ) {
              return replay
            }
            return yield* Effect.fail(
              failure("conflict", "The mount identity is already bound.", {
                mountId: record.mount.mountRef.mountId,
              }),
            )
          }
          yield* commitSet(
            yield* personViewer(record.mount.mountRef.treeOwner),
            {
              mountId: record.mount.mountRef.mountId,
              spaceId: record.mount.spaceRef.spaceId,
              parentMountId: record.mount.parentMountRef?.mountId ?? null,
              position: record.position,
              presentation: record.presentation,
              revision: 1,
              createdAt: record.mount.createdAt,
            },
          )
          return yield* loadMount(record.mount.mountRef)
        }),
        database,
      ),
    )

  const updateMount: SpaceMountRepositoryApi["updateMount"] = (input) =>
    storageBoundary(
      withSqliteTransaction(
        Effect.gen(function* () {
          const mountRef = Schema.decodeUnknownSync(SpaceMountRefSchema, {
            onExcessProperty: "error",
          })(input.mountRef)
          const parentMountRef =
            input.parentMountRef === null
              ? null
              : Schema.decodeUnknownSync(SpaceMountRefSchema, {
                  onExcessProperty: "error",
                })(input.parentMountRef)
          const presentation = Schema.decodeUnknownSync(
            SpaceMountPresentationSchema,
            { onExcessProperty: "error" },
          )(input.presentation)
          const position = Schema.decodeUnknownSync(NonNegativeInteger)(
            input.position,
          )
          const current = yield* loadMount(mountRef)
          if (
            current.mount.mountRef.revision !== input.expectedRevision ||
            mountRef.revision !== input.expectedRevision
          ) {
            return yield* Effect.fail(
              failure("stale_revision", "The mount revision is stale.", {
                mountId: mountRef.mountId,
              }),
            )
          }
          const root = yield* isMainMount(mountRef)
          if (
            root &&
            parentMountRef?.mountId !== current.mount.parentMountRef?.mountId
          ) {
            return yield* Effect.fail(
              failure(
                "root_reparent",
                "A personal root cannot be reparented.",
                {
                  mountId: mountRef.mountId,
                },
              ),
            )
          }
          if (root && position !== 0) {
            return yield* Effect.fail(
              failure(
                "conflict",
                "A personal root keeps the fixed top-level ordering position.",
                { mountId: mountRef.mountId },
              ),
            )
          }
          yield* assertParent({
            mountId: mountRef.mountId,
            treeOwner: mountRef.treeOwner,
            parentMountRef,
          })
          yield* assertTopLevelLaw({
            mountId: mountRef.mountId,
            treeOwner: mountRef.treeOwner,
            parentMountRef,
          })
          yield* commitSet(yield* personViewer(mountRef.treeOwner), {
            mountId: mountRef.mountId,
            spaceId: current.mount.spaceRef.spaceId,
            parentMountId: parentMountRef?.mountId ?? null,
            position,
            presentation,
            revision: input.expectedRevision + 1,
            createdAt: current.mount.createdAt,
          })
          return yield* loadMount({
            ...mountRef,
            revision: input.expectedRevision + 1,
          })
        }),
        database,
      ),
    )

  const deleteMount: SpaceMountRepositoryApi["deleteMount"] = (input) =>
    storageBoundary(
      withSqliteTransaction(
        Effect.gen(function* () {
          const mountRef = Schema.decodeUnknownSync(SpaceMountRefSchema, {
            onExcessProperty: "error",
          })(input.mountRef)
          const current = yield* loadStoredMount(mountRef)
          if (
            current.mount.mountRef.revision !== input.expectedRevision ||
            mountRef.revision !== input.expectedRevision
          ) {
            return yield* Effect.fail(
              failure("stale_revision", "The mount revision is stale.", {
                mountId: mountRef.mountId,
              }),
            )
          }
          if (yield* isMainMount(mountRef)) {
            return yield* Effect.fail(
              failure("root_delete", "A personal root mount is undeletable.", {
                mountId: mountRef.mountId,
              }),
            )
          }
          const viewer = principalColumns(mountRef.treeOwner)
          const child = settleMountParents(
            yield* db
              .select({
                mountId: outerSpaceMounts.mountId,
                parentMountId: outerSpaceMounts.parentMountId,
              })
              .from(outerSpaceMounts)
              .where(
                and(
                  eq(
                    outerSpaceMounts.viewerPrincipalKind,
                    viewer.viewerPrincipalKind,
                  ),
                  eq(
                    outerSpaceMounts.viewerPrincipalId,
                    viewer.viewerPrincipalId,
                  ),
                ),
              )
              .all(),
          ).some((row) => row.parentMountId === mountRef.mountId)
          if (child) {
            return yield* Effect.fail(
              failure("conflict", "A mount with children cannot be deleted.", {
                mountId: mountRef.mountId,
              }),
            )
          }
          yield* commitRemoval(
            yield* personViewer(mountRef.treeOwner),
            mountRef.mountId,
            current.mount.spaceRef.spaceId,
            input.expectedRevision + 1,
          )
          return undefined
        }),
        database,
      ),
    )

  const loadPersonalRoot: SpaceMountRepositoryApi["loadPersonalRoot"] = (
    contextIdentityId,
  ) =>
    keptPersonalRoots(database).read(
      contextIdentityId,
      "",
      loadPersonalRootNow(contextIdentityId),
    )

  const loadPersonalRootNow = (contextIdentityId: string) =>
    storageBoundary(
      Effect.gen(function* () {
        const main = yield* mainMountOf(contextIdentityId)
        if (!main) {
          return yield* Effect.fail(
            failure(
              "not_found",
              `Personal context ${contextIdentityId} has no root.`,
            ),
          )
        }
        const treeOwner: OwnerPrincipalRef = {
          kind: "context_identity",
          contextIdentityId,
        }
        const mount = yield* loadMount(
          decodeSpaceMountRef({
            kind: "space_mount",
            treeOwner,
            mountId: main.mountId,
            revision: 1,
          }),
        )
        return Schema.decodeUnknownSync(PersonalRootRecordSchema, {
          onExcessProperty: "error",
        })({
          schemaVersion: PERSONAL_ROOT_SCHEMA_VERSION,
          rootRef: decodePersonalRootRef({
            kind: "personal_root",
            treeOwner,
            rootSpaceRef: { spaceId: main.spaceId },
            rootMountRef: mount.mount.mountRef,
          }),
        })
      }),
    )

  const createPersonalRoot: SpaceMountRepositoryApi["createPersonalRoot"] = (
    input,
  ) =>
    storageBoundary(
      withSqliteTransaction(
        Effect.gen(function* () {
          const rootRef = decodePersonalRootRef(input.rootRef)
          const rootMount = Schema.decodeUnknownSync(SpaceMountRecordSchema, {
            onExcessProperty: "error",
          })(input.rootMount)
          if (rootRef.treeOwner.kind !== "context_identity") {
            return yield* Effect.fail(
              failure(
                "foreign_viewer",
                "A personal root requires a personal context tree owner.",
              ),
            )
          }
          yield* assertPersonalRootOwned(
            rootRef.treeOwner,
            rootRef.rootSpaceRef.spaceId,
          )
          if (
            rootMount.mount.parentMountRef !== null ||
            !ownerPrincipalRefsEqual(
              rootRef.treeOwner,
              rootMount.mount.mountRef.treeOwner,
            ) ||
            rootRef.rootSpaceRef.spaceId !== rootMount.mount.spaceRef.spaceId ||
            rootRef.rootMountRef.mountId !== rootMount.mount.mountRef.mountId
          ) {
            return yield* Effect.fail(
              failure(
                "conflict",
                "The personal root must bind one top-level mount for its exact viewer and Space.",
              ),
            )
          }
          const existing = yield* mainMountOf(
            rootRef.treeOwner.contextIdentityId,
          )
          if (existing) {
            if (
              existing.spaceId === rootRef.rootSpaceRef.spaceId &&
              existing.mountId === rootRef.rootMountRef.mountId
            ) {
              return yield* loadPersonalRoot(
                rootRef.treeOwner.contextIdentityId,
              )
            }
            return yield* Effect.fail(
              failure(
                "conflict",
                "The personal context already has a different root.",
                { mountId: existing.mountId },
              ),
            )
          }
          yield* createMount(rootMount)
          return yield* loadPersonalRoot(rootRef.treeOwner.contextIdentityId)
        }),
        database,
      ),
    )

  const retirePersonalTreeForContextDeprovision: SpaceMountRepositoryApi["retirePersonalTreeForContextDeprovision"] =
    (inputRootRef) =>
      storageBoundary(
        withSqliteTransaction(
          Effect.gen(function* () {
            const rootRef = yield* Schema.decodeUnknownEffect(
              PersonalRootRefSchema,
              { onExcessProperty: "error" },
            )(inputRootRef).pipe(
              Effect.mapError((cause) =>
                failure(
                  "corrupt",
                  "The personal root deprovisioning authority is invalid.",
                  { cause },
                ),
              ),
            )
            if (rootRef.treeOwner.kind !== "context_identity") {
              return yield* Effect.fail(
                failure(
                  "foreign_viewer",
                  "Only a personal context tree can be deprovisioned.",
                  { mountId: rootRef.rootMountRef.mountId },
                ),
              )
            }
            const storedRoot = yield* mainMountOf(
              rootRef.treeOwner.contextIdentityId,
            )
            if (!storedRoot) {
              return yield* Effect.fail(
                failure(
                  "not_found",
                  "The personal root deprovisioning authority was not found.",
                  { mountId: rootRef.rootMountRef.mountId },
                ),
              )
            }
            if (
              storedRoot.spaceId !== rootRef.rootSpaceRef.spaceId ||
              storedRoot.mountId !== rootRef.rootMountRef.mountId
            ) {
              return yield* Effect.fail(
                failure(
                  "conflict",
                  "The persisted personal root does not match the deprovisioning authority.",
                  { mountId: rootRef.rootMountRef.mountId },
                ),
              )
            }

            const rows = yield* db
              .select()
              .from(outerSpaceMounts)
              .where(
                and(
                  eq(outerSpaceMounts.viewerPrincipalKind, "context_identity"),
                  eq(
                    outerSpaceMounts.viewerPrincipalId,
                    rootRef.treeOwner.contextIdentityId,
                  ),
                ),
              )
              .all()
              .pipe(Effect.map(settleMountParents))
            const remaining = new Map(rows.map((row) => [row.mountId, row]))
            const rootMount = remaining.get(rootRef.rootMountRef.mountId)
            if (
              !rootMount ||
              rootMount.parentMountId !== null ||
              rootMount.spaceId !== rootRef.rootSpaceRef.spaceId ||
              rootMount.revision !== rootRef.rootMountRef.revision
            ) {
              return yield* Effect.fail(
                failure(
                  "conflict",
                  "The persisted root mount does not match the deprovisioning authority.",
                  { mountId: rootRef.rootMountRef.mountId },
                ),
              )
            }
            for (const row of rows) {
              if (
                row.mountId !== rootMount.mountId &&
                (row.parentMountId === null ||
                  !remaining.has(row.parentMountId))
              ) {
                return yield* Effect.fail(
                  failure(
                    "corrupt",
                    "The personal mount tree contains a detached mount.",
                    { mountId: row.mountId },
                  ),
                )
              }
            }

            const retirementOrder: Array<MountRow> = []
            while (remaining.size > 0) {
              const leaves = [...remaining.values()]
                .filter(
                  (candidate) =>
                    ![...remaining.values()].some(
                      (other) => other.parentMountId === candidate.mountId,
                    ),
                )
                .sort((left, right) =>
                  left.mountId.localeCompare(right.mountId),
                )
              if (leaves.length === 0) {
                return yield* Effect.fail(
                  failure(
                    "cycle",
                    "The personal mount tree contains a cycle.",
                    { mountId: rootRef.rootMountRef.mountId },
                  ),
                )
              }
              retirementOrder.push(...leaves)
              for (const leaf of leaves) remaining.delete(leaf.mountId)
            }
            if (
              retirementOrder.at(-1)?.mountId !== rootRef.rootMountRef.mountId
            ) {
              return yield* Effect.fail(
                failure(
                  "corrupt",
                  "The personal mount tree does not converge on its persisted root.",
                  { mountId: rootRef.rootMountRef.mountId },
                ),
              )
            }

            const treeOwner = rootRef.treeOwner
            const treeOwnerId = treeOwner.contextIdentityId
            yield* Effect.forEach(
              retirementOrder,
              (mount) =>
                commitRemoval(
                  treeOwner,
                  mount.mountId,
                  mount.spaceId,
                  mount.revision + 1,
                ),
              { discard: true },
            ).pipe(
              Effect.catchIf(
                (cause) =>
                  cause instanceof JournalCommitError &&
                  (cause.code === "context_unavailable" ||
                    cause.code === "author_unavailable" ||
                    cause.code === "admission_refused"),
                () =>
                  Effect.gen(function* () {
                    yield* db
                      .delete(outerSpaceMounts)
                      .where(
                        and(
                          eq(
                            outerSpaceMounts.viewerPrincipalKind,
                            "context_identity",
                          ),
                          eq(outerSpaceMounts.viewerPrincipalId, treeOwnerId),
                        ),
                      )
                      .run()
                    yield* db
                      .delete(outerSpaceMountRemovals)
                      .where(
                        eq(
                          outerSpaceMountRemovals.viewerPrincipalId,
                          treeOwnerId,
                        ),
                      )
                      .run()
                  }),
              ),
            )
            return undefined
          }),
          database,
        ),
      )

  const mountUnderMain: SpaceMountRepositoryApi["mountUnderMain"] = (input) =>
    storageBoundary(
      Effect.gen(function* () {
        if (input.viewer.kind !== "context_identity") return null
        if (yield* accountSpace(input.spaceId)) return null
        const root = yield* loadPersonalRoot(
          input.viewer.contextIdentityId,
        ).pipe(
          Effect.map((record): PersonalRootRecord | null => record),
          Effect.catchIf(
            (error) => error.code === "not_found",
            () => Effect.succeed(null),
          ),
        )
        if (
          root === null ||
          root.rootRef.rootSpaceRef.spaceId === input.spaceId
        )
          return null
        const tree = yield* listViewerMountStructure(input.viewer)
        const existing = tree.find(
          (record) => record.mount.spaceRef.spaceId === input.spaceId,
        )
        if (existing) return existing
        const main = root.rootRef.rootMountRef
        const earlier = yield* db
          .select({ mountId: outerSpaceMountRemovals.mountId })
          .from(outerSpaceMountRemovals)
          .where(
            and(
              eq(
                outerSpaceMountRemovals.viewerPrincipalId,
                input.viewer.contextIdentityId,
              ),
              eq(outerSpaceMountRemovals.spaceId, input.spaceId),
            ),
          )
          .all()
        if (input.unlessUnmounted === true && earlier.length > 0) return null
        const mountId = `space-mount:${input.viewer.contextIdentityId}:${input.spaceId}`
        return yield* createMount({
          mount: {
            schemaVersion: SPACE_REFS_SCHEMA_VERSION,
            mountRef: decodeSpaceMountRef({
              kind: "space_mount",
              treeOwner: input.viewer,
              mountId:
                earlier.length === 0
                  ? mountId
                  : `${mountId}:${earlier.length + 1}`,
              revision: 1,
            }),
            spaceRef: decodeSpaceRef({ spaceId: input.spaceId }),
            parentMountRef: main,
            createdAt: input.createdAt,
          },
          position: tree.reduce(
            (next, record) =>
              record.mount.parentMountRef?.mountId === main.mountId
                ? Math.max(next, record.position + 1)
                : next,
            0,
          ),
          presentation: UNARRANGED_MOUNT_PRESENTATION,
        })
      }),
    )

  const unmountFromViewer: SpaceMountRepositoryApi["unmountFromViewer"] = (
    input,
  ) =>
    storageBoundary(
      Effect.gen(function* () {
        const columns = principalColumns(input.viewer)
        const mounted = yield* db
          .select({ mountId: outerSpaceMounts.mountId })
          .from(outerSpaceMounts)
          .where(
            and(
              eq(
                outerSpaceMounts.viewerPrincipalKind,
                columns.viewerPrincipalKind,
              ),
              eq(outerSpaceMounts.viewerPrincipalId, columns.viewerPrincipalId),
              eq(outerSpaceMounts.spaceId, input.spaceId),
            ),
          )
          .get()
        if (!mounted) return false
        const tree = yield* listViewerMountStructure(input.viewer)
        const target = tree.find(
          (record) => record.mount.spaceRef.spaceId === input.spaceId,
        )
        if (!target || target.mount.parentMountRef === null) return false
        const parentMountRef = target.mount.parentMountRef
        const firstFreePosition = tree.reduce(
          (next, record) =>
            record.mount.parentMountRef?.mountId === parentMountRef.mountId
              ? Math.max(next, record.position + 1)
              : next,
          0,
        )
        const children = tree
          .filter(
            (record) =>
              record.mount.parentMountRef?.mountId ===
              target.mount.mountRef.mountId,
          )
          .toSorted((left, right) => left.position - right.position)
        for (const [offset, child] of children.entries())
          yield* updateMount({
            mountRef: child.mount.mountRef,
            expectedRevision: child.mount.mountRef.revision,
            parentMountRef,
            position: firstFreePosition + offset,
            presentation: child.presentation,
          })
        yield* deleteMount({
          mountRef: target.mount.mountRef,
          expectedRevision: target.mount.mountRef.revision,
        })
        return true
      }),
    )

  const unmountEverywhere: SpaceMountRepositoryApi["unmountEverywhere"] = (
    spaceId,
  ) =>
    storageBoundary(
      Effect.gen(function* () {
        const viewers = yield* db
          .selectDistinct({
            kind: outerSpaceMounts.viewerPrincipalKind,
            id: outerSpaceMounts.viewerPrincipalId,
          })
          .from(outerSpaceMounts)
          .where(eq(outerSpaceMounts.spaceId, spaceId))
          .all()
        for (const viewer of viewers)
          yield* unmountFromViewer({
            viewer: principalFromColumns(viewer.kind, viewer.id),
            spaceId,
          })
      }),
    )

  return SpaceMountRepository.of({
    createMount,
    updateMount,
    deleteMount,
    loadMount,
    listViewerMounts,
    listViewerMountStructure,
    createPersonalRoot,
    loadPersonalRoot,
    retirePersonalTreeForContextDeprovision,
    mountUnderMain,
    unmountFromViewer,
    unmountEverywhere,
  })
})

export const spaceMountRepositoryLayer = Layer.effect(
  SpaceMountRepository,
  makeSpaceMountRepository,
)

const UNARRANGED_MOUNT_PRESENTATION: SpaceMountPresentation = {
  label: null,
  icon: null,
  color: null,
  collapsed: false,
}
