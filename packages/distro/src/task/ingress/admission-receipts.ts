import { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"
import { taskRows } from "#outer/execution-core/task-row-schema"
import {
  AdmissionReceiptRefSchema,
  AdmissionReceiptSchema,
  AuthoringAddressRefSchema,
  AuthoringAddressSchema,
  type AdmissionReceipt,
  type AdmissionReceiptRef,
  type AuthoringAddress,
  type AuthoringAddressRef,
} from "@outer/gate/contracts/space-thread"
import { TaskRefSchema } from "@outer/gate/contracts/task-refs"
import { TaskEvidenceRefSchema } from "@outer/gate/contracts/task"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { asc, eq } from "drizzle-orm"
import { Cause, Context, Effect, Layer, Schema } from "effect"
import {
  outerAdmissionReceiptBoundaryRefs,
  outerAdmissionReceipts,
  outerAuthoringAddressEvidenceRefs,
  outerAuthoringAddresses,
} from "#outer/database/authoring-admission-schema"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  AUTHORING_ADDRESS_RECORDED,
  authoringAddressRecordedKind,
  authoringAddressRows,
  ownerColumns,
} from "#outer/task/ingress/authoring-address-kind"
import { Journal } from "#outer/journal/journal-service"
import { SpaceRepository } from "#outer/spaces/space-repository"

const ADMISSION_WRITE_PLAN_SCHEMA_VERSION = "admission-write-plan.v1" as const

const AdmissionConsequencePlanSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("none") }),
  Schema.Struct({
    kind: Schema.Literal("dedicated_root"),
    sourceRootRef: TaskRefSchema,
    sourceTaskRef: TaskRefSchema,
    sourceEvidenceRef: TaskEvidenceRefSchema,
    dedicatedRootRef: TaskRefSchema,
    dedicatedInitialTaskRef: TaskRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task_continuation"),
    rootRef: TaskRefSchema,
    taskDisposition: Schema.Struct({
      kind: Schema.Literal("created_related"),
      taskRef: TaskRefSchema,
    }),
  }),
])
type AdmissionConsequencePlan = Schema.Schema.Type<
  typeof AdmissionConsequencePlanSchema
>

const AdmissionWritePlanSchema = Schema.Struct({
  schemaVersion: Schema.Literal(ADMISSION_WRITE_PLAN_SCHEMA_VERSION),
  idempotencyKey: Schema.Trim.check(Schema.isMinLength(1)),
  semanticFingerprint: Schema.Trim.check(Schema.isMinLength(1)),
  authoringAddressWrites: Schema.Array(AuthoringAddressSchema),
  receiptWrite: AdmissionReceiptSchema,
  consequence: AdmissionConsequencePlanSchema,
}).check(
  Schema.makeFilter((plan) =>
    plan.idempotencyKey === plan.receiptWrite.idempotencyKey &&
    plan.semanticFingerprint === plan.receiptWrite.semanticFingerprint
      ? undefined
      : "An admission plan and its immutable receipt must share one idempotency key and semantic fingerprint.",
  ),
)
type AdmissionWritePlan = Schema.Schema.Type<typeof AdmissionWritePlanSchema>

export class AdmissionReceiptPlanError extends Schema.TaggedError<AdmissionReceiptPlanError>()(
  "AdmissionReceiptPlanError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

const strictOptions = { onExcessProperty: "error" } as const
const decodePlan = Schema.decodeUnknownSync(
  AdmissionWritePlanSchema,
  strictOptions,
)

function consequenceOf(receipt: AdmissionReceipt): Effect.Effect<
  {
    readonly authoringAddressWrites: ReadonlyArray<AuthoringAddress>
    readonly consequence: AdmissionConsequencePlan
  },
  AdmissionReceiptPlanError
> {
  const outcome = receipt.outcome
  switch (outcome.kind) {
    case "dedicated_root":
      return Effect.succeed({
        authoringAddressWrites: [outcome.sourceAddress],
        consequence: {
          kind: outcome.kind,
          sourceRootRef: outcome.sourceAddress.rootRef,
          sourceTaskRef: outcome.sourceTaskRef,
          sourceEvidenceRef: outcome.sourceEvidenceRef,
          dedicatedRootRef: outcome.dedicatedRootRef,
          dedicatedInitialTaskRef: outcome.dedicatedInitialTaskRef,
        },
      })
    case "task_continuation":
      return Effect.succeed({
        authoringAddressWrites: [outcome.authoringAddress],
        consequence: {
          kind: outcome.kind,
          rootRef: outcome.rootRef,
          taskDisposition: outcome.taskDisposition,
        },
      })
    case "refused":
      return Effect.succeed({
        authoringAddressWrites: [],
        consequence: { kind: "none" },
      })
  }
  return outcome satisfies never
}

export function planAdmissionReceipt(
  candidate: unknown,
): Effect.Effect<AdmissionWritePlan, AdmissionReceiptPlanError> {
  return Effect.gen(function* () {
    const receipt = yield* Schema.decodeUnknownEffect(AdmissionReceiptSchema)(
      candidate,
      strictOptions,
    ).pipe(
      Effect.mapError(
        (cause) =>
          new AdmissionReceiptPlanError({
            message: "The admission receipt does not match the Gate contract.",
            cause,
          }),
      ),
    )
    const { authoringAddressWrites, consequence } =
      yield* consequenceOf(receipt)
    return decodePlan({
      schemaVersion: ADMISSION_WRITE_PLAN_SCHEMA_VERSION,
      idempotencyKey: receipt.idempotencyKey,
      semanticFingerprint: receipt.semanticFingerprint,
      authoringAddressWrites,
      receiptWrite: receipt,
      consequence,
    })
  })
}

function canonicalAdmissionWritePlan(plan: AdmissionWritePlan) {
  return canonicalJson(plan)
}

const AdmissionReceiptStageResultSchema = Schema.Struct({
  kind: Schema.Literals(["staged", "replay"]),
  plan: AdmissionWritePlanSchema,
})
type AdmissionReceiptStageResult = Schema.Schema.Type<
  typeof AdmissionReceiptStageResultSchema
>

export class AdmissionReceiptRepositoryError extends Schema.TaggedError<AdmissionReceiptRepositoryError>()(
  "AdmissionReceiptRepositoryError",
  {
    code: Schema.Literals([
      "contract_refused",
      "idempotency_conflict",
      "immutable_conflict",
      "storage_failed",
    ]),
    message: Schema.String,
    idempotencyKey: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export class AdmissionReceiptStorageError extends Schema.TaggedError<AdmissionReceiptStorageError>()(
  "AdmissionReceiptStorageError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

type AdmissionReceiptStorageFailure =
  | AdmissionReceiptStorageError
  | AdmissionReceiptRepositoryError

function storageFailure(operation: string) {
  return <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, AdmissionReceiptStorageFailure, R> =>
    effect.pipe(
      Effect.mapError((cause) =>
        cause instanceof AdmissionReceiptRepositoryError ||
        cause instanceof AdmissionReceiptStorageError
          ? cause
          : new AdmissionReceiptStorageError({ operation, cause }),
      ),
    )
}

type AdmissionReceiptRepositoryApi = {
  readonly stage: (
    plan: AdmissionWritePlan,
  ) => Effect.Effect<
    AdmissionReceiptStageResult,
    AdmissionReceiptRepositoryError
  >
  readonly stageAuthoringAddress: (
    address: AuthoringAddress,
  ) => Effect.Effect<void, AdmissionReceiptRepositoryError>
  readonly loadAuthoringAddress: (
    addressRef: AuthoringAddressRef,
  ) => Effect.Effect<AuthoringAddress | null, AdmissionReceiptRepositoryError>
  readonly loadAdmissionReceipt: (
    receiptRef: AdmissionReceiptRef,
  ) => Effect.Effect<AdmissionReceipt | null, AdmissionReceiptRepositoryError>
  readonly loadByIdempotencyKey: (
    idempotencyKey: string,
  ) => Effect.Effect<AdmissionWritePlan | null, AdmissionReceiptRepositoryError>
}

export class AdmissionReceiptRepository extends Context.Service<
  AdmissionReceiptRepository,
  AdmissionReceiptRepositoryApi
>()("@outer/distro/AdmissionReceiptRepository") {}

/**
 * The physical implementation must make `insertIfAbsent` one SQLite
 * transaction participant. It may persist address and receipt rows only; the
 * consequence portion of the plan remains data for MOD-110.
 */
type AdmissionReceiptAtomicStorage = {
  readonly insertIfAbsent: (
    plan: AdmissionWritePlan,
  ) => Effect.Effect<
    | { readonly kind: "inserted" }
    | { readonly kind: "existing"; readonly plan: AdmissionWritePlan },
    AdmissionReceiptStorageFailure
  >
  readonly insertAuthoringAddress: (
    address: AuthoringAddress,
  ) => Effect.Effect<void, AdmissionReceiptStorageFailure>
  readonly loadAuthoringAddress: (
    addressRef: AuthoringAddressRef,
  ) => Effect.Effect<AuthoringAddress | null, AdmissionReceiptStorageFailure>
  readonly loadAdmissionReceipt: (
    receiptRef: AdmissionReceiptRef,
  ) => Effect.Effect<AdmissionReceipt | null, AdmissionReceiptStorageFailure>
  readonly loadByIdempotencyKey: (
    idempotencyKey: string,
  ) => Effect.Effect<AdmissionWritePlan | null, AdmissionReceiptStorageFailure>
}

const decodeAuthoringAddressRef = Schema.decodeUnknownSync(
  AuthoringAddressRefSchema,
  strictOptions,
)
const decodeAdmissionReceiptRef = Schema.decodeUnknownSync(
  AdmissionReceiptRefSchema,
  strictOptions,
)
const decodeAuthoringAddress = Schema.decodeUnknownSync(
  AuthoringAddressSchema,
  strictOptions,
)
const decodeAdmissionReceipt = Schema.decodeUnknownSync(
  AdmissionReceiptSchema,
  strictOptions,
)

function repositoryError(input: {
  readonly code: AdmissionReceiptRepositoryError["code"]
  readonly message: string
  readonly idempotencyKey?: string
  readonly cause?: unknown
}) {
  return new AdmissionReceiptRepositoryError(input)
}

function contractBoundary<I, A>(
  value: I,
  decode: (value: I) => A,
  label: string,
) {
  return Effect.try({
    try: () => decode(value),
    catch: (cause) =>
      repositoryError({
        code: "contract_refused",
        message: `${label} does not match the Gate contract.`,
        cause,
      }),
  })
}

function storageBoundary<A>(
  operation: string,
  effect: Effect.Effect<A, AdmissionReceiptStorageFailure>,
) {
  return effect.pipe(
    Effect.mapError((cause) =>
      cause instanceof AdmissionReceiptRepositoryError
        ? cause
        : repositoryError({
            code: "storage_failed",
            message: `Admission receipt ${operation} failed.`,
            cause,
          }),
    ),
  )
}

function makeAdmissionReceiptRepository(
  storage: AdmissionReceiptAtomicStorage,
): AdmissionReceiptRepositoryApi {
  const loadByIdempotencyKey: AdmissionReceiptRepositoryApi["loadByIdempotencyKey"] =
    (idempotencyKey) =>
      idempotencyKey.trim().length === 0
        ? Effect.fail(
            repositoryError({
              code: "contract_refused",
              message: "An idempotency key must not be empty.",
            }),
          )
        : storageBoundary(
            "idempotency lookup",
            storage.loadByIdempotencyKey(idempotencyKey),
          )

  return {
    stage: (candidate) =>
      Effect.gen(function* () {
        const plan = yield* contractBoundary(
          candidate,
          decodePlan,
          "Admission write plan",
        )
        const result = yield* storageBoundary(
          "atomic stage",
          storage.insertIfAbsent(plan),
        )
        if (result.kind === "inserted") {
          return { kind: "staged" as const, plan }
        }
        if (
          result.plan.semanticFingerprint !== plan.semanticFingerprint ||
          result.plan.receiptWrite.semanticFingerprint !==
            plan.receiptWrite.semanticFingerprint
        ) {
          return yield* Effect.fail(
            repositoryError({
              code: "idempotency_conflict",
              message:
                "The idempotency key already names different semantic input.",
              idempotencyKey: plan.idempotencyKey,
            }),
          )
        }
        if (
          canonicalAdmissionWritePlan(result.plan) !==
          canonicalAdmissionWritePlan(plan)
        ) {
          return yield* Effect.fail(
            repositoryError({
              code: "immutable_conflict",
              message:
                "Replay matched the semantic fingerprint but changed immutable address or receipt facts.",
              idempotencyKey: plan.idempotencyKey,
            }),
          )
        }
        return { kind: "replay" as const, plan: result.plan }
      }),
    stageAuthoringAddress: (candidate) =>
      contractBoundary(
        candidate,
        decodeAuthoringAddress,
        "Authoring address",
      ).pipe(
        Effect.flatMap((address) =>
          storageBoundary(
            "authoring-address stage",
            storage.insertAuthoringAddress(address),
          ),
        ),
      ),
    loadAuthoringAddress: (candidate) =>
      contractBoundary(
        candidate,
        decodeAuthoringAddressRef,
        "Authoring-address reference",
      ).pipe(
        Effect.flatMap((addressRef) =>
          storageBoundary(
            "authoring-address lookup",
            storage.loadAuthoringAddress(addressRef),
          ),
        ),
      ),
    loadAdmissionReceipt: (candidate) =>
      contractBoundary(
        candidate,
        decodeAdmissionReceiptRef,
        "Admission-receipt reference",
      ).pipe(
        Effect.flatMap((receiptRef) =>
          storageBoundary(
            "admission-receipt lookup",
            storage.loadAdmissionReceipt(receiptRef),
          ),
        ),
      ),
    loadByIdempotencyKey,
  }
}

function ownerRef(kind: string, id: string) {
  return kind === "context_identity"
    ? ({ kind, contextIdentityId: id } as const)
    : ({ kind: "collective", collectiveContextId: id } as const)
}

function mountColumns(sourceScope: AdmissionReceipt["sourceScope"]) {
  if (sourceScope.kind === "root") {
    return {
      sourceSpaceId: null,
      sourceTreeOwnerKind: null,
      sourceTreeOwnerId: null,
      sourceMountId: null,
      sourceMountRevision: null,
      sourceRootId: sourceScope.rootRef.taskId,
    }
  }
  const treeOwner =
    sourceScope.kind === "main"
      ? sourceScope.rootRef.treeOwner
      : sourceScope.sourceMountRef.treeOwner
  const mount =
    sourceScope.kind === "main"
      ? sourceScope.rootRef.rootMountRef
      : sourceScope.sourceMountRef
  const space =
    sourceScope.kind === "main"
      ? sourceScope.rootRef.rootSpaceRef
      : sourceScope.space
  const owner = ownerColumns(treeOwner)
  return {
    sourceSpaceId: space.spaceId,
    sourceTreeOwnerKind: owner.kind,
    sourceTreeOwnerId: owner.id,
    sourceMountId: mount.mountId,
    sourceMountRevision: mount.revision,
    sourceRootId: null,
  }
}

function sourceScopeFromRow(row: typeof outerAdmissionReceipts.$inferSelect) {
  if (row.sourceKind === "root") {
    return {
      kind: "root" as const,
      rootRef: {
        kind: "task" as const,
        taskId: row.sourceRootId!,
      },
    }
  }
  const treeOwner = ownerRef(row.sourceTreeOwnerKind!, row.sourceTreeOwnerId!)
  const mountRef = {
    kind: "space_mount" as const,
    treeOwner,
    mountId: row.sourceMountId!,
    revision: row.sourceMountRevision!,
  }
  return row.sourceKind === "main"
    ? {
        kind: "main" as const,
        rootRef: {
          kind: "personal_root" as const,
          treeOwner,
          rootSpaceRef: { spaceId: row.sourceSpaceId! },
          rootMountRef: mountRef,
        },
      }
    : {
        kind: "space" as const,
        space: { spaceId: row.sourceSpaceId! },
        sourceMountRef: mountRef,
      }
}

function receiptValues(receipt: AdmissionReceipt) {
  const source = mountColumns(receipt.sourceScope)
  const lineage =
    receipt.lineage.kind === "original"
      ? {
          lineageKind: receipt.lineage.kind,
          predecessorReceiptId: null,
          expectedPredecessorFingerprint: null,
          correctionRef: null,
        }
      : {
          lineageKind: receipt.lineage.kind,
          predecessorReceiptId: receipt.lineage.predecessorReceiptRef.receiptId,
          expectedPredecessorFingerprint:
            receipt.lineage.expectedPredecessorFingerprint,
          correctionRef: receipt.lineage.correctionRef,
        }
  const emptyAccepted = {
    placementKind: null,
    placementSpaceId: null,
    deliveryKind: null,
    cadenceRef: null,
    authoringAddressId: null,
    rootId: null,
    taskId: null,
    sourceAddressId: null,
    sourceTaskId: null,
    sourceEvidenceKind: null,
    sourceEvidenceTaskId: null,
    sourceEvidenceId: null,
    sourceEvidenceContentAddress: null,
    dedicatedRootId: null,
    dedicatedTaskId: null,
    taskDispositionKind: null,
    taskDispositionTaskId: null,
    refusalCode: null,
    refusalReason: null,
  }
  const outcome = receipt.outcome
  let outcomeColumns: Partial<typeof outerAdmissionReceipts.$inferInsert> =
    emptyAccepted
  if (
    outcome.kind === "task_continuation" ||
    outcome.kind === "dedicated_root"
  ) {
    const placement = {
      placementKind: outcome.placementBasis.kind,
      placementSpaceId: outcome.placementBasis.space.spaceId,
    }
    const delivery =
      outcome.deliveryPolicy.kind === "immediate"
        ? { deliveryKind: outcome.deliveryPolicy.kind, cadenceRef: null }
        : {
            deliveryKind: outcome.deliveryPolicy.kind,
            cadenceRef: outcome.deliveryPolicy.cadenceRef,
          }
    outcomeColumns = { ...emptyAccepted, ...placement, ...delivery }
    if (outcome.kind === "task_continuation") {
      outcomeColumns = {
        ...outcomeColumns,
        authoringAddressId:
          outcome.authoringAddress.addressRef.authoringAddressId,
        rootId: outcome.rootRef.taskId,
        taskId: outcome.taskDisposition.taskRef.taskId,
        taskDispositionKind: outcome.taskDisposition.kind,
        taskDispositionTaskId: outcome.taskDisposition.taskRef.taskId,
      }
    } else {
      outcomeColumns = {
        ...outcomeColumns,
        sourceAddressId: outcome.sourceAddress.addressRef.authoringAddressId,
        sourceTaskId: outcome.sourceTaskRef.taskId,
        sourceEvidenceKind: outcome.sourceEvidenceRef.kind,
        sourceEvidenceTaskId: outcome.sourceEvidenceRef.taskId,
        sourceEvidenceId: outcome.sourceEvidenceRef.evidenceId,
        sourceEvidenceContentAddress:
          "contentAddress" in outcome.sourceEvidenceRef
            ? (outcome.sourceEvidenceRef.contentAddress ?? null)
            : null,
        dedicatedRootId: outcome.dedicatedRootRef.taskId,
        dedicatedTaskId: outcome.dedicatedInitialTaskRef.taskId,
      }
    }
  } else {
    outcomeColumns = {
      ...emptyAccepted,
      refusalCode: outcome.code,
      refusalReason: outcome.reason,
    }
  }
  return {
    receiptId: receipt.receiptRef.receiptId,
    schemaVersion: receipt.schemaVersion,
    ingressId: receipt.ingressId,
    idempotencyKey: receipt.idempotencyKey,
    semanticFingerprint: receipt.semanticFingerprint,
    sourceKind: receipt.sourceScope.kind,
    ...source,
    ...lineage,
    outcomeKind: outcome.kind,
    ...outcomeColumns,
    decidedAt: receipt.decidedAt,
  }
}

function boundaryRows(receipt: AdmissionReceipt) {
  const outcome = receipt.outcome
  if (outcome.kind === "refused") {
    return []
  }
  const families = [
    ["attempt", outcome.boundaryRefs.attemptRefs],
    ["disclosure", outcome.boundaryRefs.disclosureRefs],
  ] as const
  return families.flatMap(([family, refs]) =>
    refs.map((boundaryRef, ordinal) => ({
      receiptId: receipt.receiptRef.receiptId,
      family,
      ordinal,
      boundaryRef,
    })),
  )
}

function acceptedPolicy(row: typeof outerAdmissionReceipts.$inferSelect) {
  const placementBasis = {
    kind: "addressed" as const,
    space: { spaceId: row.placementSpaceId! },
  }
  const deliveryPolicy =
    row.deliveryKind === "immediate"
      ? ({ kind: "immediate" } as const)
      : ({ kind: "scheduled", cadenceRef: row.cadenceRef! } as const)
  return { placementBasis, deliveryPolicy }
}

function placedIn(receipt: AdmissionReceipt) {
  return receipt.outcome.kind === "task_continuation" ||
    receipt.outcome.kind === "dedicated_root"
    ? receipt.outcome.placementBasis.space.spaceId
    : null
}

function makeDrizzleAdmissionReceiptAtomicStorage(
  database: SqliteGatewayDatabaseService,
  recordAddresses: (
    addresses: ReadonlyArray<AuthoringAddress>,
    spaceId: string | null,
  ) => Effect.Effect<void>,
): AdmissionReceiptAtomicStorage {
  const db = database.db

  const loadAuthoringAddress = (ref: AuthoringAddressRef) =>
    Effect.gen(function* () {
      const row = yield* db
        .select()
        .from(outerAuthoringAddresses)
        .where(
          eq(
            outerAuthoringAddresses.authoringAddressId,
            ref.authoringAddressId,
          ),
        )
        .get()
      if (!row) return null
      const evidenceRows = yield* db
        .select()
        .from(outerAuthoringAddressEvidenceRefs)
        .where(
          eq(
            outerAuthoringAddressEvidenceRefs.authoringAddressId,
            row.authoringAddressId,
          ),
        )
        .orderBy(asc(outerAuthoringAddressEvidenceRefs.ordinal))
        .all()
      const viewer = ownerRef(row.viewerKind, row.viewerId)
      const sourceScope = {
        kind: "root" as const,
        rootRef: {
          kind: "task" as const,
          taskId: row.sourceRootId ?? "",
        },
      }
      return decodeAuthoringAddress({
        schemaVersion: row.schemaVersion,
        addressRef: {
          kind: "authoring_address",
          authoringAddressId: row.authoringAddressId,
        },
        viewer,
        sourceScope,
        rootRef: { kind: "task", taskId: row.rootId },
        taskRef: { kind: "task", taskId: row.taskId },
        turnId: row.turnId,
        commissionEvidenceRefs: evidenceRows.map((evidence) => ({
          kind: evidence.evidenceKind,
          taskId: evidence.taskId,
          evidenceId: evidence.evidenceId,
          ...(evidence.contentAddress
            ? { contentAddress: evidence.contentAddress }
            : {}),
        })),
        returnPolicy: row.returnPolicy,
        createdAt: row.createdAt,
      })
    })

  const loadReceiptRow = (receiptId: string) =>
    db
      .select()
      .from(outerAdmissionReceipts)
      .where(eq(outerAdmissionReceipts.receiptId, receiptId))
      .get()

  const receiptFromRow = (row: typeof outerAdmissionReceipts.$inferSelect) =>
    Effect.gen(function* () {
      const boundaryRows = yield* db
        .select()
        .from(outerAdmissionReceiptBoundaryRefs)
        .where(eq(outerAdmissionReceiptBoundaryRefs.receiptId, row.receiptId))
        .orderBy(
          asc(outerAdmissionReceiptBoundaryRefs.family),
          asc(outerAdmissionReceiptBoundaryRefs.ordinal),
        )
        .all()
      const refs = (family: string) =>
        boundaryRows
          .filter((candidate) => candidate.family === family)
          .map((candidate) => candidate.boundaryRef)
      const boundaryRefs = {
        attemptRefs: refs("attempt"),
        disclosureRefs: refs("disclosure"),
      }
      const sourceScope = sourceScopeFromRow(row)
      const lineage =
        row.lineageKind === "original"
          ? ({ kind: "original" } as const)
          : ({
              kind: "successor",
              predecessorReceiptRef: {
                kind: "admission_receipt",
                receiptId: row.predecessorReceiptId!,
              },
              expectedPredecessorFingerprint:
                row.expectedPredecessorFingerprint!,
              correctionRef: row.correctionRef!,
            } as const)
      const outcome = yield* Effect.gen(function* () {
        if (row.outcomeKind === "refused") {
          return {
            kind: row.outcomeKind,
            code: row.refusalCode,
            reason: row.refusalReason,
          }
        }
        const policy = acceptedPolicy(row)
        if (row.outcomeKind === "dedicated_root") {
          const sourceAddress = yield* loadAuthoringAddress(
            decodeAuthoringAddressRef({
              kind: "authoring_address",
              authoringAddressId: row.sourceAddressId!,
            }),
          )
          return {
            kind: row.outcomeKind,
            ...policy,
            boundaryRefs,
            sourceAddress,
            sourceTaskRef: { kind: "task", taskId: row.sourceTaskId },
            dedicatedRootRef: {
              kind: "task",
              taskId: row.dedicatedRootId,
            },
            dedicatedInitialTaskRef: {
              kind: "task",
              taskId: row.dedicatedTaskId,
            },
            sourceEvidenceRef: {
              kind: row.sourceEvidenceKind,
              taskId: row.sourceEvidenceTaskId,
              evidenceId: row.sourceEvidenceId,
              ...(row.sourceEvidenceContentAddress
                ? { contentAddress: row.sourceEvidenceContentAddress }
                : {}),
            },
          }
        } else {
          const authoringAddress = yield* loadAuthoringAddress(
            decodeAuthoringAddressRef({
              kind: "authoring_address",
              authoringAddressId: row.authoringAddressId!,
            }),
          )
          const common = {
            kind: row.outcomeKind,
            ...policy,
            boundaryRefs,
            authoringAddress,
            rootRef: { kind: "task", taskId: row.rootId },
          }
          return {
            ...common,
            taskDisposition: {
              kind: row.taskDispositionKind,
              taskRef: {
                kind: "task",
                taskId: row.taskDispositionTaskId,
              },
            },
          }
        }
      })
      return decodeAdmissionReceipt({
        schemaVersion: row.schemaVersion,
        receiptRef: { kind: "admission_receipt", receiptId: row.receiptId },
        ingressId: row.ingressId,
        idempotencyKey: row.idempotencyKey,
        semanticFingerprint: row.semanticFingerprint,
        sourceScope,
        lineage,
        outcome,
        decidedAt: row.decidedAt,
      })
    })

  const loadAdmissionReceipt = (ref: AdmissionReceiptRef) =>
    Effect.gen(function* () {
      const row = yield* loadReceiptRow(ref.receiptId)
      return row ? yield* receiptFromRow(row) : null
    })

  const loadByIdempotencyKey = (idempotencyKey: string) =>
    Effect.gen(function* () {
      const row = yield* db
        .select()
        .from(outerAdmissionReceipts)
        .where(eq(outerAdmissionReceipts.idempotencyKey, idempotencyKey))
        .get()
      if (!row) return null
      return yield* planAdmissionReceipt(yield* receiptFromRow(row))
    })

  const writeAuthoringAddress = (
    address: AuthoringAddress,
    idempotencyKey: string,
  ) =>
    Effect.gen(function* () {
      const retained = yield* loadAuthoringAddress(address.addressRef)
      if (retained) {
        if (canonicalJson(retained) !== canonicalJson(address))
          yield* Effect.fail(
            repositoryError({
              code: "immutable_conflict",
              message:
                "The authoring address already exists with different immutable facts.",
              idempotencyKey,
            }),
          )
        return
      }
      const rows = authoringAddressRows(address)
      yield* db.insert(outerAuthoringAddresses).values(rows.address)
      yield* db.insert(outerAuthoringAddressEvidenceRefs).values(rows.evidence)
    })

  const insertIfAbsent = (plan: AdmissionWritePlan) =>
    withSqliteTransaction(
      Effect.gen(function* () {
        const existing = yield* loadByIdempotencyKey(plan.idempotencyKey)
        if (existing) return { kind: "existing" as const, plan: existing }

        for (const address of plan.authoringAddressWrites)
          yield* writeAuthoringAddress(address, plan.idempotencyKey)
        const spaceId = placedIn(plan.receiptWrite)
        if (spaceId !== null && plan.authoringAddressWrites.length > 0)
          yield* afterSqliteTransactionCommit(
            recordAddresses(plan.authoringAddressWrites, spaceId),
            database,
            `authoring-addresses:${plan.idempotencyKey}`,
          )
        yield* db
          .insert(outerAdmissionReceipts)
          .values(receiptValues(plan.receiptWrite))
        const boundaries = boundaryRows(plan.receiptWrite)
        if (boundaries.length > 0) {
          yield* db.insert(outerAdmissionReceiptBoundaryRefs).values(boundaries)
        }
        return { kind: "inserted" as const }
      }),
      database,
    )

  return {
    insertIfAbsent: (plan) =>
      insertIfAbsent(plan).pipe(storageFailure("atomic stage")),
    insertAuthoringAddress: (address) =>
      withSqliteTransaction(
        Effect.gen(function* () {
          yield* writeAuthoringAddress(
            address,
            address.addressRef.authoringAddressId,
          )
          yield* afterSqliteTransactionCommit(
            recordAddresses([address], null),
            database,
            `authoring-address:${address.addressRef.authoringAddressId}`,
          )
        }),
        database,
      ).pipe(storageFailure("authoring-address stage")),
    loadAuthoringAddress: (ref) =>
      loadAuthoringAddress(ref).pipe(
        storageFailure("authoring-address lookup"),
      ),
    loadAdmissionReceipt: (ref) =>
      loadAdmissionReceipt(ref).pipe(
        storageFailure("admission-receipt lookup"),
      ),
    loadByIdempotencyKey: (idempotencyKey) =>
      loadByIdempotencyKey(idempotencyKey).pipe(
        storageFailure("idempotency lookup"),
      ),
  } satisfies AdmissionReceiptAtomicStorage
}

export const drizzleAdmissionReceiptRepositoryLayer = Layer.effect(
  AdmissionReceiptRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const journal = yield* Journal
    const spaceRepository = yield* SpaceRepository
    const pairings = yield* OuterComputerPairingRepository
    const runOutsideCommits = Effect.runForkWith(yield* Effect.context())
    const spaceOfRoot = (address: AuthoringAddress) =>
      database.db
        .select({ spaceId: taskRows.spaceId })
        .from(taskRows)
        .where(eq(taskRows.taskId, address.rootRef.taskId))
        .get()
        .pipe(Effect.map((row) => row?.spaceId))
    const recordAddresses = (
      addresses: ReadonlyArray<AuthoringAddress>,
      placed: string | null,
    ) =>
      Effect.sync(() => {
        runOutsideCommits(
          Effect.gen(function* () {
            if ((yield* pairings.listActivePairedComputers()).length === 0)
              return
            const [first] = addresses
            const spaceId =
              placed ??
              (first === undefined ? undefined : yield* spaceOfRoot(first))
            if (spaceId === undefined) return
            const owner = yield* spaceRepository.loadSpaceOwner(spaceId)
            for (const address of addresses) {
              const value = yield* authoringAddressRecordedKind.encode(address)
              yield* journal.commit({
                owner,
                spaceId,
                kind: AUTHORING_ADDRESS_RECORDED,
                subject: address.addressRef.authoringAddressId,
                idempotencyKey: `authoring-address:${address.addressRef.authoringAddressId}`,
                input: value,
                author: { kind: "runtime", for: owner },
                decide: Effect.succeed([
                  {
                    kind: authoringAddressRecordedKind,
                    value,
                    changes: [],
                    causes: [],
                    content: [],
                  },
                ]),
              })
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logWarning(
                    "An authoring address could not be recorded for the person's other computers.",
                    { placed, cause },
                  ),
            ),
          ),
        )
      })
    return makeAdmissionReceiptRepository(
      makeDrizzleAdmissionReceiptAtomicStorage(database, recordAddresses),
    )
  }),
)
