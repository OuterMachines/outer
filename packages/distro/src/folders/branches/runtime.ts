import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import type {
  DeleteFolderLineResponseSchema,
  PreparedFolderVersion,
} from "@outer/services/folder-kind"
import {
  decodeSpaceFolderVersion,
  FolderCommitOperationIdSchema,
  SPACE_FOLDER_VERSION_SCHEMA_VERSION,
  type SpaceFolder,
  SpaceFolderError,
  SpaceFolderReceiptIdSchema,
  type SpaceFolderVersion,
  SpaceFolderVersionIdSchema,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import { Effect, Schema } from "effect"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import {
  announceBranchArrival,
  arrivalCopyId,
  arrivalsOf,
  type BranchArrival,
  insertArrival,
  removeArrivals,
} from "#outer/folders/branches/arrivals"
import { type BranchLine, lineOptions } from "#outer/folders/branches/start"
import {
  heldBranchesOf,
  liveCopiesOf,
  liveCopy,
} from "#outer/folders/copy-on-edit/copies"
import {
  mapRuntimeFailure,
  mountGrant,
  providerContext,
  providerLacksOperation,
  runtimeError,
} from "#outer/folders/service/shared"
import type { FolderRuntimeVersionsScope } from "#outer/folders/service/versions"

const decodeVersionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)
const decodeReceiptId = Schema.decodeUnknownSync(SpaceFolderReceiptIdSchema)
const decodeOperationId = Schema.decodeUnknownSync(
  FolderCommitOperationIdSchema,
)

export type LineVersion =
  | {
      readonly outcome: "read"
      readonly version: SpaceFolderVersion
      readonly revision: string
      readonly ownLine: boolean
    }
  | {
      readonly outcome: "missing" | "unsupported" | "elsewhere"
      readonly message: string
    }

export type LineDeleted =
  | typeof DeleteFolderLineResponseSchema.Type
  | { readonly outcome: "elsewhere"; readonly message: string }

export type BranchTip = {
  readonly version: SpaceFolderVersion
  readonly parent: SpaceFolderVersionRef
  readonly copyless: boolean
  readonly unmerged: boolean
}

export type BranchArrived =
  | {
      readonly outcome: "arrived"
      readonly versionId: string
      readonly changed: boolean
    }
  | {
      readonly outcome: "conflict"
      readonly tip: SpaceFolderVersionRef
      readonly paths: ReadonlyArray<string>
    }
  | { readonly outcome: "unsupported"; readonly message: string }

export type TaskBranchWaiting = {
  readonly folderId: string
  readonly arrivals: ReadonlyArray<BranchArrival>
  readonly pullFirst: boolean
}

export type TaskBranchRuntimeApi = {
  readonly readLineVersion: (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly line: BranchLine
    },
  ) => Effect.Effect<LineVersion, SpaceFolderError>
  readonly deleteLine: (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly line: BranchLine
      readonly confirmed: string | null
    },
  ) => Effect.Effect<LineDeleted, SpaceFolderError>
  readonly branchTip: (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly title: string
    },
  ) => Effect.Effect<BranchTip, SpaceFolderError>
  readonly arriveOnBranch: (
    actor: OwnerPrincipalRef,
    input: {
      readonly parentTaskId: string
      readonly parentTitle: string
      readonly childTaskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly original: SpaceFolderVersionRef
      readonly proposal: SpaceFolderVersionRef
    },
  ) => Effect.Effect<BranchArrived, SpaceFolderError>
  readonly waitingOnBranch: (
    taskId: string,
  ) => Effect.Effect<ReadonlyArray<TaskBranchWaiting>, SpaceFolderError>
  readonly takenOffBranch: (
    arrivalIds: ReadonlyArray<string>,
  ) => Effect.Effect<void, SpaceFolderError>
  readonly integratesOnto: (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly original: SpaceFolderVersionRef
      readonly proposal: SpaceFolderVersionRef
      readonly onto: SpaceFolderVersionRef
    },
  ) => Effect.Effect<
    | { readonly outcome: "clean" }
    | { readonly outcome: "conflict"; readonly paths: ReadonlyArray<string> }
    | { readonly outcome: "unsupported"; readonly message: string },
    SpaceFolderError
  >
}

export function makeTaskBranchRuntime(
  scope: FolderRuntimeVersionsScope & {
    readonly versionOfBranch: (input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly title: string
    }) => Effect.Effect<
      { readonly sealedVersionId: string | null } | null,
      SpaceFolderError
    >
  },
): TaskBranchRuntimeApi {
  const {
    callProvider,
    contentGate,
    custodyPath,
    database,
    digestCrypto,
    localComputer,
    ownerFolders,
    captureRemoteFolder,
    prepareMerge,
    repository,
    sealTaskCopies,
    versionOfBranch,
  } = scope
  const branchTurns = makeKeyedPermits()
  const stored = <A, E>(effect: Effect.Effect<A, E, SqliteGatewayDatabase>) =>
    effect.pipe(Effect.provideService(SqliteGatewayDatabase, database))
  const branchFailure =
    (message: string, folderId?: SpaceFolder["folderId"]) => (cause: unknown) =>
      mapRuntimeFailure(cause, message, folderId)

  const recordBranchVersion = (input: {
    readonly actor: OwnerPrincipalRef
    readonly folder: SpaceFolder
    readonly recordedFor: string
    readonly producer: string
    readonly copyId: string
    readonly parent: SpaceFolderVersionRef
    readonly prepared: PreparedFolderVersion
    readonly versionId?: SpaceFolderVersionRef["versionId"]
  }) =>
    Effect.gen(function* () {
      const identity = yield* digestCrypto.randomUUIDv4
      const { folder, parent, prepared } = input
      const version = decodeSpaceFolderVersion({
        schemaVersion: SPACE_FOLDER_VERSION_SCHEMA_VERSION,
        ref: {
          folderId: folder.folderId,
          versionId:
            input.versionId ??
            decodeVersionId(`space_folder_version:branch:${identity}`),
          ordinal: parent.ordinal + 1,
          folderGeneration: folder.generation,
          descriptorSchemaVersion: folder.descriptorSchemaVersion,
          providerProtocolVersion: folder.providerProtocolVersion,
          providerArtifactFingerprint: folder.providerArtifactFingerprint,
          providerRefFormatVersion: folder.providerRefFormatVersion,
          providerRefDigest: prepared.providerRefDigest,
          providerAttestation: prepared.attestation,
          kindId: folder.kindId,
          providerRef: prepared.providerRef,
        },
        state: "available",
        parentVersionRef: parent,
        producerTaskRef: { kind: "task", taskId: input.producer },
        settlementReceiptId: decodeReceiptId(`receipt:branch:${identity}`),
        restoredFromVersionRef: null,
        createdAt: new Date().toISOString(),
      })
      yield* repository.recordSealedVersion(input.actor, {
        taskId: input.recordedFor,
        copyId: input.copyId,
        version,
      })
      return version
    })

  const readLineVersion = (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly line: BranchLine
    },
  ): Effect.Effect<LineVersion, SpaceFolderError> =>
    contentGate
      .writing(
        Effect.gen(function* () {
          const task = yield* repository.getTaskRecord(input.taskId)
          const binding = task.folderBindings.bindings.find(
            (candidate) =>
              candidate.kind === "workspace" &&
              candidate.status === "active" &&
              candidate.folderId === input.folderId,
          )
          if (binding === undefined || binding.access !== "read_write")
            return yield* runtimeError(
              "folder_authorization_denied",
              `Task ${input.taskId} does not hold read_write access to delete a branch on Folder ${input.folderId}.`,
              input.folderId,
            )
          const folder = yield* repository.getTaskRegisteredFolder(
            actor,
            input.taskId,
            input.folderId,
          )
          const folderPath = yield* ownerFolders.folderOnThisComputer(
            folder.folderId,
          )
          if (folderPath === null && !(yield* managedHere(folder)))
            return {
              outcome: "elsewhere" as const,
              message: `The folder of ${folder.displayName} is not on this computer.`,
            }
          const answer = yield* callProvider({
            kindId: folder.kindId,
            spaceId: folder.spaceId,
            operation: "readLineVersion",
            payload: {
              context: providerContext(folder),
              custody: mountGrant(custodyPath(folder), "read_write"),
              folder: mountGrant(
                folderPath ?? custodyPath(folder),
                "read_only",
              ),
              options: lineOptions(input.line),
            },
          }).pipe(
            Effect.mapError((cause) =>
              providerLacksOperation(cause, "readLineVersion")
                ? runtimeError(
                    "kind_unavailable",
                    `The plugin that keeps ${folder.displayName} cannot start a checkout from a branch. Update the plugin, or check ${folder.displayName} out without one.`,
                    folder.folderId,
                    cause,
                  )
                : mapRuntimeFailure(
                    cause,
                    `The ${input.line.name} ${input.line.key} of ${folder.displayName} could not be read.`,
                    folder.folderId,
                  ),
            ),
          )
          if (answer.outcome !== "read")
            return {
              outcome: answer.outcome,
              message: `${folder.displayName}: ${answer.message}`,
            }
          const head = yield* repository.head(
            yield* repository.ownerForFolder(folder.folderId),
            folder.folderId,
          )
          return {
            outcome: "read" as const,
            revision: answer.revision,
            ownLine: answer.ownLine,
            version:
              head.ref.providerRefDigest === answer.version.providerRefDigest
                ? head
                : yield* recordBranchVersion({
                    actor,
                    folder,
                    recordedFor: input.taskId,
                    producer: input.taskId,
                    copyId: `line:${input.line.key}:${input.line.name}`,
                    parent: head.ref,
                    prepared: answer.version,
                  }),
          }
        }),
      )
      .pipe(
        Effect.mapError(
          branchFailure("The named line could not be read.", input.folderId),
        ),
        Effect.withSpan("task_branch.read_line"),
      )

  const managedHere = (folder: SpaceFolder) =>
    repository
      .folderRecords(undefined, folder.folderId)
      .pipe(Effect.map((entries) => entries.length === 0))

  const deleteLine = (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly line: BranchLine
      readonly confirmed: string | null
    },
  ): Effect.Effect<LineDeleted, SpaceFolderError> =>
    contentGate
      .writing(
        Effect.gen(function* () {
          const task = yield* repository.getTaskRecord(input.taskId)
          const binding = task.folderBindings.bindings.find(
            (candidate) =>
              candidate.kind === "workspace" &&
              candidate.status === "active" &&
              candidate.folderId === input.folderId,
          )
          if (binding === undefined || binding.access !== "read_write")
            return yield* runtimeError(
              "folder_authorization_denied",
              `Task ${input.taskId} does not hold read_write access to delete a branch on Folder ${input.folderId}.`,
              input.folderId,
            )
          const folder = yield* repository.getTaskRegisteredFolder(
            actor,
            input.taskId,
            input.folderId,
          )
          const folderPath = yield* ownerFolders.folderOnThisComputer(
            folder.folderId,
          )
          if (folderPath === null && !(yield* managedHere(folder)))
            return {
              outcome: "elsewhere" as const,
              message: `The folder of ${folder.displayName} is not on this computer.`,
            }
          return yield* callProvider({
            kindId: folder.kindId,
            spaceId: folder.spaceId,
            operation: "deleteLine",
            payload: {
              context: providerContext(folder),
              custody: mountGrant(custodyPath(folder), "read_write"),
              folder: mountGrant(
                folderPath ?? custodyPath(folder),
                "read_write",
              ),
              options: lineOptions(input.line),
              confirmed: input.confirmed,
            },
          }).pipe(
            Effect.mapError((cause) =>
              providerLacksOperation(cause, "deleteLine")
                ? runtimeError(
                    "kind_unavailable",
                    `The plugin that keeps ${folder.displayName} cannot delete a branch. Update the plugin.`,
                    folder.folderId,
                    cause,
                  )
                : mapRuntimeFailure(
                    cause,
                    `The ${input.line.name} ${input.line.key} of ${folder.displayName} could not be deleted.`,
                    folder.folderId,
                  ),
            ),
          )
        }),
      )
      .pipe(
        Effect.mapError(
          branchFailure("The named line could not be deleted.", input.folderId),
        ),
        Effect.withSpan("task_branch.delete_line"),
      )

  const versionOf = (folderId: SpaceFolder["folderId"], versionId: string) =>
    Effect.gen(function* () {
      const version = yield* repository.getVersion(
        yield* repository.ownerForFolder(folderId),
        decodeVersionId(versionId),
      )
      return decodeSpaceFolderVersion({ ...version, state: "available" })
    })

  const integrated = (input: {
    readonly actor: OwnerPrincipalRef
    readonly folder: SpaceFolder
    readonly taskId: string
    readonly recordedFor: string
    readonly original: SpaceFolderVersionRef
    readonly proposal: SpaceFolderVersionRef
    readonly onto: SpaceFolderVersionRef
    readonly parent: SpaceFolderVersionRef
  }) =>
    Effect.gen(function* () {
      const identity = yield* digestCrypto.randomUUIDv4
      const nextVersionId = decodeVersionId(
        `space_folder_version:branch:${identity}`,
      )
      const operationId = decodeOperationId(`task_branch:${identity}`)
      const taskRef = { kind: "task" as const, taskId: input.taskId }
      const response = yield* prepareMerge(input.actor, {
        operationId,
        taskRef,
        original: input.original,
        proposal: input.proposal,
        canonical: input.onto,
        nextVersionId,
        settlementReceiptId: decodeReceiptId(`receipt:branch:${identity}`),
        maxPaths: 500,
        maxBytes: 1024 * 1024,
        occurredAt: new Date().toISOString(),
        startedElsewhere: true,
      })
      if (response.outcome === "unsupported") return response
      if (response.outcome === "content_conflict") return response
      if (response.version.providerRefDigest === input.onto.providerRefDigest) {
        yield* callProvider({
          kindId: input.folder.kindId,
          spaceId: input.folder.spaceId,
          operation: "releaseStaging",
          payload: {
            context: providerContext(input.folder),
            preparationId: response.preparationId,
            staging: mountGrant(custodyPath(input.folder), "read_write"),
          },
        })
        return { outcome: "unchanged" as const }
      }
      yield* callProvider({
        kindId: input.folder.kindId,
        spaceId: input.folder.spaceId,
        operation: "finalizeSettlement",
        payload: {
          context: providerContext(input.folder),
          operationId,
          taskRef,
          preparationId: response.preparationId,
          versionId: nextVersionId,
          providerRef: response.version.providerRef,
          reviewRef: response.proposedReviewRef,
          custody: mountGrant(custodyPath(input.folder), "read_write"),
        },
      })
      return {
        outcome: "integrated" as const,
        version: yield* recordBranchVersion({
          actor: input.actor,
          folder: input.folder,
          recordedFor: input.recordedFor,
          producer: input.recordedFor,
          copyId: arrivalCopyId({
            parentTaskId: input.recordedFor,
            folderId: input.folder.folderId,
          }),
          parent: input.parent,
          prepared: response.version,
          versionId: nextVersionId,
        }),
      }
    })

  const withArrivals = (input: {
    readonly actor: OwnerPrincipalRef
    readonly folder: SpaceFolder
    readonly taskId: string
    readonly start: SpaceFolderVersion
    readonly arrivals: ReadonlyArray<BranchArrival>
    readonly parent: SpaceFolderVersionRef
  }) =>
    Effect.gen(function* () {
      let tip = input.start
      for (const arrival of input.arrivals) {
        const arrived = yield* versionOf(
          input.folder.folderId,
          arrival.versionId,
        )
        if (tip.ref.versionId === arrival.baseVersionId) {
          tip = arrived
          continue
        }
        const onto = yield* integrated({
          actor: input.actor,
          folder: input.folder,
          taskId: input.taskId,
          recordedFor: input.taskId,
          original: (yield* versionOf(
            input.folder.folderId,
            arrival.baseVersionId,
          )).ref,
          proposal: arrived.ref,
          onto: tip.ref,
          parent: input.parent,
        })
        if (onto.outcome === "unchanged") continue
        if (onto.outcome !== "integrated")
          return yield* new SpaceFolderError({
            code: "provider_settlement_conflict",
            message: `Task ${input.taskId}'s branch holds work that arrived and that its own later changes clash with${onto.outcome === "content_conflict" ? ` at ${onto.paths.join(", ")}` : ""}; it pulls first.`,
            folderId: input.folder.folderId,
          })
        tip = onto.version
      }
      return tip
    })

  const branchTip = (
    actor: OwnerPrincipalRef,
    input: {
      readonly taskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly title: string
    },
  ): Effect.Effect<BranchTip, SpaceFolderError> =>
    Effect.gen(function* () {
      const folder = yield* repository.getTaskRegisteredFolder(
        actor,
        input.taskId,
        input.folderId,
      )
      const live = yield* stored(liveCopiesOf(input.taskId))
      const copy = live.find(
        (held) =>
          held.folderId === input.folderId &&
          held.scope === "task" &&
          held.computerId === localComputer.computerId,
      )
      const arrivalsWaiting = stored(
        arrivalsOf({ parentTaskId: input.taskId, folderId: input.folderId }),
      )
      if (copy === undefined) {
        const arrivals = yield* arrivalsWaiting
        const heldHere = (yield* stored(heldBranchesOf(input.taskId))).some(
          (branch) =>
            branch.folderId === input.folderId &&
            branch.computerId === localComputer.computerId,
        )
        const sealedHeld = heldHere
          ? ((yield* versionOfBranch(input))?.sealedVersionId ?? null)
          : null
        if (sealedHeld !== null) {
          const start = yield* versionOf(input.folderId, sealedHeld)
          const version = yield* withArrivals({
            actor,
            folder,
            taskId: input.taskId,
            start,
            arrivals,
            parent: start.ref,
          })
          return {
            version,
            parent: version.ref,
            copyless: true,
            unmerged: true,
          }
        }
        const [first] = arrivals
        if (first === undefined)
          yield* ownerFolders.syncFolderById(input.folderId).pipe(
            Effect.catch((cause) =>
              Effect.logInfo(
                "The Space's folder was not read before a Task started from another Task's branch; it starts from the folder's last recorded version.",
                { folderId: input.folderId, message: cause.message },
              ),
            ),
            Effect.andThen(captureRemoteFolder(input.folderId)),
          )
        const start =
          first === undefined
            ? yield* repository.head(
                yield* repository.ownerForFolder(input.folderId),
                input.folderId,
              )
            : yield* versionOf(input.folderId, first.baseVersionId)
        return {
          version: yield* withArrivals({
            actor,
            folder,
            taskId: input.taskId,
            start,
            arrivals,
            parent: start.ref,
          }),
          parent: start.ref,
          copyless: true,
          unmerged: arrivals.length > 0,
        }
      }
      const [sealed] = yield* sealTaskCopies(actor, {
        taskId: input.taskId,
        title: input.title,
        which: "all",
        withheld: live.flatMap((held) =>
          held.copyId === copy.copyId ? [] : [held.copyId],
        ),
      })
      const sealedVersionId = sealed?.sealedVersionId ?? null
      const arrivals = yield* arrivalsWaiting
      const start = yield* versionOf(
        input.folderId,
        sealedVersionId ?? copy.base.version.versionId,
      )
      const version = yield* withArrivals({
        actor,
        folder,
        taskId: input.taskId,
        start,
        arrivals,
        parent: start.ref,
      })
      return {
        version,
        parent: version.ref,
        copyless: false,
        unmerged: sealedVersionId !== null || arrivals.length > 0,
      }
    }).pipe(
      Effect.mapError(
        branchFailure("The Task's branch could not be read.", input.folderId),
      ),
      Effect.withSpan("task_branch.tip"),
    )

  const branchTipOf = (
    actor: OwnerPrincipalRef,
    input: Parameters<typeof branchTip>[1],
  ) =>
    branchTurns.withPermit(
      `${input.taskId}\u0000${input.folderId}`,
      branchTip(actor, input),
    )

  const arriveOnBranch = (
    actor: OwnerPrincipalRef,
    input: {
      readonly parentTaskId: string
      readonly parentTitle: string
      readonly childTaskId: string
      readonly folderId: SpaceFolder["folderId"]
      readonly original: SpaceFolderVersionRef
      readonly proposal: SpaceFolderVersionRef
    },
  ): Effect.Effect<BranchArrived, SpaceFolderError> =>
    branchTurns
      .withPermit(
        `${input.parentTaskId}\u0000${input.folderId}`,
        Effect.gen(function* () {
          const folder = yield* repository.getTaskRegisteredFolder(
            actor,
            input.parentTaskId,
            input.folderId,
          )
          const held = (yield* stored(
            arrivalsOf({
              parentTaskId: input.parentTaskId,
              folderId: input.folderId,
            }),
          )).find(
            (arrival) => arrival.proposalVersionId === input.proposal.versionId,
          )
          if (held !== undefined)
            return {
              outcome: "arrived" as const,
              versionId: held.versionId,
              changed: true,
            }
          const tip = yield* branchTip(actor, {
            taskId: input.parentTaskId,
            folderId: input.folderId,
            title: input.parentTitle,
          })
          const onto = yield* integrated({
            actor,
            folder,
            taskId: input.childTaskId,
            recordedFor: input.parentTaskId,
            original: input.original,
            proposal: input.proposal,
            onto: tip.version.ref,
            parent: tip.parent,
          })
          if (onto.outcome === "unsupported")
            return { outcome: "unsupported" as const, message: onto.message }
          if (onto.outcome === "content_conflict")
            return {
              outcome: "conflict" as const,
              tip: tip.version.ref,
              paths: onto.paths,
            }
          if (onto.outcome === "unchanged")
            return {
              outcome: "arrived" as const,
              versionId: tip.version.ref.versionId,
              changed: false,
            }
          const arrival: BranchArrival = {
            arrivalId: `arrival:${yield* digestCrypto.randomUUIDv4}`,
            parentTaskId: input.parentTaskId,
            folderId: input.folderId,
            childTaskId: input.childTaskId,
            proposalVersionId: input.proposal.versionId,
            baseVersionId: tip.version.ref.versionId,
            versionId: onto.version.ref.versionId,
            createdAt: new Date().toISOString(),
          }
          yield* stored(insertArrival(arrival))
          yield* announceBranchArrival(database, arrival)
          return {
            outcome: "arrived" as const,
            versionId: onto.version.ref.versionId,
            changed: true,
          }
        }),
      )
      .pipe(
        Effect.mapError(
          branchFailure(
            "The work could not arrive on the Task's branch.",
            input.folderId,
          ),
        ),
        Effect.withSpan("task_branch.arrive"),
      )

  const waitingOnBranch = (taskId: string) =>
    Effect.gen(function* () {
      const arrivals = yield* stored(arrivalsOf({ parentTaskId: taskId }))
      const heldBranches = yield* stored(heldBranchesOf(taskId))
      const folderIds = [
        ...new Set(arrivals.map((arrival) => arrival.folderId)),
      ]
      return yield* Effect.forEach(folderIds, (folderId) =>
        Effect.gen(function* () {
          const copy = yield* stored(
            liveCopy({ taskId, folderId, attemptId: null }),
          )
          const hasHeld = heldBranches.some(
            (branch) => branch.folderId === folderId,
          )
          return {
            folderId,
            arrivals: arrivals.filter(
              (arrival) => arrival.folderId === folderId,
            ),
            pullFirst: copy !== null || hasHeld,
          }
        }),
      )
    }).pipe(
      Effect.mapError(
        branchFailure("The work waiting on the Task's branch is unreadable."),
      ),
    )

  const takenOffBranch = (arrivalIds: ReadonlyArray<string>) =>
    stored(removeArrivals(arrivalIds)).pipe(
      Effect.mapError(
        branchFailure("The work could not be taken off the Task's branch."),
      ),
    )

  const integratesOnto: TaskBranchRuntimeApi["integratesOnto"] = (
    actor,
    input,
  ) =>
    Effect.gen(function* () {
      const folder = yield* repository.getTaskRegisteredFolder(
        actor,
        input.taskId,
        input.onto.folderId,
      )
      const identity = yield* digestCrypto.randomUUIDv4
      const response = yield* prepareMerge(actor, {
        operationId: decodeOperationId(`task_branch:${identity}`),
        taskRef: { kind: "task", taskId: input.taskId },
        original: input.original,
        proposal: input.proposal,
        canonical: input.onto,
        nextVersionId: decodeVersionId(
          `space_folder_version:branch:${identity}`,
        ),
        settlementReceiptId: decodeReceiptId(`receipt:branch:${identity}`),
        maxPaths: 500,
        maxBytes: 1024 * 1024,
        occurredAt: new Date().toISOString(),
        startedElsewhere: true,
      })
      if (response.outcome !== "prepared")
        return response.outcome === "unsupported"
          ? { outcome: "unsupported" as const, message: response.message }
          : { outcome: "conflict" as const, paths: response.paths }
      yield* callProvider({
        kindId: folder.kindId,
        spaceId: folder.spaceId,
        operation: "releaseStaging",
        payload: {
          context: providerContext(folder),
          preparationId: response.preparationId,
          staging: mountGrant(custodyPath(folder), "read_write"),
        },
      })
      return { outcome: "clean" as const }
    }).pipe(
      Effect.mapError(
        branchFailure("The merge could not be tried.", input.onto.folderId),
      ),
      Effect.withSpan("task_branch.try"),
    )

  const api: TaskBranchRuntimeApi = {
    readLineVersion,
    deleteLine,
    branchTip: branchTipOf,
    arriveOnBranch,
    waitingOnBranch,
    takenOffBranch,
    integratesOnto,
  }
  return api
}
