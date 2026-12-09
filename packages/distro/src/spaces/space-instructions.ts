import type { SpaceOperationContext } from "@outer/gate"
import {
  SPACE_INSTRUCTIONS_PATH,
  type SpaceInstructions,
  type SpaceInstructionsUpdateInput,
} from "@outer/gate/contracts/space-rules"
import { SpaceFolderVersionIdSchema } from "@outer/gate/contracts/space-folders"
import { Data, Effect, Schema } from "effect"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { OuterSpacesRepository } from "#outer/spaces/repository"
import {
  SpaceRulesCommitError,
  SpaceRulesService,
} from "#outer/spaces/services/space-rules-service"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import type { SpaceRulesView } from "#outer/spaces/space-rules-read"

export class SpaceInstructionsError extends Data.TaggedError(
  "SpaceInstructionsError",
)<{
  readonly code:
    | "space_missing"
    | "not_authorized"
    | "base_changed"
    | "rules_invalid"
    | "storage_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

const storageFailure = (message: string) => (cause: unknown) =>
  new SpaceInstructionsError({ code: "storage_failed", message, cause })

function addressedSpace(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const space = yield* (yield* OuterSpacesRepository)
      .getUserSpace(input.context.actingPrincipal, input.spaceSlug)
      .pipe(Effect.mapError(storageFailure("The Space could not be read.")))
    if (space === null)
      return yield* new SpaceInstructionsError({
        code: "space_missing",
        message: `Space "${input.spaceSlug}" was not found.`,
      })
    const view = yield* (yield* SpaceRulesStore).current(space.id).pipe(
      Effect.mapError((cause) =>
        cause.code === "space_missing" || cause.code === "rules_missing"
          ? new SpaceInstructionsError({
              code: "space_missing",
              message: `Space "${input.spaceSlug}" has no rules yet.`,
              cause,
            })
          : storageFailure("The Space's rules could not be read.")(cause),
      ),
    )
    return { spaceId: space.id, view }
  })
}

function instructionsAt(view: SpaceRulesView) {
  return Effect.gen(function* () {
    const versionId = yield* Schema.decodeUnknownEffect(
      SpaceFolderVersionIdSchema,
    )(view.revision.versionId).pipe(
      Effect.mapError(storageFailure("The rules version id is invalid.")),
    )
    const version = yield* (yield* SpaceFolderRepository)
      .getVersion(view.owner, versionId)
      .pipe(
        Effect.mapError(
          storageFailure("The Space folder version could not be read."),
        ),
      )
    const file = yield* (yield* SpaceFolderRuntimeService)
      .spaceFolderFile({ version, path: SPACE_INSTRUCTIONS_PATH })
      .pipe(
        Effect.mapError(
          storageFailure("The Space's instructions could not be read."),
        ),
      )
    return file === null ? null : file.content
  })
}

export function readSpaceInstructions(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
}) {
  return Effect.gen(function* () {
    const { view } = yield* addressedSpace(input)
    return {
      spaceSlug: input.spaceSlug,
      instructions: yield* instructionsAt(view),
      rulesVersionId: view.revision.versionId,
    } satisfies SpaceInstructions
  })
}

export function changeSpaceInstructions(input: {
  readonly context: SpaceOperationContext
  readonly spaceSlug: string
  readonly change: SpaceInstructionsUpdateInput
}) {
  return Effect.suspend(() => {
    let first:
      | { readonly spaceId: string; readonly instructions: string | null }
      | undefined
    return Effect.gen(function* () {
      const { spaceId, view } = yield* addressedSpace(input)
      if (
        input.change.baseRulesVersionId !== undefined &&
        input.change.baseRulesVersionId !== view.revision.versionId
      )
        return yield* new SpaceInstructionsError({
          code: "base_changed",
          message: `The rules of Space "${input.spaceSlug}" changed after these instructions were read.`,
        })
      const current = yield* instructionsAt(view)
      first ??= { spaceId, instructions: current }
      if (
        first.spaceId !== spaceId ||
        (first.instructions !== current &&
          current !== input.change.instructions)
      )
        return yield* new SpaceInstructionsError({
          code: "base_changed",
          message: `The instructions in Space "${input.spaceSlug}" changed while you were saving. Read them again before making your change.`,
        })
      if (current === input.change.instructions)
        return {
          spaceSlug: input.spaceSlug,
          instructions: current,
          rulesVersionId: view.revision.versionId,
        } satisfies SpaceInstructions
      const committed = yield* (yield* SpaceRulesService)
        .commit({
          personId: input.context.actingPrincipal.contextIdentityId,
          spaceId,
          rules: view.file,
          instructions: input.change.instructions,
          author: { kind: "person" },
          base: { digest: view.revision.digest },
          expectedVersionId: view.revision.versionId,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new SpaceInstructionsError({
                code:
                  cause.code === "changed_elsewhere"
                    ? "base_changed"
                    : cause.code === "not_authorized" ||
                        cause.code === "base_changed" ||
                        cause.code === "space_missing" ||
                        cause.code === "rules_invalid"
                      ? cause.code
                      : "storage_failed",
                message: cause.message,
                cause,
              }),
          ),
        )
      const queued = committed.diagnostics.find(
        (diagnostic) =>
          diagnostic.code === "space_rules.queued_at_holder" ||
          diagnostic.code === "space_rules.committed_at_holder",
      )
      if (!committed.applied && queued !== undefined)
        return {
          spaceSlug: input.spaceSlug,
          instructions: input.change.instructions,
          rulesVersionId: view.revision.versionId,
          pending: queued.message,
        } satisfies SpaceInstructions
      if (!committed.applied || committed.view === null)
        return yield* new SpaceInstructionsError({
          code: "rules_invalid",
          message:
            committed.diagnostics
              .filter((diagnostic) => diagnostic.severity === "error")
              .map((diagnostic) => diagnostic.message)
              .join(" ") || "The Space's instructions were not changed.",
        })
      return {
        spaceSlug: input.spaceSlug,
        instructions: yield* instructionsAt(committed.view),
        rulesVersionId: committed.view.revision.versionId,
      } satisfies SpaceInstructions
    }).pipe(
      Effect.retry({
        times: 2,
        while: (failure) =>
          input.change.baseRulesVersionId === undefined &&
          failure.cause instanceof SpaceRulesCommitError &&
          failure.cause.code === "base_changed",
      }),
    )
  })
}
