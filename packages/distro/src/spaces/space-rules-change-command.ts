import { decodeSpaceRules } from "@outer/gate/contracts/space-rules"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Result, Schema } from "effect"
import {
  JournalCommandRelayError,
  type JournalCommandReceiveInput,
} from "#outer/fleet/journal-command-relay"
import {
  SpaceRulesChangeCommandSchema,
  SpaceRulesChangeResultSchema,
  type SpaceRulesChangeResult,
} from "@outer/gate/contracts/journal-command-kinds"
import {
  asCommandPayload,
  spaceRulesChangeCommandId,
} from "#outer/fleet/computer-command-contract"
import { computerCommandRequestedKind } from "#outer/journal/command-kinds"
import { folderHeadSettledBy } from "#outer/folders/folder-stream"
import { SpaceRepository } from "#outer/spaces/space-repository"
import {
  SpaceRulesService,
  spaceIdentityChanged,
} from "#outer/spaces/services/space-rules-service"
import { announceArrivedSpaceIdentityChanged } from "#outer/spaces/space-identity-arrivals"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { readRulesSpace } from "#outer/spaces/space-rules-read"

function encodeResult(result: SpaceRulesChangeResult) {
  return asCommandPayload(SpaceRulesChangeResultSchema, result).pipe(
    Effect.map((encoded) => ({ result: encoded })),
  )
}

export function receiveSpaceRulesChange(input: JournalCommandReceiveInput) {
  return Effect.gen(function* () {
    const payload = yield* Schema.decodeUnknownEffect(
      SpaceRulesChangeCommandSchema,
    )(input.command.payload, { onExcessProperty: "error" })
    if (
      input.sourceEntry.kind !== computerCommandRequestedKind.kind ||
      input.sourceEntry.subject !== payload.commandId ||
      input.command.commandId !== payload.commandId ||
      input.command.target !== payload.spaceId ||
      input.target.subject !== payload.spaceId ||
      input.target.spaceId !== payload.spaceId ||
      payload.requester.computerId !== input.sourceComputer.computerId ||
      !ownerPrincipalRefsEqual(input.sourceOwner, payload.owner) ||
      payload.commandId !== (yield* spaceRulesChangeCommandId(payload))
    )
      return yield* new JournalCommandRelayError({
        code: "refused",
        message:
          "The rules change changed its signed source entry, its Space or its requesting computer.",
      })
    const refused = (code: string, message: string) =>
      encodeResult({ kind: "refused", code, message })
    const owner = yield* (yield* SpaceRepository).loadSpaceOwner(
      payload.spaceId,
    )
    if (
      owner.kind !== "context_identity" ||
      !ownerPrincipalRefsEqual(owner, payload.owner) ||
      (payload.author.kind === "person" &&
        payload.author.contextIdentityId !== owner.contextIdentityId)
    )
      return yield* refused(
        "not_authorized",
        "Only the Space's own person sends a rules change to the computer holding the Space's rules.",
      )
    const store = yield* SpaceRulesStore
    const current = yield* Effect.result(store.current(payload.spaceId))
    const proposed = yield* Effect.result(decodeSpaceRules(payload.text))
    if (Result.isFailure(proposed))
      return yield* refused(
        "rules_invalid",
        "The forwarded rules change does not decode.",
      )
    const database = yield* SqliteGatewayDatabase
    const settled = Result.isFailure(current)
      ? null
      : yield* folderHeadSettledBy({
          database,
          spaceId: payload.spaceId,
          folderId: current.success.revision.folderId,
          operationId: payload.commandId,
        })
    if (settled !== null)
      return yield* encodeResult({ kind: "committed", versionId: settled })
    if (
      payload.files.length > 0 &&
      Result.isSuccess(current) &&
      current.success.revision.versionId !== payload.baseVersionId
    )
      return yield* refused(
        "base_changed",
        "The Space folder moved on the computer holding it since this change was prepared.",
      )
    yield* readRulesSpace(database, payload.spaceId)
    const rulesService = yield* SpaceRulesService
    const offeredPlaces = yield* rulesService.offeredPlaces(proposed.success)
    const changed = yield* rulesService
      .commit({
        personId: owner.contextIdentityId,
        spaceId: payload.spaceId,
        rules: proposed.success,
        instructions: payload.instructions?.content,
        author:
          payload.author.kind === "person"
            ? { kind: "person" }
            : {
                kind: "system",
                reason: `forwarded from computer ${payload.requester.computerId}`,
              },
        base: payload.base ?? undefined,
        madeFrom:
          payload.base === null && payload.files.length === 0
            ? { versionId: payload.baseVersionId, mainVersionId: null }
            : undefined,
        operationId: payload.commandId,
        files: payload.files,
        offeredPlaces,
        skipAmbientDiagnostics: true,
        refreshRuntime: false,
        declarationsInBackground: true,
        seatHereOnly: true,
        expectedVersionId:
          payload.files.length > 0 ? payload.baseVersionId : undefined,
      })
      .pipe(Effect.result)
    if (Result.isFailure(changed) && changed.failure.code === "base_changed") {
      const after = yield* Effect.result(store.current(payload.spaceId))
      const settledMeanwhile = Result.isFailure(after)
        ? null
        : yield* folderHeadSettledBy({
            database,
            spaceId: payload.spaceId,
            folderId: after.success.revision.folderId,
            operationId: payload.commandId,
          })
      if (settledMeanwhile !== null)
        return yield* encodeResult({
          kind: "committed",
          versionId: settledMeanwhile,
        })
    }
    if (Result.isFailure(changed))
      return changed.failure.code === "storage_failed"
        ? yield* new JournalCommandRelayError({
            message:
              "The computer holding the Space's rules could not commit yet.",
            cause: changed.failure,
          })
        : yield* refused(changed.failure.code, changed.failure.message)
    if (!changed.success.applied || changed.success.view === null)
      return yield* refused(
        "rules_invalid",
        changed.success.diagnostics
          .map((diagnostic) => diagnostic.message)
          .join(" ") ||
          "The computer holding the Space's rules did not apply the change.",
      )
    if (
      Result.isFailure(current) ||
      spaceIdentityChanged(current.success.file, proposed.success)
    )
      yield* announceArrivedSpaceIdentityChanged({
        spaceId: payload.spaceId,
        database,
      })
    return yield* encodeResult({
      kind: "committed",
      versionId: changed.success.view.revision.versionId,
    })
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof JournalCommandRelayError
        ? cause
        : new JournalCommandRelayError({
            message:
              "The computer holding the Space's rules could not decide the change yet.",
            cause,
          }),
    ),
  )
}
