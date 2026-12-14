import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js"
import { canonicalJson } from "@outer/utils/canonical-json"
import { SpaceIdSchema } from "@outer/gate/contracts/folder-space"
import { TaskFolderNameSchema } from "@outer/gate/contracts/space-folders"
import { SavedProgramNameSchema } from "@outer/gate/contracts/task-execution"
import { RuntimePackRequirementProjectionSchema } from "@outer/gate/contracts/runtime-packs"
import { Schema, Struct } from "effect"
import { Digest, Id, Path, sortedUnique } from "#space-resources/common.js"

const portableName = Id.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,127}$/iu),
)
const operation = Schema.Struct({
  pluginId: portableName,
  address: Id.check(Schema.isPattern(/^[a-z0-9][a-z0-9._:/-]{0,251}$/iu)),
})
const requirement = {
  saved: SavedProgramNameSchema,
  folders: Schema.Array(TaskFolderNameSchema).check(
    Schema.isMaxLength(128),
    Schema.makeFilter(sortedUnique),
  ),
  operations: Schema.optionalKey(
    Schema.Array(operation).check(Schema.isMaxLength(128)),
  ),
  commands: Schema.optionalKey(
    Schema.Array(portableName).check(
      Schema.isMaxLength(64),
      Schema.makeFilter(sortedUnique),
    ),
  ),
  runtimePacks: Schema.optionalKey(
    Schema.Array(
      Schema.Struct(
        Struct.omit(RuntimePackRequirementProjectionSchema.fields, ["usage"]),
      ),
    ).check(
      Schema.isMaxLength(64),
      Schema.makeFilter((packs) =>
        new Set(packs.map((p) => p.entrypoint)).size === packs.length
          ? undefined
          : "Each Runtime Pack must have a distinct entrypoint.",
      ),
    ),
  ),
}

const uniqueNames = (workflows: readonly { readonly saved: string }[]) =>
  new Set(workflows.map((workflow) => workflow.saved)).size === workflows.length
    ? undefined
    : "Select each saved workflow once."

export const SpaceTemplateExportSchema = Schema.Struct({
  spaceId: SpaceIdSchema,
  revision: Id,
  includeInstalled: Schema.optionalKey(Schema.Literal(true)),
  workflows: Schema.Array(Schema.Struct(requirement)).check(
    Schema.isMaxLength(16),
    Schema.makeFilter(uniqueNames),
  ),
})
export type SpaceTemplateExport = typeof SpaceTemplateExportSchema.Type

const source = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(262144),
)
const helper = Schema.Struct({
  path: Path.check(
    Schema.isPattern(/^(?:[a-z0-9_-]+\/)*[a-z0-9][a-z0-9._-]*\.ts$/iu),
  ),
  source,
})
const saved = Schema.Struct({
  ...requirement,
  version: Digest,
  source,
  helpers: Schema.Array(helper).check(
    Schema.isMaxLength(15),
    Schema.makeFilter((files) => sortedUnique(files.map((file) => file.path))),
  ),
})
const folder = Schema.Struct({
  alias: TaskFolderNameSchema,
  mode: Schema.Literals(["versioned", "volume"]),
  access: Schema.Literals(["read", "write"]),
  merge: Schema.Boolean,
  publish: Schema.Boolean,
}).check(
  Schema.makeFilter((value) =>
    (value.merge && (value.mode !== "versioned" || value.access !== "write")) ||
    (value.publish && (value.mode !== "volume" || value.access !== "write"))
      ? "A template can only merge a writable Versioned Folder or publish a writable Volume."
      : undefined,
  ),
)

export const InstalledWorkflowRequirementsSchema = Schema.Array(
  Schema.Struct({
    version: Digest,
    bindingDigest: Schema.optionalKey(Digest),
    definition: Schema.Struct(requirement),
    folders: Schema.Array(folder).check(Schema.isMaxLength(128)),
  }),
).check(
  Schema.isMaxLength(256),
  Schema.makeFilter((items) =>
    sortedUnique(items.map((item) => item.definition.saved)),
  ),
)

export const SpaceTemplateSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.space-template.v1"),
  folders: Schema.Array(folder).check(
    Schema.isMaxLength(1000),
    Schema.makeFilter((items) => sortedUnique(items.map((item) => item.alias))),
  ),
  workflows: Schema.Array(saved).check(
    Schema.isMaxLength(16),
    Schema.makeFilter(uniqueNames),
  ),
}).check(
  Schema.makeFilter((template) => {
    const aliases = new Set(template.folders.map((item) => item.alias))
    let bytes = 0
    for (const workflow of template.workflows) {
      if (workflow.folders.some((alias) => !aliases.has(alias)))
        return "Each workflow must declare only aliases in the template."
      for (const file of [workflow, ...workflow.helpers])
        bytes += new TextEncoder().encode(file.source).length
    }
    return bytes > 1048576 ? "The template exceeds 1 MiB." : undefined
  }),
)
export type SpaceTemplate = typeof SpaceTemplateSchema.Type

export const SpaceTemplateReviewSchema = Schema.Struct({
  unresolvedFolders: Schema.Array(TaskFolderNameSchema),
  workflows: Schema.Array(
    Schema.Struct({
      saved: SavedProgramNameSchema,
      version: Digest,
      status: Schema.Literals(["install", "unchanged", "blocked"]),
      missing: Schema.Array(Schema.String),
      runtimeAvailability: Schema.optionalKey(Schema.Literal("check_on_run")),
    }),
  ),
})
export type SpaceTemplateReview = typeof SpaceTemplateReviewSchema.Type

export function workflowTemplateVersion(
  definition: Omit<SpaceTemplate["workflows"][number], "version">,
) {
  return (
    "sha256:" +
    bytesToHex(
      sha256(
        utf8ToBytes(
          canonicalJson({ domain: "outer.portable-workflow.v1", definition }),
        ),
      ),
    )
  )
}
