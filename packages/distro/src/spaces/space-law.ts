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
import { and, desc, eq, isNotNull, lte } from "drizzle-orm"
import { type Context, Effect, Option, Schema } from "effect"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { outerSpaceFolderVersions } from "#outer/database/space-folder-schema"
import { ManagedPolicy } from "#outer/managed-policy/managed-policy"
import { managedPolicyRevision } from "#outer/managed-policy/policy-revision"
import { makeTableReadCache } from "#outer/database/table-read-cache"
import {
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
): SpaceLawRecord {
  const law = spaceLawOf(rules)
  return {
    spaceId,
    revision,
    inboundDelegation: law.inboundDelegation,
    membershipRequired: law.membershipRequired,
    visibilityCeiling: law.visibilityCeiling,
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

function lawBeneathOfView(
  database: SqliteGatewayDatabaseService,
  view: SpaceRulesView,
) {
  return Effect.gen(function* () {
    if (view.beneath === null) return null
    const main = yield* readSpaceRulesView({
      database,
      spaceId: view.beneath.spaceId,
      versionId: view.beneath.versionId,
      mainVersionId: null,
    })
    return {
      lawRevision: yield* lawSectionRevision(database, view.beneath),
      law: main.file.law,
    }
  })
}

function lawOfView(input: LawRead & { readonly view: SpaceRulesView }) {
  return Effect.gen(function* () {
    const own = yield* lawSectionRevision(input.database, input.view.revision)
    if (input.view.beneath !== null)
      return lawRecord(
        input.view.spaceId,
        own + (yield* lawSectionRevision(input.database, input.view.beneath)),
        yield* managedLaw(input, input.view.spaceId, input.view.rules),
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
    if (main === null)
      return lawRecord(
        input.spaceId,
        0,
        yield* managedLaw(input, input.spaceId, {}),
      )
    return lawRecord(
      input.spaceId,
      yield* lawSectionRevision(input.database, main.revision),
      yield* managedLaw(input, input.spaceId, main.file),
    )
  })
}

type LawRead = {
  readonly database: SqliteGatewayDatabaseService
  readonly managed: Pick<
    Context.Service.Shape<typeof ManagedPolicy>,
    "forSpaceId"
  > | null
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
  return currentLaw(read, task.spaceId)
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

function recordedTaskLaw(
  read: LawRead,
  input: {
    readonly taskId: string
    readonly spaceId: string
  },
) {
  return Effect.gen(function* () {
    const row = yield* read.database.db
      .select({ spaceId: taskRows.spaceId })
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
    return yield* currentLaw(read, row?.spaceId ?? input.spaceId)
  })
}

export function readTaskSpaceLaw(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly taskId: string
  readonly spaceId: string
}) {
  return Effect.serviceOption(ManagedPolicy).pipe(
    Effect.flatMap((managed) =>
      recordedTaskLaw(
        {
          database: input.database,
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
  const managed = yield* Effect.serviceOption(ManagedPolicy)
  const read: LawRead = {
    database,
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
