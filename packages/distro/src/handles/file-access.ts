import { personRef } from "@outer/gate/contracts/context-identity"
import type {
  HandleFileView,
  HandleFilesAskSchema,
} from "@outer/gate/contracts/handles"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SpaceFolderIdSchema } from "@outer/gate/contracts/space-folders"
import { ProgramJobInputFileSchema } from "@outer/gate/contracts/space-resources"
import type { TaskView } from "@outer/gate/contracts/task"
import { Effect, Option, Schema } from "effect"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  taskResourceGuide,
  resourceRevision,
} from "#outer/spaces/resource-authority"

type Folder = HandleFileView["folders"][number]

export function handleFileView(
  task: TaskView,
  query?: Pick<typeof HandleFilesAskSchema.Type, "aliases" | "resources">,
) {
  return Effect.gen(function* () {
    const owner = personRef(task.identity.personId)
    const guide = yield* taskResourceGuide(owner, task.identity.spaceId)
    const repository = yield* SpaceFolderRepository
    const folders: Folder[] = []
    const grants: string[] = []
    const active = task.folderBindings.bindings.filter(
      (item) => item.status === "active",
    )
    for (const item of active) {
      const id = yield* Schema.decodeUnknownEffect(SpaceFolderIdSchema)(
        item.folderId,
      )
      const folder = yield* repository
        .getTaskBoundFolder(owner, task.taskId, id)
        .pipe(Effect.option)
      if (Option.isNone(folder) || folder.value.status !== "active") continue
      const principal = yield* repository.ownerForFolder(id).pipe(Effect.option)
      if (Option.isNone(principal)) continue
      const resource = resourceRevision({
        schemaVersion: "outer.resource-ref.v1",
        kind: "folder",
        owner: principal.value,
        providerId: folder.value.kindId,
        id: item.folderId,
      })
      folders.push({
        alias: item.folderName,
        resource,
        mode: "versioned",
        folderId: item.folderId,
        native: true,
        primary: item.folderId === task.folderBindings.primaryFolderId,
      })
      grants.push(item.grantReceiptId)
    }
    for (const { stamp, mode, alias, actions } of guide.bindings) {
      const ref = stamp.resource
      if (
        !actions.includes("read") ||
        !ownerPrincipalRefsEqual(ref.owner, owner)
      )
        continue
      if (mode === "versioned") {
        const folder = yield* repository.get(owner, ref.id).pipe(Effect.option)
        if (
          Option.isNone(folder) ||
          folder.value.status !== "active" ||
          (folder.value.boundaryRequirement &&
            !folders.some((item) => item.folderId === ref.id))
        )
          continue
      }
      const resource = resourceRevision(ref)
      const prior = folders.find((item) => item.alias === alias)
      if (prior) {
        if (prior.resource !== resource)
          folders.splice(folders.indexOf(prior), 1)
        continue
      }
      folders.push({
        resource,
        alias,
        mode,
        folderId: ref.id,
        native: false,
        primary: false,
      })
      grants.push(stamp.grantRevision)
    }
    folders.sort(
      (a, b) =>
        Number(b.native) - Number(a.native) || a.alias.localeCompare(b.alias),
    )
    const workspace = resourceRevision({
      task: task.taskId,
      person: task.identity.personId,
      space: task.identity.spaceId,
    })
    const revision = resourceRevision({
      workspace,
      folders,
      grants: grants.sort(),
      rules: guide.revision,
      binding: task.folderBindings.revision,
    })
    const selected = query
      ? folders.filter(
          (folder) =>
            query.resources.includes(folder.resource) ||
            query.aliases.includes(folder.alias) ||
            (folder.primary && query.aliases.length > 0),
        )
      : folders
    return { workspace, revision, folders: selected } satisfies HandleFileView
  })
}

const decode = Schema.decodeUnknownOption(ProgramJobInputFileSchema)
const canonical = Schema.is(ProgramJobInputFileSchema.fields.path)
const keys = [
  "path",
  "file",
  "file_path",
  "filePath",
  "target",
  "paths",
  "files",
]
type FileInput = Readonly<Record<string, Schema.Json>>

export function observedPaths(input: FileInput) {
  const result: Array<string | typeof ProgramJobInputFileSchema.Type> = []
  const push = (item: Schema.Json) => {
    if (typeof item === "string") {
      const path = item.startsWith("/folders/")
        ? item.slice(9)
        : item.replace(/^\.\//u, "")
      if (canonical(path)) result.push(path)
      return
    }
    const typed = decode(item)
    if (Option.isSome(typed)) result.push(typed.value)
    else if (
      item &&
      typeof item === "object" &&
      !Array.isArray(item) &&
      "path" in item &&
      typeof item.path === "string" &&
      !("alias" in item) &&
      canonical(item.path)
    )
      result.push(item.path)
  }
  if ("alias" in input && "path" in input) push(input)
  else
    for (const key of keys) {
      const value = input[key]
      if (Array.isArray(value))
        for (const item of value.slice(0, 256)) push(item)
      else if (value !== undefined) push(value)
    }
  return result.slice(0, 256)
}

export function activeFiles(
  paths: ReturnType<typeof observedPaths>,
  view: HandleFileView,
) {
  return paths.flatMap((item) => {
    if (typeof item !== "string") {
      const folder = view.folders.find((folder) => folder.alias === item.alias)
      if (!folder || (item.mode && item.mode !== folder.mode)) return []
      return [{ resource: folder.resource, path: item.path }]
    }
    const i = item.indexOf("/")
    const name = item.slice(0, i)
    const folder =
      i > 0
        ? view.folders.find(
            (folder) =>
              folder.native &&
              (folder.alias === name ||
                encodeURIComponent(folder.folderId) === name),
          )
        : undefined
    if (folder) return [{ resource: folder.resource, path: item.slice(i + 1) }]
    const primary = view.folders.find((folder) => folder.primary)
    return [{ resource: primary?.resource ?? view.workspace, path: item }]
  })
}
