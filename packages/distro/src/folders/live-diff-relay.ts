import type { RuntimeEventEnvelope } from "@outer/gate"
import {
  DEFAULT_RESOURCE_LIVE_DIFF_BUDGET,
  type FolderLiveDiffChangeSet,
  FolderLiveDiffChangeSetSchema,
  type FolderLiveDiffDelta,
  FolderLiveDiffFrameSchema,
  FOLDER_LIVE_DIFF_SCHEMA_VERSION,
  type FolderWorkspaceId,
  type SpaceFolderId,
  type SpaceFolderVersionRef,
} from "@outer/gate/contracts/space-folders"
import { Duration, Effect, Option, Schema, Stream } from "effect"
import { createRuntimeEvent } from "#outer/runtime/events"

const OBSERVATION_RETRY_FIRST_MS = 500
const OBSERVATION_RETRY_MOST_MS = 10_000

type FolderLiveDiffRelayIdentity = {
  readonly personId: string
  readonly tenantId?: string | null
  readonly spaceId: string
  readonly taskId: string
  readonly attemptId: string
  readonly bindingRevision: number
  readonly workspace: {
    readonly folderId: SpaceFolderId
    readonly workspaceId: FolderWorkspaceId
    readonly generation: number
    readonly baseVersionRef: SpaceFolderVersionRef
  }
}

function entriesByPath<T extends { readonly path: string }>(
  entries: ReadonlyArray<T>,
) {
  return new Map(entries.map((entry) => [entry.path, entry]))
}

function changedEntries<T extends { readonly path: string }>(
  previous: ReadonlyArray<T>,
  current: ReadonlyArray<T>,
) {
  const previousByPath = entriesByPath(previous)
  const currentByPath = entriesByPath(current)
  return {
    upserts: current.filter(
      (entry) =>
        JSON.stringify(previousByPath.get(entry.path)) !==
        JSON.stringify(entry),
    ),
    removedPaths: previous
      .filter((entry) => !currentByPath.has(entry.path))
      .map((entry) => entry.path),
  }
}

function folderLiveDiffDelta(
  previous: FolderLiveDiffChangeSet,
  current: FolderLiveDiffChangeSet,
): FolderLiveDiffDelta {
  const changes = changedEntries(previous.changes, current.changes)
  const textDiffs = changedEntries(previous.textDiffs, current.textDiffs)
  return {
    upsertChanges: changes.upserts,
    removedChangePaths: changes.removedPaths,
    upsertTextDiffs: textDiffs.upserts,
    removedTextDiffPaths: textDiffs.removedPaths,
    truncated: current.truncated,
    fullDiffArtifactId: current.fullDiffArtifactId,
  }
}

export function relayFolderLiveDiff<E, R, PublishFailure>(input: {
  readonly identity: FolderLiveDiffRelayIdentity
  readonly observations: Stream.Stream<FolderLiveDiffChangeSet, E, R>
  readonly publish: (
    event: RuntimeEventEnvelope,
  ) => Effect.Effect<void, PublishFailure>
  readonly epoch?: string
  readonly now?: () => string
  readonly onFailure?: (
    reason: string,
    cause: Error | string,
  ) => Effect.Effect<void>
}) {
  const epoch = input.epoch ?? `folder-live-epoch:${crypto.randomUUID()}`
  const now = input.now ?? (() => new Date().toISOString())
  let sequence = 0
  let previous: FolderLiveDiffChangeSet | null = null
  let forceReset = false
  const common = () => ({
    schemaVersion: FOLDER_LIVE_DIFF_SCHEMA_VERSION,
    state: "provisional" as const,
    taskRef: { kind: "task" as const, taskId: input.identity.taskId },
    attemptId: input.identity.attemptId,
    folderId: input.identity.workspace.folderId,
    workspaceId: input.identity.workspace.workspaceId,
    workspaceGeneration: input.identity.workspace.generation,
    bindingRevision: input.identity.bindingRevision,
    baseVersionRef: input.identity.workspace.baseVersionRef,
    observedAt: now(),
  })
  const cursor = () => ({
    attemptId: input.identity.attemptId,
    workspaceId: input.identity.workspace.workspaceId,
    workspaceGeneration: input.identity.workspace.generation,
    bindingRevision: input.identity.bindingRevision,
    epoch,
    sequence,
  })
  type FrameInput = ReturnType<typeof common> & {
    readonly cursor: ReturnType<typeof cursor>
  } & (
      | {
          readonly kind: "snapshot" | "reset"
          readonly changeSet: FolderLiveDiffChangeSet
        }
      | { readonly kind: "delta"; readonly delta: FolderLiveDiffDelta }
      | { readonly kind: "unavailable"; readonly reason: string }
    )
  const publishFrame = (
    raw: FrameInput,
    frameCursor: ReturnType<typeof cursor>,
  ) => {
    const oversized =
      Buffer.byteLength(JSON.stringify(raw), "utf8") >
      DEFAULT_RESOURCE_LIVE_DIFF_BUDGET.maxFrameBytes
    const frame = Schema.decodeUnknownSync(FolderLiveDiffFrameSchema)(
      oversized
        ? {
            ...common(),
            kind: "unavailable",
            cursor: frameCursor,
            reason:
              "The provisional diff exceeded the bounded live-frame budget; settled evidence remains available.",
          }
        : raw,
    )
    return input
      .publish(
        createRuntimeEvent({
          eventId: `folder-live-diff:${input.identity.attemptId}:${input.identity.workspace.workspaceId}:${frame.cursor.sequence}`,
          occurredAt: frame.observedAt,
          type: "folder.diff.live",
          personId: input.identity.personId,
          ...(input.identity.tenantId
            ? { tenantId: input.identity.tenantId }
            : {}),
          source: "outer.folder-live-diff.transient",
          requestId: input.identity.attemptId,
          runId: input.identity.attemptId,
          spaceId: input.identity.spaceId,
          properties: { frame },
        }),
      )
      .pipe(Effect.as(!oversized))
  }

  let retryMs = OBSERVATION_RETRY_FIRST_MS
  let failing = false
  const relayChangeSet = (changeSet: FolderLiveDiffChangeSet) =>
    Effect.suspend(() => {
      retryMs = OBSERVATION_RETRY_FIRST_MS
      failing = false
      sequence += 1
      const frameCursor = cursor()
      const decoded = Schema.decodeUnknownOption(
        FolderLiveDiffChangeSetSchema,
        { onExcessProperty: "error" },
      )(changeSet)
      if (Option.isNone(decoded)) {
        forceReset = true
        return publishFrame(
          {
            ...common(),
            kind: "unavailable",
            cursor: frameCursor,
            reason:
              "The provider returned a provisional diff outside the bounded snapshot contract.",
          },
          frameCursor,
        ).pipe(Effect.asVoid)
      }
      const current = decoded.value
      const periodicReset =
        sequence > 1 &&
        (sequence - 1) % DEFAULT_RESOURCE_LIVE_DIFF_BUDGET.ringBufferFrames ===
          0
      const raw =
        previous === null
          ? {
              ...common(),
              kind: "snapshot" as const,
              cursor: frameCursor,
              changeSet: current,
            }
          : forceReset || periodicReset
            ? {
                ...common(),
                kind: "reset" as const,
                cursor: frameCursor,
                changeSet: current,
              }
            : {
                ...common(),
                kind: "delta" as const,
                cursor: frameCursor,
                delta: folderLiveDiffDelta(previous, current),
              }
      return publishFrame(raw, frameCursor).pipe(
        Effect.tap((published) =>
          Effect.sync(() => {
            if (published) {
              previous = current
              forceReset = false
            } else {
              forceReset = true
            }
          }),
        ),
        Effect.asVoid,
      )
    })
  const unavailable = (cause: unknown) => {
    const reason = cause instanceof Error ? cause.message : String(cause)
    const reported =
      input.onFailure?.(
        reason,
        cause instanceof Error ? cause : String(cause),
      ) ?? Effect.void
    if (failing) return reported
    failing = true
    forceReset = true
    sequence += 1
    const frameCursor = cursor()
    return reported.pipe(
      Effect.andThen(
        publishFrame(
          {
            ...common(),
            kind: "unavailable",
            cursor: frameCursor,
            reason,
          },
          frameCursor,
        ),
      ),
      Effect.asVoid,
    )
  }
  const relayed: Effect.Effect<void, PublishFailure, R> =
    input.observations.pipe(
      Stream.runForEach(relayChangeSet),
      Effect.catch((cause) =>
        unavailable(cause).pipe(
          Effect.andThen(
            Effect.suspend(() => {
              const waitMs = retryMs
              retryMs = Math.min(retryMs * 2, OBSERVATION_RETRY_MOST_MS)
              return Effect.sleep(Duration.millis(waitMs))
            }),
          ),
          Effect.andThen(Effect.suspend(() => relayed)),
        ),
      ),
    )
  return relayed
}
