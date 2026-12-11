import {
  MergeFolderOntoRequestSchema,
  PrepareFolderIntegrationRequestSchema,
} from "@outer/services/folder-kind"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SpaceFolderError } from "@outer/gate/contracts/space-folders"
import { Effect, Schema } from "effect"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import {
  runtimeError,
  mapRuntimeFailure,
  providerContext,
  mountGrant,
  assertProviderAttestation,
} from "#outer/folders/service/shared"
import type {
  MergedOnto,
  SpaceFolderRuntimeServiceApi,
} from "#outer/folders/service"
import type { FolderRuntimeRetirementScope } from "#outer/folders/service/retirement"

export function makeFolderRuntimeMerges(scope: FolderRuntimeRetirementScope) {
  const {
    repository,
    callProvider,
    persistProviderDiffArtifacts,
    custodyPath,
    resolveFolderKind,
    ownerFolders,
    recoverSettlement,
    contentGate,
  } = scope
  const prepareMerge: SpaceFolderRuntimeServiceApi["prepareMerge"] = (
    actor,
    request,
  ) =>
    contentGate.writing(
      Effect.gen(function* () {
        yield* repository
          .assertTaskRegistrationsUsable(request.taskRef.taskId)
          .pipe(Effect.withSpan("folder_merge.registrations"))
        const folder = yield* repository.getTaskRegisteredFolder(
          actor,
          request.taskRef.taskId,
          request.original.folderId,
        )
        yield* resolveFolderKind(folder)
        for (const ref of [
          request.original,
          request.proposal,
          request.canonical,
        ]) {
          const version = yield* repository.getTaskRegisteredVersion(
            actor,
            request.taskRef.taskId,
            ref.versionId,
          )
          if (
            canonicalJson(version.ref) !== canonicalJson(ref) ||
            ref.folderId !== folder.folderId ||
            ref.folderGeneration !== folder.generation
          ) {
            return yield* Effect.fail(
              runtimeError(
                "folder_authorization_denied",
                "A merge requires exact available versions of the current Folder generation.",
                folder.folderId,
              ),
            )
          }
        }
        const payload = yield* Schema.decodeUnknownEffect(
          PrepareFolderIntegrationRequestSchema,
        )({
          ...request,
          context: providerContext(folder),
          custody: mountGrant(custodyPath(folder), "read_write"),
        })
        const response = yield* callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "prepareIntegration",
          payload,
        })
        if (
          response.outcome === "unsupported" ||
          response.outcome === "content_conflict"
        )
          return response
        yield* assertProviderAttestation({
          folder,
          attestation: response.version.attestation,
        })
        return {
          ...response,
          changeSet:
            response.changeSet === null
              ? null
              : yield* persistProviderDiffArtifacts(
                  response.changeSet,
                  folder.folderId,
                ),
        }
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : runtimeError(
                "settlement_commit_failed",
                "The merge could not be prepared.",
                request.original.folderId,
                cause,
              ),
        ),
      ),
    )

  const mergeOnto: SpaceFolderRuntimeServiceApi["mergeOnto"] = (
    actor,
    request,
  ) =>
    contentGate.writing(
      Effect.gen(function* () {
        const folder = yield* repository.getTaskRegisteredFolder(
          actor,
          request.taskRef.taskId,
          request.original.folderId,
        )
        yield* resolveFolderKind(folder)
        const folderPath = yield* ownerFolders.folderOnThisComputer(
          folder.folderId,
        )
        if (folderPath === null)
          return (yield* repository.folderRecords(undefined, folder.folderId))
            .length === 0
            ? { outcome: "not_onto" as const }
            : {
                outcome: "unsupported" as const,
                message: `The folder of ${folder.displayName} is not on this computer, so its changes cannot be merged with these options here. Merge on the computer that holds the folder, or merge without options.`,
              }
        const payload = yield* Schema.decodeUnknownEffect(
          MergeFolderOntoRequestSchema,
        )({
          ...request,
          context: providerContext(folder),
          custody: mountGrant(custodyPath(folder), "read_write"),
          folder: mountGrant(folderPath, "read_write"),
        })
        const answer = yield* callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "mergeOnto",
          payload,
        })
        return answer.outcome === "merged"
          ? ({ ...answer, folder: folder.displayName } satisfies MergedOnto)
          : answer
      }).pipe(
        Effect.mapError((cause) =>
          cause instanceof SpaceFolderError
            ? cause
            : runtimeError(
                "settlement_commit_failed",
                "The change could not be put onto the named line.",
                request.original.folderId,
                cause,
              ),
        ),
      ),
    )

  const discardMerge: SpaceFolderRuntimeServiceApi["discardMerge"] = (
    actor,
    taskId,
    idempotencyKey,
  ) =>
    Effect.gen(function* () {
      const pending = yield* repository.getSettlementByIdempotency(
        taskId,
        idempotencyKey,
      )
      if (!pending || pending.operation.headScope.scope !== "canonical")
        return yield* Effect.fail(
          runtimeError(
            "folder_authorization_denied",
            "Only an uncommitted merge preparation can be discarded.",
          ),
        )
      if (pending.items.length === 0) {
        return yield* Effect.fail(
          runtimeError(
            "folder_authorization_denied",
            "Only an authorized caller can discard an uncommitted merge preparation.",
          ),
        )
      }
      if (
        pending.items.some(
          (item) =>
            !ownerPrincipalRefsEqual(actor, item.settlementReceipt.actor),
        )
      ) {
        for (const item of pending.items) {
          yield* repository.get(actor, item.folderId)
        }
      }
      yield* repository.failPreparedSettlement(pending.operation.operationId)
      for (const item of pending.items) {
        if (item.preparationId === null) continue
        const folder = yield* repository.getTaskRegisteredFolder(
          actor,
          taskId,
          item.folderId,
        )
        yield* callProvider({
          kindId: folder.kindId,
          spaceId: folder.spaceId,
          operation: "releaseStaging",
          payload: {
            context: providerContext(folder),
            preparationId: item.preparationId,
            staging: mountGrant(custodyPath(folder), "read_write"),
          },
        })
      }
      return yield* Effect.void
    }).pipe(
      Effect.mapError((cause) =>
        mapRuntimeFailure(
          cause,
          "The merge preparation was not fully cleaned up.",
        ),
      ),
    )

  const finalizeMerge: SpaceFolderRuntimeServiceApi["finalizeMerge"] = (
    taskId,
    idempotencyKey,
  ) =>
    Effect.gen(function* () {
      const pending = yield* repository.getSettlementByIdempotency(
        taskId,
        idempotencyKey,
      )
      if (
        !pending ||
        pending.operation.headScope.scope !== "canonical" ||
        ![
          "cas_committed",
          "finalizing",
          "recovery_required",
          "cleanup_pending",
          "completed",
        ].includes(pending.operation.status)
      ) {
        return yield* Effect.fail(
          runtimeError(
            "folder_authorization_denied",
            "Only a committed merge may resume finalization.",
          ),
        )
      }
      if (pending.operation.status !== "completed")
        yield* recoverSettlement(pending)
      return yield* Effect.void
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof SpaceFolderError
          ? cause
          : runtimeError(
              "provider_finalization_required",
              "The merge's finalization needs recovery.",
              undefined,
              cause,
            ),
      ),
    )
  return { ...scope, prepareMerge, mergeOnto, discardMerge, finalizeMerge }
}

export type FolderRuntimeMergesScope = ReturnType<
  typeof makeFolderRuntimeMerges
>
