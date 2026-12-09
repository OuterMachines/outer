import {
  TaskCommandSchema,
  type TaskCommandSnapshot,
  TASK_VERB_COMMAND_SCHEMA_VERSION,
  TaskVerbCommandSchema,
  TASK_COMMAND_SCHEMA_VERSION,
} from "@outer/gate/contracts/task-commands"
import { Data, Effect, Schema } from "effect"
import { TASK_VIEWER_STATE_SCHEMA_VERSION } from "@outer/gate/contracts/task-authority"

export type OuterTaskCommandAction =
  | {
      readonly kind:
        | "viewed"
        | "archive"
        | "unarchive"
        | "settle"
        | "unsettle"
        | "unsnooze"
        | "cancel"
        | "delete"
        | "expire"
    }
  | { readonly kind: "retain"; readonly retainUntil: string | null }
  | { readonly kind: "rename"; readonly title: string | null }
  | { readonly kind: "snooze"; readonly snoozedUntil: string }

export class OuterTaskCommandBuildError extends Data.TaggedError(
  "OuterTaskCommandBuildError",
)<{
  readonly message: string
}> {}

export function makeOuterTaskCommand(input: {
  readonly observed: TaskCommandSnapshot
  readonly action: OuterTaskCommandAction
  readonly commandId: string
  readonly idempotencyKey: string
  readonly recordedAt: string
  readonly reason?: string
}) {
  return Effect.gen(function* () {
    const { snapshot, author } = input.observed
    const { root, subject } = snapshot
    const provenance = {
      commandId: input.commandId,
      idempotencyKey: input.idempotencyKey,
      recordedAt: input.recordedAt,
      author,
      admissionDecisionId: root.admissionDecisionId,
      authorityEvidenceRef: root.originEvidenceRef,
      sourceEvidenceRefs: [snapshot.evidenceSummary.frontierRef],
      reason: input.reason ?? `root Task ${input.action.kind}`,
    }
    const fields = {
      schemaVersion: TASK_COMMAND_SCHEMA_VERSION,
      rootId: root.rootId,
      provenance,
    }
    if (
      input.action.kind === "retain" ||
      input.action.kind === "expire" ||
      input.action.kind === "delete"
    ) {
      return yield* Schema.decodeUnknownEffect(TaskCommandSchema)({
        ...fields,
        kind: "retention",
        action: input.action.kind,
        ...(input.action.kind === "delete" && subject.taskId !== root.rootId
          ? { taskId: subject.taskId }
          : {}),
        retainUntil:
          input.action.kind === "retain" ? input.action.retainUntil : null,
        expectedControlHeadRevisionId: root.controlHeads.retention,
      })
    }
    const action = input.action
    if (action.kind === "rename" || action.kind === "cancel") {
      if (root.kind !== "ordinary")
        return yield* Effect.fail(
          new OuterTaskCommandBuildError({
            message:
              "Standing conversations have no Task title or cancellation authority.",
          }),
        )
      if (action.kind === "rename")
        return yield* Schema.decodeUnknownEffect(TaskCommandSchema)({
          ...fields,
          kind: "rename",
          taskId: subject.taskId,
          title: action.title,
          expectedTitleRevision: subject.titleRevision,
        })
      return yield* Schema.decodeUnknownEffect(TaskVerbCommandSchema)({
        schemaVersion: TASK_VERB_COMMAND_SCHEMA_VERSION,
        kind: "task.cancel",
        commandId: input.commandId,
        taskId: subject.taskId,
        reason: provenance.reason,
      })
    }
    if (author.kind !== "context_identity")
      return yield* Effect.fail(
        new OuterTaskCommandBuildError({
          message:
            "root Task filing requires the authenticated viewer's Context Identity.",
        }),
      )
    const expectedViewerRevision = snapshot.viewer?.revision ?? 0
    const state = {
      selectedTaskGoalRef: null,
      schemaVersion: TASK_VIEWER_STATE_SCHEMA_VERSION,
      rootId: root.rootId,
      viewerPrincipalId: author.contextIdentityId,
      unread: snapshot.viewer?.unread ?? true,
      viewedThroughEvidenceRef:
        snapshot.viewer?.viewedThroughEvidenceRef ?? null,
      inboxSettled: snapshot.viewer?.inboxSettled ?? false,
      pinned: snapshot.viewer?.pinned ?? false,
      snoozedUntil: snapshot.viewer?.snoozedUntil ?? null,
      archived: snapshot.viewer?.archived ?? false,
      hidden: snapshot.viewer?.hidden ?? false,
      revision: expectedViewerRevision + 1,
      updatedAt: input.recordedAt,
    }
    switch (input.action.kind) {
      case "viewed":
        state.unread = false
        state.viewedThroughEvidenceRef = snapshot.evidenceSummary.frontierRef
        break
      case "archive":
        state.archived = true
        break
      case "unarchive":
        state.archived = false
        break
      case "settle":
        state.inboxSettled = true
        break
      case "unsettle":
        state.inboxSettled = false
        break
      case "snooze":
        state.snoozedUntil = input.action.snoozedUntil
        break
      case "unsnooze":
        state.snoozedUntil = null
        break
    }
    return yield* Schema.decodeUnknownEffect(TaskCommandSchema)({
      ...fields,
      kind: "update_viewer",
      expectedViewerRevision,
      state,
    })
  })
}
