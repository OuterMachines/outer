import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  type SpaceTemplate,
  type SpaceTemplateExport,
  type SpaceTemplateReview,
  type SpaceResourceView,
  SpaceTemplateSchema,
  workflowTemplateVersion,
} from "@outer/gate/contracts/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import {
  SAVED_PROGRAMS_DIRECTORY,
  savedProgramPath,
} from "@outer/gate/contracts/task-execution"
import { Effect, Schema } from "effect"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import type { SpaceRulesView } from "#outer/spaces/space-rules"
import { captureWorkflowModules } from "#outer/task/core/saved-program"
import {
  resourceFailure,
  resourceState,
} from "#outer/spaces/resource-authority"
import {
  decodeInstalled,
  installedRequirements,
  matchesFolder,
  installedBindingDigest,
  installedBindingsMatch,
  missingOperations,
  portableWorkflow,
} from "#outer/spaces/workflow-requirements"

const invalid = () =>
  resourceFailure(
    "invalid_request",
    "Select a portable saved TypeScript workflow and only its relative helpers. Remove private identities, credentials and machine-specific paths.",
  )
const unavailable = () =>
  resourceFailure(
    "unavailable",
    "The current Space files or tool permissions could not be confirmed.",
  )
const stale = () =>
  resourceFailure(
    "stale_revision",
    "The Space changed during export. Review its latest bindings.",
  )
const typedPath = (name: string) => savedProgramPath(name).slice(0, -3) + ".ts"
const root = "folder/" + SAVED_PROGRAMS_DIRECTORY + "/"
type PortableWorkflow = SpaceTemplate["workflows"][number]

function includesPrivateData(
  workflow: PortableWorkflow,
  actor: ContextIdentityRef,
  view: SpaceResourceView,
) {
  const privateValues = [
    actor.contextIdentityId,
    view.spaceId,
    view.revision,
    ...view.bindings.flatMap(({ stamp }) => [
      stamp.resource.id,
      stamp.bindingRevision,
      stamp.grantRevision,
    ]),
  ]
  const sensitive =
    /(?:\b[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\b|\b(?:computer|context_identity|account|folder|credential|space|volume|grant|person|device|task|attempt|plugin-account|binding|session)[_:][\w-]{8,}|\b(?:bearer\s+|authorization\s*:|(?:password|secret|api[_-]?key|access[_-]?token|credential)\s*["']?\s*[:=]\s*["'\x60])|(?:ssh|https?|file|vault|wss?):\/\/|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:^|[\s"'=\x60])(?:~\/|\/(?:Users|Volumes|private|tmp|var|home|mnt|root|etc|opt|usr|Applications|srv|run)\/|[a-z]:[\\/])|\b[\w.-]+\.(?:local|outer)\b|\.outer\/(?:env|secrets|accounts)(?:\/|\b))/iu
  if (
    workflow.operations?.some((operation) => operation.address.includes("://"))
  )
    return true
  const parts = [
    workflow.saved,
    ...workflow.folders,
    ...(workflow.commands ?? []),
    ...(workflow.operations ?? []).flatMap((op) => [op.address, op.pluginId]),
    ...(workflow.runtimePacks ?? []).flatMap((pack) => [
      pack.packId,
      pack.entrypoint,
      pack.versionRange,
    ]),
    workflow.source,
    ...workflow.helpers.flatMap((file) => [file.source, file.path]),
  ]
  return parts.some(
    (text) =>
      sensitive.test(text) ||
      privateValues.some((value) => value.length >= 8 && text.includes(value)),
  )
}

export function exportSpaceTemplate(
  actor: ContextIdentityRef,
  selection: SpaceTemplateExport,
) {
  return Effect.gen(function* () {
    const { view, current } = yield* resourceState(actor, selection.spaceId)
    if (view.revision !== selection.revision) return yield* Effect.fail(stale())
    const workflows: PortableWorkflow[] = []
    const read = yield* pinnedTarget(current)
    if (selection.includeInstalled && selection.workflows.length)
      return yield* Effect.fail(invalid())
    const installed = selection.includeInstalled
      ? yield* installedRequirements(current)
      : []
    if (installed.length > 16)
      return yield* Effect.fail(
        resourceFailure(
          "invalid_request",
          "Select up to 16 installed workflows to export at a time.",
        ),
      )
    const selected = installed.length
      ? installed.map((item) => item.definition)
      : selection.workflows
    const requirements = new Map<string, SpaceTemplate["folders"][number]>()
    for (const requirement of selected) {
      const entry = "folder/" + typedPath(requirement.saved)
      if (yield* read(savedProgramPath(requirement.saved)))
        return yield* Effect.fail(invalid())
      const modules = yield* captureWorkflowModules(entry, (path) =>
        read(path.slice("folder/".length)),
      ).pipe(Effect.mapError(invalid))
      const workflow = portableWorkflow(requirement, modules)
      if (!workflow) return yield* Effect.fail(invalid())
      if (includesPrivateData(workflow, actor, view))
        return yield* Effect.fail(invalid())
      const known = installed.find(
        (held) => held.definition.saved === requirement.saved,
      )
      if (known) {
        if (
          known.version !== workflow.version ||
          !installedBindingsMatch(known, view.bindings)
        )
          return yield* Effect.fail(stale())
        for (const folder of known.folders) {
          const held = requirements.get(folder.alias)
          if (held && canonicalJson(held) !== canonicalJson(folder))
            return yield* Effect.fail(stale())
          requirements.set(folder.alias, folder)
        }
      }
      workflows.push(workflow)
    }
    const names = installed.length
      ? [...requirements.keys()].sort()
      : view.bindings
          .filter(
            (item) =>
              !selected.length ||
              selected.some((spec) => spec.folders.includes(item.alias)),
          )
          .map((item) => item.alias)
          .sort()
    const template = yield* Schema.decodeUnknownEffect(SpaceTemplateSchema, {
      onExcessProperty: "error",
    })({
      schemaVersion: "outer.space-template.v1",
      folders: names.map((alias) => {
        const declared = requirements.get(alias)
        if (declared) return declared
        const item = view.bindings.find((binding) => binding.alias === alias)!
        return {
          alias,
          mode: item.mode,
          access: item.actions.includes("stage") ? "write" : "read",
          merge: item.actions.includes("merge"),
          publish: item.actions.includes("publish"),
        }
      }),
      workflows,
    }).pipe(Effect.mapError(invalid))
    const { view: latest } = yield* resourceState(actor, selection.spaceId)
    if (
      latest.revision !== view.revision ||
      canonicalJson(latest.bindings) !== canonicalJson(view.bindings)
    )
      return yield* Effect.fail(stale())
    return template
  })
}

function checkedFiles(
  workflow: PortableWorkflow,
  actor: ContextIdentityRef,
  view: SpaceResourceView,
) {
  return Effect.gen(function* () {
    const { version, ...definition } = workflow
    if (
      workflowTemplateVersion(definition) !== version ||
      includesPrivateData(workflow, actor, view)
    )
      return yield* Effect.fail(invalid())
    const entry = "folder/" + typedPath(workflow.saved)
    const files = new Map([
      [entry, workflow.source],
      ...workflow.helpers.map(
        (file) => [root + file.path, file.source] as const,
      ),
    ])
    if (files.size !== workflow.helpers.length + 1)
      return yield* Effect.fail(invalid())
    const graph = yield* captureWorkflowModules(entry, (path) => {
      const content = files.get(path)
      return Effect.succeed(content ? { content } : null)
    }).pipe(Effect.mapError(invalid))
    if (Object.keys(graph.files).length !== files.size)
      return yield* Effect.fail(invalid())
    return [...files].map(([path, content]) => ({
      path: path.slice("folder/".length),
      content,
    }))
  })
}

function pinnedTarget(current: SpaceRulesView) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const folderId = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
      current.revision.folderId,
    )
    const versionId = yield* Schema.decodeUnknownEffect(
      SpaceFolderVersionIdSchema,
    )(current.revision.versionId)
    const version = yield* repository.getVersion(current.owner, versionId)
    if (version.ref.folderId !== folderId)
      return yield* Effect.fail(unavailable())
    const runtime = yield* SpaceFolderRuntimeService
    return (path: string) =>
      runtime
        .spaceFolderFile({ version, path })
        .pipe(Effect.mapError(unavailable))
  }).pipe(Effect.mapError(unavailable))
}

export function planTemplateFiles(
  actor: ContextIdentityRef,
  current: SpaceRulesView,
  view: SpaceResourceView,
  template: SpaceTemplate,
  projected: readonly SpaceResourceView["bindings"][number][],
) {
  return Effect.gen(function* () {
    const unresolvedFolders = template.folders
      .filter((folder) => !matchesFolder(folder, projected))
      .map((folder) => folder.alias)
    const installed = yield* installedRequirements(current)
    const records = new Map(
      installed.map((item) => [item.definition.saved, item]),
    )
    const entries = new Set(
      template.workflows.map((item) => typedPath(item.saved).toLowerCase()),
    )
    const files = new Map<string, string>()
    const resolved = new Map<string, string>()
    const workflows: SpaceTemplateReview["workflows"][number][] = []
    const blocked = new Set(
      yield* missingOperations(
        actor.contextIdentityId,
        current.spaceSlug,
        template.workflows.flatMap((item) => item.operations ?? []),
      ),
    )
    const read = yield* pinnedTarget(current)
    for (const item of template.workflows) {
      const sources = yield* checkedFiles(item, actor, view)
      const missing = item.folders
        .filter((alias) => unresolvedFolders.includes(alias))
        .map((alias) => "folder:" + alias)
      for (const operation of item.operations ?? [])
        if (blocked.has(operation))
          missing.push("tool:" + operation.pluginId + "/" + operation.address)
      const writes = []
      for (const file of sources) {
        const key = file.path.toLowerCase()
        if (entries.has(key) && file.path !== typedPath(item.saved))
          return yield* Effect.fail(invalid())
        const previous = resolved.get(key)
        if (
          previous !== undefined &&
          previous !== file.path + "\0" + file.content
        )
          return yield* Effect.fail(invalid())
        resolved.set(key, file.path + "\0" + file.content)
        const existing = yield* read(file.path)
        const shadow =
          file.path === typedPath(item.saved) &&
          (yield* read(savedProgramPath(item.saved)))
        if (shadow || (existing && existing.content !== file.content))
          missing.push(
            "conflict:" + file.path.slice(SAVED_PROGRAMS_DIRECTORY.length + 1),
          )
        else if (!existing) writes.push(file)
      }
      const {
        source: _source,
        helpers: _helpers,
        version,
        ...definition
      } = item
      const folders = template.folders.filter((folder) =>
        item.folders.includes(folder.alias),
      )
      const declaration = {
        version,
        definition,
        folders,
        bindingDigest: installedBindingDigest(folders, projected),
      }
      const existing = records.get(item.saved)
      const changed =
        !existing || canonicalJson(existing) !== canonicalJson(declaration)
      if (!missing.length) {
        for (const file of writes) files.set(file.path, file.content)
        records.set(item.saved, declaration)
      }
      workflows.push({
        saved: item.saved,
        version: item.version,
        status: missing.length
          ? "blocked"
          : writes.length || changed
            ? "install"
            : "unchanged",
        missing,
        ...(item.commands?.length || item.runtimePacks?.length
          ? { runtimeAvailability: "check_on_run" as const }
          : {}),
      })
    }
    const workflowRequirements = workflows.some(
      (workflow) => workflow.status === "install",
    )
      ? yield* decodeInstalled(
          [...records.values()].sort((a, b) =>
            a.definition.saved < b.definition.saved
              ? -1
              : a.definition.saved > b.definition.saved
                ? 1
                : 0,
          ),
        ).pipe(Effect.mapError(invalid))
      : undefined
    return {
      workflowRequirements,
      review: { unresolvedFolders, workflows },
      files: [...files].map(([path, content]) => ({ path, content })),
    }
  })
}
