import type { FleetSpaceReplicationRule } from "@outer/gate/contracts/fleet-replication-law"
import {
  managedInboundDelegation,
  managesSettingsFile,
  overlayManagedSettings,
} from "@outer/gate/contracts/managed-policy"
import {
  spaceLawLayeredOver,
  spaceLawOf,
  type SpaceLawRecord,
  SpaceLawRulesSchema,
  type SpaceRules,
} from "@outer/gate/contracts/space-rules"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { TaskRulesPinSchema } from "@outer/gate/contracts/task"
import { and, desc, eq, isNotNull, lte } from "drizzle-orm"
import { Clock, Context, Effect, Layer, Option, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { TASK_SEAT_RECORD_SCHEMA_VERSION } from "#outer/roots/task-seat-birth-admission"
import { JournalKinds, type JournalKind } from "#outer/journal/registry"
import {
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import {
  SqliteTransactionContext,
  type SqliteTransactionState,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  FleetFactRepository,
  type FleetFactRepositoryApi,
} from "#outer/fleet/fact-repository"
import {
  type CurrentTaskFleetSeatDecision,
  CurrentTaskFleetSeatResolverError,
  resolveCurrentTaskFleetSeatDecision,
} from "#outer/fleet/task-seat-authority"
import { journalSpaceScope } from "#outer/journal/entry"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { managedPolicyRevision } from "#outer/managed-policy/policy-revision"
import { makeTableReadCache } from "#outer/database/table-read-cache"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  fleetComputerRules,
  spaceFleetComputers,
} from "#outer/spaces/space-fleet-rules"
import {
  readCurrentSpaceRules,
  readMainBeneath,
  readRulesSpace,
  readSpaceRulesView,
  type SpaceRulesError,
  spaceRulesFailure,
  type SpaceRulesPin,
  type SpaceRulesRevision,
  type SpaceRulesView,
  storedSpaceRules,
} from "#outer/spaces/space-rules-read"
import { FLEET_SPACE_REPLICATION_RULE_SCHEMA_VERSION } from "@outer/gate/contracts/fleet-replication-law"
import {
  type FleetReplicaLawBeneath,
  FleetReplicaLawBeneathSchema,
} from "@outer/gate/contracts/fleet-replica-bootstrap"
import { outerFleetReplicaBootstraps } from "#outer/database/fleet-fact-schema"

function withSpaceJournalRules(
  rules: ReadonlyArray<FleetSpaceReplicationRule>,
  kinds: ReadonlyArray<JournalKind>,
): ReadonlyArray<FleetSpaceReplicationRule> {
  const spaceKinds = kinds.filter((kind) => kind.scope === "space")
  const holders = new Map<string, Array<FleetSpaceReplicationRule>>()
  const ruledFamilies = new Set<string>()
  const ruledFamily = (
    subject: string,
    kind: { readonly group: string; readonly recordSchemaVersion: string },
  ) => canonicalJson([subject, kind.group, kind.recordSchemaVersion])
  for (const rule of rules) {
    const subject = canonicalJson(rule.subject)
    ruledFamilies.add(
      ruledFamily(subject, {
        group: rule.recordFamily,
        recordSchemaVersion: rule.recordSchemaVersion,
      }),
    )
    if (rule.recordFamily === "seat")
      holders.set(subject, [...(holders.get(subject) ?? []), rule])
  }
  const derived = [...holders].flatMap(([subject, seatRules]) => {
    const first = seatRules.toSorted((left, right) =>
      left.ruleId < right.ruleId ? -1 : 1,
    )[0]
    if (first === undefined) return []
    const actions = (["author", "read"] as const).filter((action) =>
      seatRules.some((rule) => rule.actions.includes(action)),
    )
    return [
      ...spaceKinds.flatMap((kind) =>
        kind.recordSchemaVersions.map((recordSchemaVersion) => ({
          group: kind.group,
          recordSchemaVersion,
        })),
      ),
      {
        group: "task" as const,
        recordSchemaVersion: TASK_SEAT_RECORD_SCHEMA_VERSION,
      },
    ]
      .filter((kind) => !ruledFamilies.has(ruledFamily(subject, kind)))
      .map(
        (kind): FleetSpaceReplicationRule => ({
          schemaVersion: FLEET_SPACE_REPLICATION_RULE_SCHEMA_VERSION,
          ruleId: `${first.ruleId}:${kind.recordSchemaVersion}`,
          subject: first.subject,
          recordFamily: kind.group,
          recordSchemaVersion: kind.recordSchemaVersion,
          actions,
          assurance: first.assurance,
          retention: first.retention,
          expiresAt: seatRules.reduce(
            (latest, rule) =>
              rule.expiresAt > latest ? rule.expiresAt : latest,
            first.expiresAt,
          ),
        }),
      )
  })
  return [...rules, ...derived]
}

type LawKinds = ReadonlyArray<JournalKind> | null

function fleetReplication(read: LawRead, spaceId: string) {
  return Effect.gen(function* () {
    if (read.localComputerId === null) return []
    const space = yield* readRulesSpace(read.database, spaceId)
    const computers = yield* spaceFleetComputers({
      database: read.database,
      localComputerId: read.localComputerId,
      spaceId,
      owner: space.owner,
    }).pipe(
      Effect.mapError((cause) =>
        spaceRulesFailure(
          "storage_failed",
          `The computers holding Space ${spaceId} could not be read.`,
          cause,
        ),
      ),
    )
    return fleetComputerRules({ owner: space.owner, computers })
  })
}

function lawSectionRevision(
  database: SqliteGatewayDatabaseService,
  revision: SpaceRulesRevision,
) {
  return Effect.gen(function* () {
    const rows = yield* database.db
      .selectDistinct({
        revision: outerSpaceFolderVersions.rulesRevision,
        digest: outerSpaceFolderVersions.rulesDigest,
        text: outerSpaceFolderVersions.rulesText,
      })
      .from(outerSpaceFolderVersions)
      .where(
        and(
          eq(outerSpaceFolderVersions.folderId, revision.folderId),
          lte(outerSpaceFolderVersions.rulesRevision, revision.revision),
          isNotNull(outerSpaceFolderVersions.rulesDigest),
        ),
      )
      .orderBy(desc(outerSpaceFolderVersions.rulesRevision))
      .pipe(
        Effect.mapError((cause) =>
          spaceRulesFailure(
            "storage_failed",
            `The rules history of Space ${revision.spaceId} could not be read.`,
            cause,
          ),
        ),
      )
    let lawRevision = revision.revision
    let section: string | undefined
    for (const row of rows) {
      const rules = yield* storedSpaceRules(
        { ...revision, digest: row.digest, revision: row.revision ?? 0 },
        row.text,
      )
      const rowSection = canonicalJson(rules.law ?? {})
      if (section === undefined) section = rowSection
      else if (rowSection !== section) return lawRevision
      lawRevision = row.revision ?? 0
    }
    return section === undefined ? 0 : lawRevision
  })
}

function lawRecord(
  spaceId: string,
  revision: number,
  rules: Pick<SpaceRules, "law">,
  kinds: LawKinds,
  replication: ReadonlyArray<FleetSpaceReplicationRule>,
): SpaceLawRecord {
  const law = spaceLawOf(rules)
  return {
    spaceId,
    revision,
    inboundDelegation: law.inboundDelegation,
    membershipRequired: law.membershipRequired,
    visibilityCeiling: law.visibilityCeiling,
    replication:
      kinds === null || replication.length === 0
        ? replication
        : withSpaceJournalRules(replication, kinds),
  }
}

const decodeManagedLaw = Schema.decodeUnknownOption(
  Schema.Struct({ law: Schema.optional(SpaceLawRulesSchema) }),
)

function managedLaw(
  read: LawRead,
  spaceId: string,
  rules: Pick<SpaceRules, "law">,
) {
  return read.managed === null
    ? Effect.succeed(rules)
    : read.managed.forSpaceId(spaceId).pipe(
        Effect.map(({ policy }) => {
          if (policy === null) return rules
          const overlaid = managesSettingsFile(policy, "space.json")
            ? decodeManagedLaw(
                overlayManagedSettings({
                  file: "space.json",
                  value: { law: rules.law },
                  policy,
                }),
              ).pipe(Option.getOrElse(() => rules))
            : rules
          return policy.limits.inboundDelegation === undefined
            ? overlaid
            : {
                law: {
                  ...overlaid.law,
                  inboundDelegation: managedInboundDelegation(
                    policy,
                    spaceLawOf(overlaid).inboundDelegation,
                  ),
                },
              }
        }),
      )
}

const decodeLawBeneath = Schema.decodeUnknownEffect(
  Schema.fromJsonString(FleetReplicaLawBeneathSchema),
)

function carriedLawBeneath(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return database.db
    .select({ lawBeneathJson: outerFleetReplicaBootstraps.lawBeneathJson })
    .from(outerFleetReplicaBootstraps)
    .where(eq(outerFleetReplicaBootstraps.spaceId, spaceId))
    .orderBy(desc(outerFleetReplicaBootstraps.admittedAt))
    .limit(1)
    .get()
    .pipe(
      Effect.flatMap((row) =>
        row === undefined || row.lawBeneathJson === null
          ? Effect.succeed(null)
          : decodeLawBeneath(row.lawBeneathJson),
      ),
      Effect.mapError((cause) =>
        spaceRulesFailure(
          "storage_failed",
          `The law Space ${spaceId} stands on beneath its own could not be read.`,
          cause,
        ),
      ),
    )
}

function lawBeneathOfView(
  database: SqliteGatewayDatabaseService,
  view: SpaceRulesView,
) {
  return Effect.gen(function* () {
    if (view.beneath === null)
      return view.owner.kind === "context_identity"
        ? yield* carriedLawBeneath(database, view.spaceId)
        : null
    const main = yield* readSpaceRulesView({
      database,
      spaceId: view.beneath.spaceId,
      versionId: view.beneath.versionId,
      mainVersionId: null,
    })
    const lawBeneath: FleetReplicaLawBeneath = {
      lawRevision: yield* lawSectionRevision(database, view.beneath),
      ...(main.file.law === undefined ? {} : { law: main.file.law }),
    }
    return lawBeneath
  })
}

export function readSpaceLawBeneath(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return readCurrentSpaceRules(database, spaceId).pipe(
    Effect.flatMap((view) => lawBeneathOfView(database, view)),
    Effect.catchIf(
      (cause) => cause.code === "rules_missing",
      () => Effect.succeed(null),
    ),
  )
}

function lawOfView(input: LawRead & { readonly view: SpaceRulesView }) {
  return Effect.gen(function* () {
    const own = yield* lawSectionRevision(input.database, input.view.revision)
    if (input.view.beneath !== null)
      return lawRecord(
        input.view.spaceId,
        own + (yield* lawSectionRevision(input.database, input.view.beneath)),
        yield* managedLaw(input, input.view.spaceId, input.view.rules),
        input.kinds,
        yield* fleetReplication(input, input.view.spaceId),
      )
    const carried = yield* lawBeneathOfView(input.database, input.view)
    const law =
      carried === null
        ? input.view.rules.law
        : spaceLawLayeredOver(input.view.rules.law, carried.law)
    return lawRecord(
      input.view.spaceId,
      own + (carried?.lawRevision ?? 0),
      yield* managedLaw(
        input,
        input.view.spaceId,
        law === undefined ? {} : { law },
      ),
      input.kinds,
      yield* fleetReplication(input, input.view.spaceId),
    )
  })
}

function lawWithoutOwnRules(input: LawRead & { readonly spaceId: string }) {
  return Effect.gen(function* () {
    const space = yield* readRulesSpace(input.database, input.spaceId)
    const mainId = yield* readMainBeneath(
      input.database,
      space.owner,
      input.spaceId,
    )
    const main =
      mainId === null
        ? null
        : yield* readSpaceRulesView({
            database: input.database,
            spaceId: mainId,
            versionId: null,
            mainVersionId: null,
          }).pipe(
            Effect.catchIf(
              (cause) => cause.code === "rules_missing",
              () => Effect.succeed(null),
            ),
          )
    const replication = yield* fleetReplication(input, input.spaceId)
    if (main === null)
      return lawRecord(
        input.spaceId,
        0,
        yield* managedLaw(input, input.spaceId, {}),
        input.kinds,
        replication,
      )
    return lawRecord(
      input.spaceId,
      yield* lawSectionRevision(input.database, main.revision),
      yield* managedLaw(input, input.spaceId, main.file),
      input.kinds,
      replication,
    )
  })
}

type LawRead = {
  readonly database: SqliteGatewayDatabaseService
  readonly kinds: LawKinds
  readonly localComputerId: string | null
  readonly facts: Pick<
    FleetFactRepositoryApi,
    | "readSeatFactsFrom"
    | "resolveCurrentObjectProjection"
    | "resolveCurrentObjectFrontier"
  > | null
  readonly managed: Pick<
    Context.Service.Shape<typeof ManagedPolicy>,
    "forSpaceId"
  > | null
}

function taskSeatHeldHere(
  read: LawRead,
  input: { readonly taskId: string; readonly spaceId: string },
) {
  return Effect.gen(function* () {
    if (read.facts === null || read.localComputerId === null) return false
    const decision = yield* resolveCurrentTaskFleetSeatDecision(read.facts, {
      taskId: input.taskId,
      scope: journalSpaceScope(input.spaceId),
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      inspectLifecycle: true,
    }).pipe(Effect.option)
    return Option.exists(
      decision,
      (current) =>
        current.seat.holderComputer.computerId === read.localComputerId,
    )
  })
}

function currentLaw(read: LawRead, spaceId: string) {
  return readSpaceRulesView({
    database: read.database,
    spaceId,
    versionId: null,
    mainVersionId: undefined,
  }).pipe(
    Effect.map((view): SpaceRulesView | null => view),
    Effect.catchIf(
      (cause) => cause.code === "rules_missing",
      () => Effect.succeed(null),
    ),
    Effect.flatMap((view) =>
      view === null
        ? lawWithoutOwnRules({ ...read, spaceId })
        : lawOfView({ ...read, view }),
    ),
  )
}

function taskLaw(
  read: LawRead,
  task: {
    readonly spaceId: string
    readonly pin: SpaceRulesPin | undefined
    readonly standing: boolean
  },
) {
  return task.pin === undefined || task.standing
    ? currentLaw(read, task.spaceId)
    : readSpaceRulesView({
        database: read.database,
        spaceId: task.spaceId,
        versionId: task.pin.versionId,
        mainVersionId: task.pin.mainVersionId,
      }).pipe(Effect.flatMap((view) => lawOfView({ ...read, view })))
}

const pinnedLawsInWrite = new WeakMap<
  SqliteTransactionState,
  Map<string, SpaceLawRecord>
>()

function taskLawInWrite(read: LawRead, task: Parameters<typeof taskLaw>[1]) {
  return Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    const writing =
      task.pin !== undefined &&
      !task.standing &&
      Option.isSome(active) &&
      active.value.database === read.database.db &&
      active.value.readOnly !== true
        ? active.value
        : undefined
    if (writing === undefined) return yield* taskLaw(read, task)
    const key = canonicalJson([task.spaceId, task.pin])
    const held =
      pinnedLawsInWrite.get(writing) ?? new Map<string, SpaceLawRecord>()
    pinnedLawsInWrite.set(writing, held)
    const known = held.get(key)
    if (known !== undefined) return known
    const law = yield* taskLaw(read, task)
    held.set(key, law)
    return law
  })
}

type SpaceLawReaderApi = {
  readonly current: (
    spaceId: string,
  ) => Effect.Effect<SpaceLawRecord, SpaceRulesError>
  readonly forTask: (task: {
    readonly spaceId: string
    readonly pin: SpaceRulesPin | undefined
    readonly standing: boolean
  }) => Effect.Effect<SpaceLawRecord, SpaceRulesError>
  readonly forTaskId: (input: {
    readonly taskId: string
    readonly spaceId: string
  }) => Effect.Effect<SpaceLawRecord, SpaceRulesError>
}

const TaskLawPinSchema = Schema.fromJsonString(
  Schema.Struct({ rules: Schema.optional(TaskRulesPinSchema) }),
)

function spaceFolderHeld(read: LawRead, spaceId: string) {
  return read.database.db
    .select({ folderId: outerSpaceFolders.folderId })
    .from(outerSpaceFolders)
    .where(
      and(
        eq(outerSpaceFolders.spaceId, spaceId),
        eq(outerSpaceFolders.role, "space_folder"),
        eq(outerSpaceFolders.status, "active"),
      ),
    )
    .get()
    .pipe(
      Effect.map((row) => row !== undefined),
      Effect.mapError((cause) =>
        spaceRulesFailure(
          "storage_failed",
          `Space ${spaceId}'s folder could not be read.`,
          cause,
        ),
      ),
    )
}

function recordedTaskLaw(
  read: LawRead,
  input: {
    readonly taskId: string
    readonly spaceId: string
  },
) {
  return Effect.gen(function* () {
    const row = yield* read.database.db
      .select()
      .from(taskRows)
      .where(eq(taskRows.taskId, input.taskId))
      .get()
      .pipe(
        Effect.mapError((cause) =>
          spaceRulesFailure(
            "storage_failed",
            `Task ${input.taskId} could not be read.`,
            cause,
          ),
        ),
      )
    if (row === undefined) return yield* currentLaw(read, input.spaceId)
    const task = yield* Schema.decodeUnknownEffect(TaskLawPinSchema)(
      row.definitionJson,
    ).pipe(
      Effect.mapError((cause) =>
        spaceRulesFailure(
          "rules_invalid",
          `Task ${input.taskId} records no readable rules pin.`,
          cause,
        ),
      ),
    )
    const pin = task.rules
    return yield* taskLawInWrite(read, {
      spaceId: row.spaceId,
      pin,
      standing: row.standing,
    }).pipe(
      Effect.catchIf(
        (cause) =>
          cause.code === "rules_missing" && pin !== undefined && !row.standing,
        (cause) =>
          Effect.gen(function* () {
            if (pin === undefined) return yield* Effect.fail(cause)
            if (
              yield* taskSeatHeldHere(read, {
                taskId: input.taskId,
                spaceId: row.spaceId,
              })
            )
              return yield* Effect.fail(cause)
            if (!(yield* spaceFolderHeld(read, row.spaceId)))
              return yield* currentLaw(read, row.spaceId)
            const view = yield* readSpaceRulesView({
              database: read.database,
              spaceId: row.spaceId,
              versionId: pin.versionId,
              mainVersionId: undefined,
            })
            return yield* lawOfView({ ...read, view })
          }),
      ),
    )
  })
}

export function readTaskSpaceLaw(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly spaceId: string
  readonly localComputerId?: string
  readonly facts?: Pick<
    FleetFactRepositoryApi,
    | "readSeatFactsFrom"
    | "resolveCurrentObjectProjection"
    | "resolveCurrentObjectFrontier"
  >
}) {
  return Effect.serviceOption(ManagedPolicy).pipe(
    Effect.flatMap((managed) =>
      recordedTaskLaw(
        {
          database: input.database,
          kinds: null,
          localComputerId: input.localComputerId ?? null,
          facts: input.facts ?? null,
          managed: Option.getOrNull(managed),
        },
        input,
      ),
    ),
  )
}

const SPACE_LAWS_KEPT = 1_024

export const makeSpaceLawReader = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const { kinds } = yield* JournalKinds
  const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
  const localComputerId =
    localComputer._tag === "None"
      ? null
      : yield* localComputer.value.current().pipe(
          Effect.map((computer) => computer.computerId),
          Effect.orElseSucceed(() => null),
        )
  const facts = yield* Effect.serviceOption(FleetFactRepository)
  const managed = yield* Effect.serviceOption(ManagedPolicy)
  const read: LawRead = {
    database,
    kinds,
    localComputerId,
    facts: Option.getOrNull(facts),
    managed: Option.getOrNull(managed),
  }
  const laws = yield* makeTableReadCache<SpaceLawRecord>({
    database,
    size: SPACE_LAWS_KEPT,
  })
  return {
    current: (spaceId) =>
      laws.read(
        spaceId,
        String(managedPolicyRevision(database)),
        currentLaw(read, spaceId),
      ),
    forTask: (task) => taskLaw(read, task),
    forTaskId: (input) => recordedTaskLaw(read, input),
  } satisfies SpaceLawReaderApi
})

type SpaceRulesSeatResolverApi = {
  readonly resolve: (input: {
    readonly spaceId: string
    readonly at: string
  }) => Effect.Effect<
    CurrentTaskFleetSeatDecision,
    CurrentTaskFleetSeatResolverError
  >
}

export class SpaceRulesSeatResolver extends Context.Service<
  SpaceRulesSeatResolver,
  SpaceRulesSeatResolverApi
>()("@outer/distro/SpaceRulesSeatResolver") {}

export function resolveSpaceRulesSeat(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly facts: Pick<
    FleetFactRepositoryApi,
    | "readSeatFactsFrom"
    | "resolveCurrentObjectProjection"
    | "resolveCurrentObjectFrontier"
  >
  readonly spaceId: string
  readonly at: string
}) {
  return withSqliteTransaction(
    Effect.gen(function* () {
      const folderPath = yield* input.database.db
        .select({ folderId: outerSpaceFolders.folderId })
        .from(outerSpaceFolders)
        .where(
          and(
            eq(outerSpaceFolders.spaceId, input.spaceId),
            eq(outerSpaceFolders.role, "space_folder"),
            eq(outerSpaceFolders.status, "active"),
          ),
        )
        .get()
        .pipe(
          Effect.mapError(
            (cause) =>
              new CurrentTaskFleetSeatResolverError({
                code: "seat_absent",
                message: `The folder of Space ${input.spaceId} could not be read.`,
                cause,
              }),
          ),
        )
      if (folderPath === undefined)
        return yield* new CurrentTaskFleetSeatResolverError({
          code: "seat_absent",
          message: `Space ${input.spaceId} has no folder, so no rules seat.`,
        })
      return yield* resolveCurrentTaskFleetSeatDecision(input.facts, {
        taskId: folderPath.folderId,
        objectFamily: "folder",
        scope: journalSpaceScope(input.spaceId),
        at: input.at,
        inspectLifecycle: true,
      })
    }),
    input.database,
  )
}

export const spaceRulesSeatResolverLayer = Layer.effect(
  SpaceRulesSeatResolver,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const facts = yield* FleetFactRepository
    return SpaceRulesSeatResolver.of({
      resolve: (input) => resolveSpaceRulesSeat({ database, facts, ...input }),
    })
  }),
)
