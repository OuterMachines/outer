import { SpaceToolSearchInputSchema } from "@outer/gate/contracts/space-resources"
import { TaskHandlesOverrideSchema } from "@outer/gate/contracts/handles"
import { StoredToolFileSchema } from "@outer/gate/contracts/task-files"
import { LlmProgramRequestSchema } from "#services/model/llm"
import {
  ProgramVolumeDetailsSchema,
  ProgramVolumeListSchema,
  ProgramVolumeListingSchema,
  ProgramFolderListSchema,
  ProgramFolderStageSchema,
  ProgramFolderFinishSchema,
  ProgramFolderListingSchema,
  ProgramFolderFileSchema,
  ProgramJobInputSchema,
  RunnerJobResultSchema,
  RunnerPlaceListResultSchema,
  type RunnerPlaceListResult,
} from "#services/sandbox/runner-rpc"
import { programResourceOptions } from "#services/sandbox/program-resources"
import { Schema } from "effect"
import {
  ProgramReadRequest,
  ProgramWriteRequest,
  type ToolExecutionJsonSchema,
} from "#services/execution-surface/runtime"

export type ProgramAccess = {
  readonly operations: ReadonlyArray<string>
  readonly resources?: RunnerPlaceListResult["resources"]
  readonly waitForChild?: boolean
  readonly jobs?: boolean
  readonly preview?: boolean
}

export type NativeProgramOperation = {
  readonly path: string
  readonly description: string
  readonly effects: "read_only" | "mutating"
  readonly inputSchema: ToolExecutionJsonSchema
  readonly outputSchema: ToolExecutionJsonSchema
  readonly stream?: boolean
}

const text = { type: "string" }
const object = (
  properties: ToolExecutionJsonSchema,
  required = Object.keys(properties),
) => ({
  type: "object",
  properties,
  required,
  additionalProperties: false,
})
const array = (items: ToolExecutionJsonSchema) => ({ type: "array", items })
function schema(input: Schema.Top): ToolExecutionJsonSchema {
  const doc = Schema.toJsonSchemaDocument(input)
  return {
    ...doc.schema,
    ...(Object.keys(doc.definitions).length && { $defs: doc.definitions }),
  }
}
const receipt = RunnerJobResultSchema.members[3].fields
export const completedToolReceipt = schema(
  Schema.Struct({
    ok: receipt.ok,
    receiptId: receipt.receiptId,
    computerId: receipt.computerId,
    placeId: receipt.placeId,
    revision: receipt.revision,
    state: Schema.Literal("completed"),
    independent: receipt.independent,
    resources: receipt.resources,
    outputs: Schema.Record(Schema.String, receipt.outputs.value),
  }),
)
export const completedToolContent = schema(
  Schema.Array(
    Schema.Union([
      Schema.Struct({
        type: Schema.Literals(["text", "input_text"]),
        text: Schema.String,
      }),
      StoredToolFileSchema,
    ]),
  ),
)

function aliases(values: string[]) {
  return values.length ? Schema.Literals(values) : Schema.Never
}
const handle = object({ taskId: text, key: text })

function fileInput(
  {
    kind: _,
    ...fields
  }:
    | (typeof ProgramJobInputSchema.members)[0]["fields"]
    | typeof ProgramFolderListSchema.fields
    | typeof ProgramFolderStageSchema.fields
    | typeof ProgramFolderFinishSchema.fields,
  inputs: string[],
) {
  return schema(Schema.Struct({ ...fields, alias: aliases(inputs) }))
}
export function nativeProgramOperations(
  access: ProgramAccess,
  available: ReadonlySet<string>,
): NativeProgramOperation[] {
  const result: NativeProgramOperation[] = []
  function add(
    path: string,
    description: string,
    inputSchema: ToolExecutionJsonSchema,
    outputSchema: ToolExecutionJsonSchema,
    effects: "read_only" | "mutating" = "read_only",
    stream = false,
  ) {
    result.push({
      path: "tools." + path,
      description,
      inputSchema,
      outputSchema,
      effects,
      stream,
    })
  }
  const allowed = new Set(access.operations)
  const { rows, inputs, volumes, stage, merge, publish } =
    programResourceOptions(access.resources)
  if (access.resources) {
    const bindings = schema(RunnerPlaceListResultSchema.fields.resources)
    add(
      "resources.list",
      "Current scoped Folder and Volume resource bindings, aliases and permitted actions (returns [] when only workspace Folders in cwd are attached).",
      object({}),
      bindings,
    )
  }
  if (access.jobs && allowed.has("read") && inputs.length)
    add(
      "files.read",
      "Read up to 12288 bytes from an authorized file. Pin the returned revision when continuing at nextOffset.",
      fileInput(ProgramJobInputSchema.members[0].fields, inputs),
      schema(RunnerJobResultSchema.members[0].fields.page),
    )
  if (access.jobs) {
    if (allowed.has("read") && volumes.length) {
      add(
        "volumes.list",
        "List the Volume aliases this Task can read. Follow nextCursor with cursor. To browse files, use tools.files.list.",
        schema(ProgramVolumeListSchema),
        schema(ProgramVolumeListingSchema),
      )
      add(
        "volumes.describe",
        "Inspect the writer computer, generation and verified replica computers of a Volume. Only the signed-in owner can change hosting.",
        schema(Schema.Struct({ alias: aliases(volumes) })),
        schema(ProgramVolumeDetailsSchema),
      )
    }
    if (allowed.has("read") && inputs.length)
      add(
        "files.list",
        "Browse one directory in an authorized Folder or Volume. Omit path for its root. Continue with nextCursor as cursor.",
        fileInput(ProgramFolderListSchema.fields, inputs),
        schema(ProgramFolderListingSchema),
      )
    if (allowed.has("run")) {
      const output = schema(ProgramFolderFileSchema)
      if (stage.length)
        add(
          "files.stage",
          "Stage up to 12288 bytes without changing the published file. Set expected to {kind:'revision',value:revision} from files.read to replace a file. The default requires an absent path.",
          fileInput(ProgramFolderStageSchema.fields, stage),
          output,
          "mutating",
        )
      const versioned = rows
        .filter((row) => row.mode === "versioned" && merge.includes(row.alias))
        .map((row) => row.alias)
      const publishable = rows
        .filter((row) => row.mode === "volume" && publish.includes(row.alias))
        .map((row) => row.alias)
      if (versioned.length)
        add(
          "files.merge",
          "Merge an approved stage into a Versioned Folder after checking its base.",
          fileInput(ProgramFolderFinishSchema.fields, versioned),
          output,
          "mutating",
        )
      if (publishable.length)
        add(
          "files.publish",
          "Publish an approved stage to a Volume only if the expected revision still matches.",
          fileInput(ProgramFolderFinishSchema.fields, publishable),
          output,
          "mutating",
        )
    }
  }
  if (allowed.has("read"))
    add(
      "files.readText",
      "Read text in this Attempt’s selected Place. Name a Place for this read only.",
      schema(ProgramReadRequest),
      text,
    )
  if (allowed.has("run")) {
    add(
      "files.writeText",
      "Write text in this Attempt’s selected Place. Name a Place for this write only.",
      schema(ProgramWriteRequest),
      { type: "null" },
      "mutating",
    )
    if (access.jobs) {
      add(
        "places.lookup",
        "Check an executable basename on an eligible Place. For a command use run(command) or place(selector).run(command, options).",
        object({
          command: {
            type: "array",
            prefixItems: [text],
            items: false,
            minItems: 1,
            maxItems: 1,
          },
        }),
        { enum: ["present", "absent", "unknown"] },
      )
    }
  }
  if (available.has("tools.tasks.create")) {
    add(
      "tasks.spawn",
      "Create an independent child. Use placement auto for capacity-aware distribution, or pin a Place. Use handles.inherit to opt out or handles.detach to exclude specific inherited handles.",
      {
        ...object(
          {
            goal: text,
            placement: { const: "auto" },
            place: text,
            key: text,
            handles: schema(Schema.Struct(TaskHandlesOverrideSchema.fields)),
          },
          ["goal"],
        ),
        not: { required: ["placement", "place"] },
      },
      handle,
      "mutating",
    )
  }
  if (access.waitForChild && available.has("tools.tasks.read")) {
    add(
      "tasks.asCompleted",
      "Iterate once per completed child using for await.",
      { ...array(handle), maxItems: 64 },
      object({
        taskId: text,
        outcome: { enum: ["succeeded", "failed", "canceled"] },
        recordedAt: text,
      }),
      "read_only",
      true,
    )
  }
  if (access.preview)
    add(
      "workflows.preview",
      "Review a saved workflow proposal without running its effects.",
      object({ file: text, input: {} }, ["file"]),
      object({
        file: text,
        modules: array(object({ file: text, digest: text })),
        status: text,
        operations: array({ type: "object", additionalProperties: true }),
        missing: array(text),
        result: {},
      }),
    )
  if (allowed.has("llm"))
    add(
      "llm.ask",
      "Ask this Task's authorized model, or select it with model(alias).ask({prompt}).",
      schema(LlmProgramRequestSchema),
      {},
      "mutating",
    )
  const compact = {
    anyOf: [
      object({ namespace: text, count: { type: "integer" } }),
      object({ name: text, path: text, description: text }),
      object({ path: text, signature: text, description: text }, [
        "path",
        "signature",
      ]),
    ],
  }
  add(
    "search",
    "List authorized namespaces with no arguments, list operations by namespace, or find signatures by query or exact paths. Pass cursor alongside the same filters to continue.",
    schema(SpaceToolSearchInputSchema),
    object(
      {
        items: array(compact),
        nextCursor: text,
      },
      ["items"],
    ),
  )
  add(
    "search.describe",
    "Describe one authorized operation with its signature, effects and examples.",
    object({ path: text }),
    object({
      path: text,
      description: text,
      signature: text,
      effects: { enum: ["read_only", "mutating", "unknown"] },
      examples: array(text),
    }),
  )
  return result
}
