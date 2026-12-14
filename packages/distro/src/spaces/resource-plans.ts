import { reviewedFolderRules } from "#outer/spaces/bound-folders"
import { planTemplateFiles } from "#outer/spaces/resource-templates"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  type SpaceResourcePlan,
  type SpaceResourceProposal,
  type BoundFolder,
  BoundFoldersSchema,
} from "@outer/gate/contracts/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, asc } from "drizzle-orm"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { outerTaskFolderBindings } from "#outer/database/space-folder-schema"
import {
  folderGrant,
  spaceGrantSource,
  hiddenResource,
  projectBinding,
  resourceFailure,
  resourceRevision,
  resourceState,
  retainedBindings,
} from "#outer/spaces/resource-authority"
import { SpaceRulesService } from "#outer/spaces/services/space-rules-service"

const stale = () =>
  resourceFailure(
    "stale_revision",
    "The reviewed bindings or permissions changed. Review the current Space again.",
  )
const reserved = new Set([
  "folder",
  "owner",
  "temporary",
  "con",
  "prn",
  "aux",
  "nul",
  ...Array.from({ length: 9 }, (_, i) => "lpt" + (i + 1)),
  ...Array.from({ length: 9 }, (_, i) => "com" + (i + 1)),
])

export function planResources(
  actor: ContextIdentityRef,
  proposal: SpaceResourceProposal,
) {
  return Effect.gen(function* () {
    const { current, bindings, legacy, view } = yield* resourceState(
      actor,
      proposal.spaceId,
    )
    const retained = yield* retainedBindings(actor, bindings, view.bindings)
    const next = new Map(
      retained.map((binding) => [binding.resource.id, binding]),
    )
    const changes: SpaceResourcePlan["changes"][number][] = []
    for (const change of proposal.changes) {
      if (proposal.template && change.kind === "detach")
        return yield* Effect.fail(
          resourceFailure(
            "invalid_request",
            "Select a matching Folder for each alias.",
          ),
        )
      const { folderId } = change
      const before =
        view.bindings.find((b) => b.descriptor.ref.id === folderId) ?? null
      const held = next.get(folderId)
      if (change.kind === "detach") {
        if (!held) continue
        next.delete(folderId)
        changes.push({ folderId, before, after: null, broader: false })
        continue
      }
      if (held && before === null) return yield* Effect.fail(hiddenResource())
      const native = legacy.find((f) => f.folderId === folderId)
      const { folder, resource, grant } = yield* folderGrant(actor, folderId)
      if (proposal.template) {
        const required = proposal.template.folders.find(
          (item) => item.alias === change.alias,
        )
        if (
          !required ||
          required.mode !== folder.mode ||
          required.access !== change.access ||
          required.merge !== change.merge ||
          required.publish !== (change.publish ?? false) ||
          change.shareWithMembers !== undefined
        )
          return yield* Effect.fail(
            resourceFailure(
              "invalid_request",
              "Select a Folder with the requested mode and rights. Manage member access separately.",
            ),
          )
      }
      const sharing =
        change.shareWithMembers ?? held?.source.kind === "provider"
      if (
        (folder.mode === "volume" && (change.merge || sharing)) ||
        (folder.mode === "versioned" && change.publish) ||
        (sharing && change.access !== "read")
      )
        return yield* Effect.fail(
          resourceFailure(
            "invalid_request",
            "Choose merge for a writable Versioned Folder, publication for a writable Volume, or member access for a read-only Versioned Folder.",
          ),
        )
      if (
        reserved.has(change.alias) ||
        legacy.some(
          (f) => f.folderId !== folderId && f.mentionHandle === change.alias,
        )
      )
        return yield* Effect.fail(
          resourceFailure(
            "invalid_request",
            "Choose an alias not already used by another Folder in this Space.",
          ),
        )
      const actions: BoundFolder["actions"] =
        change.access === "read"
          ? ["list", "read"]
          : change.merge
            ? ["list", "merge", "read", "stage"]
            : change.publish
              ? ["list", "publish", "read", "stage"]
              : ["list", "read", "stage"]
      const binding: BoundFolder = {
        schemaVersion: "outer.space-binding.v1",
        spaceId: proposal.spaceId,
        alias: change.alias,
        resource,
        mode: folder.mode,
        source: sharing
          ? spaceGrantSource(proposal.spaceId, resource)
          : grant.source,
        ceiling: change.access === "write" ? "read_write" : "read_only",
        actions,
        revision: resourceRevision({
          spaceId: proposal.spaceId,
          base: view.revision,
          change,
          grant: grant.revision,
        }),
      }
      if (
        held &&
        canonicalJson({ ...binding, revision: held.revision }) ===
          canonicalJson(held)
      )
        continue
      next.set(folderId, binding)
      const after = projectBinding(binding, folder, grant)
      changes.push({
        folderId,
        before,
        after,
        broader:
          (sharing && !before?.shareWithMembers) ||
          (!native &&
            actions.some((action) => !before?.actions.includes(action))),
      })
    }
    const resourceBindings = yield* Schema.decodeUnknownEffect(
      BoundFoldersSchema,
    )([...next.values()]).pipe(
      Effect.mapError(() =>
        resourceFailure(
          "invalid_request",
          "Each Folder and alias must be unique in this Space.",
        ),
      ),
    )
    const projected = view.bindings.filter(
      (binding) =>
        !changes.some(
          (change) => change.folderId === binding.stamp.resource.id,
        ),
    )
    for (const change of changes) if (change.after) projected.push(change.after)
    const prepared = proposal.template
      ? yield* planTemplateFiles(
          actor,
          current,
          view,
          proposal.template,
          projected,
        )
      : undefined
    const files = prepared?.files ?? []
    const workflowRequirements = prepared?.workflowRequirements
    const database = yield* SqliteGatewayDatabase
    const affectedTasks =
      changes.length || workflowRequirements
        ? yield* database.db
            .select({ id: taskRows.taskId })
            .from(taskRows)
            .where(
              and(
                eq(taskRows.spaceId, proposal.spaceId),
                inArray(taskRows.status, ["running", "finishing", "waiting"]),
              ),
            )
            .orderBy(asc(taskRows.taskId))
            .all()
            .pipe(Effect.mapError(stale))
        : []
    const widening = changes.filter((change) => change.broader)
    if (widening.length) {
      const outstanding = yield* database.db
        .select({ id: outerTaskFolderBindings.taskId })
        .from(outerTaskFolderBindings)
        .where(
          and(
            eq(
              outerTaskFolderBindings.registrationDestinationSpaceId,
              proposal.spaceId,
            ),
            inArray(
              outerTaskFolderBindings.folderId,
              widening.map((c) => c.folderId),
            ),
            eq(outerTaskFolderBindings.status, "active"),
          ),
        )
        .get()
        .pipe(Effect.mapError(stale))
      if (outstanding)
        return yield* Effect.fail(
          resourceFailure(
            "unsupported",
            "Finish or release the existing Task checkout before widening this Folder’s access.",
          ),
        )
    }
    const plan: SpaceResourcePlan = {
      schemaVersion: "outer.resource-plan.v1",
      revision: view.revision,
      affectedTasks: affectedTasks.map(({ id }) => id),
      ...(prepared ? { templateReview: prepared.review } : {}),
      proposal,
      changes,
    }
    return {
      plan,
      current,
      view,
      previousBindings: bindings,
      resourceBindings,
      files,
      workflowRequirements,
    }
  })
}

function sameTemplateResult(
  plan: SpaceResourcePlan,
  reviewed: SpaceResourcePlan,
) {
  const before = reviewed.templateReview
  if (!before) return !plan.templateReview
  return (
    !!plan.templateReview &&
    canonicalJson(plan.templateReview) ===
      canonicalJson({
        ...before,
        workflows: before.workflows.map((item) =>
          item.status === "install" ? { ...item, status: "unchanged" } : item,
        ),
      })
  )
}

export function deployResources(
  actor: ContextIdentityRef,
  reviewed: SpaceResourcePlan,
) {
  return Effect.gen(function* () {
    const { proposal } = reviewed
    const {
      plan,
      view,
      current,
      previousBindings,
      resourceBindings,
      files,
      workflowRequirements,
    } = yield* planResources(actor, proposal)
    if (canonicalJson(plan) !== canonicalJson(reviewed)) {
      if (
        plan.changes.length === 0 &&
        !workflowRequirements &&
        (reviewed.changes.length > 0 ||
          reviewed.templateReview?.workflows.some(
            (item) => item.status === "install",
          )) &&
        sameTemplateResult(plan, reviewed) &&
        reviewed.changes.every(
          (change) =>
            canonicalJson(change.after) ===
            canonicalJson(
              view.bindings.find(
                (b) => b.descriptor.ref.id === change.folderId,
              ) ?? null,
            ),
        )
      )
        return view
      return yield* Effect.fail(stale())
    }
    if (plan.changes.length === 0 && !workflowRequirements) return view
    const bound = plan.changes.length
      ? reviewedFolderRules(current.file, resourceBindings, previousBindings)
      : current.file
    const rules = workflowRequirements
      ? { ...bound, workflowRequirements }
      : bound
    const committed = yield* (yield* SpaceRulesService)
      .commit({
        personId: actor.contextIdentityId,
        spaceId: view.spaceId,
        author: { kind: "person" },
        rules,
        files,
        base: { digest: current.revision.digest },
        expectedVersionId: view.revision,
        reviewedBindings: resourceBindings,
        operationId: resourceRevision(plan),
      })
      .pipe(
        Effect.mapError((error) =>
          error.code === "base_changed" || error.code === "changed_elsewhere"
            ? stale()
            : resourceFailure("denied", error.message),
        ),
      )
    if (!committed.applied)
      return yield* Effect.fail(
        resourceFailure(
          "denied",
          "The Space refused the proposed binding change.",
        ),
      )
    return (yield* resourceState(actor, view.spaceId)).view
  })
}
