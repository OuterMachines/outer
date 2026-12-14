import {
  ToolProgramBudget,
  type ProgramReplayCapture,
} from "@outer/services/execution-surface"
import { createHash } from "node:crypto"
import {
  prepareCryoModules,
  CryoModulePlanSchema,
  CryoModuleSyntaxError,
} from "@outermachines/cryo"
import {
  SpaceProgramRunInputSchema,
  type SpaceProgramRunInput,
} from "@outer/gate/contracts/space-resources"
import {
  type ProgramPlaceHost,
  WORKFLOW_MODULE_PREFIX,
  WorkflowModules,
  workflowSourceBytes,
  workflowFileCount,
} from "@outer/services/execution-surface/runtime"
import {
  programGraphLoader,
  invalidProgramSource as invalid,
  type ProgramSourceError as SourceError,
} from "@outer/services/execution-surface/program-graph"
import { Effect, Schema } from "effect"
import ts from "typescript"

const bytes = new TextEncoder()
const validFile = Schema.is(SpaceProgramRunInputSchema)
const compilerOptions = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2022,
  verbatimModuleSyntax: true,
  isolatedModules: true,
}

const loadGraph = programGraphLoader(ts)

const placesVersion = "outer.places.v1"
const placesHostSha256 = createHash("sha256")
  .update(JSON.stringify(["tools", placesVersion]))
  .digest("hex")
const scriptVersion = "outer.runtime.v1"
export const CapturedModules = Schema.Struct({
  plan: CryoModulePlanSchema,
  budget: Schema.optionalKey(ToolProgramBudget),
  workflow: Schema.Boolean,
})
export type CapturedModules = typeof CapturedModules.Type

const currentTools = Schema.Struct({
  sdk: Schema.Literal(placesVersion),
})
export function isLegacyProgram(
  modules: CapturedModules | undefined,
  capture?: unknown,
) {
  return !modules && !Schema.is(currentTools)(capture)
}

export function isCompatibleProgramHost(modules: CapturedModules) {
  return modules.plan.identity.hostSha256 === placesHostSha256
}

export function buildGuestProgramSource(code: string): string {
  return [
    "(async () => {",
    code,
    "})().then((value) => {",
    "  const checked = (() => {",
    "    const seen = new Set();",
    "    const visit = (current, label) => {",
    "      if (current === null || typeof current === 'boolean' || typeof current === 'string') return current;",
    "      if (typeof current === 'number') {",
    "        if (!Number.isFinite(current)) throw new TypeError(label + ' cannot contain non-finite numbers.');",
    "        return current;",
    "      }",
    "      if (typeof current !== 'object') throw new TypeError(label + ' must be plain JSON data.');",
    "      if (seen.has(current)) throw new TypeError(label + ' cannot contain circular references.');",
    "      seen.add(current);",
    "      if (Array.isArray(current)) {",
    "        const out = current.map((item) => visit(item, label));",
    "        seen.delete(current);",
    "        return out;",
    "      }",
    "      const proto = Object.getPrototypeOf(current);",
    "      if (proto !== Object.prototype && proto !== null) throw new TypeError(label + ' must be plain JSON data.');",
    "      const out = {};",
    "      for (const [k, v] of Object.entries(current)) {",
    "        if (v !== undefined) out[k] = visit(v, label);",
    "      }",
    "      seen.delete(current);",
    "      return out;",
    "    };",
    "    return visit(value === undefined ? null : value, 'Tool Program result');",
    "  })();",
    "  return JSON.stringify({ value: checked });",
    "})",
  ].join("\n")
}

function nativeModules(
  entry: string,
  files: ReadonlyMap<string, { readonly source: string }>,
  workflow: boolean,
  budget: ToolProgramBudget | undefined,
) {
  return Effect.try({
    try: () => ({
      workflow,
      ...(budget ? { budget } : {}),
      plan: prepareCryoModules(
        {
          entry,
          files: Object.fromEntries(
            [...files].map(([name, file]) => [name, file.source]),
          ),
        },
        {
          hostSha256: placesHostSha256,
          launcher:
            "import __main from " +
            JSON.stringify(entry) +
            ";\nexport default await " +
            buildGuestProgramSource("return await __main(input);"),
        },
      ),
    }),
    catch: (error) => {
      if (
        error instanceof CryoModuleSyntaxError &&
        files.has(error.location.source)
      )
        return invalid(
          error.diagnostic.split("\n")[0]!.slice(0, 240),
          error.location,
        )
      return invalid(
        error instanceof Error
          ? error.message.slice(0, 360)
          : "Invalid static program graph.",
      )
    },
  })
}

type PreviousProgram = {
  readonly frozen?: ProgramReplayCapture
  readonly historical: boolean
  readonly recording: boolean
}

export function captureProgram(
  request: SpaceProgramRunInput,
  host: ProgramPlaceHost | undefined,
  signal: AbortSignal,
  workflow = false,
  previous?: PreviousProgram,
) {
  const frozen = previous?.frozen
  if (frozen) {
    if (frozen.host !== placesVersion && frozen.host !== scriptVersion)
      return Effect.fail(
        invalid(
          "The saved program used a retired development host. Review its recorded effects and receipts before starting a new run.",
        ),
      )
    const saved = request.source?.startsWith(WORKFLOW_MODULE_PREFIX) === true
    if (
      frozen.compiler !== ts.version ||
      !Object.hasOwn(frozen.files, frozen.entry) ||
      (frozen.entry !== "inline.ts" && !validFile({ file: frozen.entry })) ||
      (!saved && (request.file ?? "inline.ts") !== frozen.entry)
    )
      return Effect.fail(
        invalid(
          "The original program needs another compiler or entrypoint. Review its previous effects before retrying.",
        ),
      )
    return captureGraph(
      {
        file: frozen.entry,
        ...("input" in frozen ? { input: frozen.input } : {}),
      },
      (path) =>
        Object.hasOwn(frozen.files, path)
          ? Effect.succeed(frozen.files[path]!)
          : Effect.fail(invalid("Missing frozen program module.")),
      workflow || saved,
      previous,
    )
  }
  if (request.source?.startsWith(WORKFLOW_MODULE_PREFIX)) {
    const data = request.source.slice(WORKFLOW_MODULE_PREFIX.length)
    return Schema.decodeUnknownEffect(Schema.fromJsonString(WorkflowModules), {
      onExcessProperty: "error",
    })(data).pipe(
      Effect.mapError(() => invalid("Malformed saved workflow.")),
      Effect.flatMap(({ entry, files }) => {
        if (
          !validFile({ file: entry }) ||
          Object.keys(files).length > workflowFileCount
        )
          return Effect.fail(invalid("Invalid workflow entrypoint."))
        return captureGraph(
          { file: entry },
          (path) =>
            Object.hasOwn(files, path)
              ? Effect.succeed(files[path]!)
              : Effect.fail(invalid("Missing captured module " + path)),
          true,
          previous,
        )
      }),
    )
  }
  const read =
    request.file === undefined ? undefined : host?.sourceReader?.(signal)
  return captureGraph(
    request,
    read === undefined
      ? undefined
      : (path, remaining) =>
          Effect.tryPromise({
            try: () => read(path, remaining),
            catch: () =>
              invalid(
                "Cannot capture " +
                  path +
                  " in the current Place. Check the file, checkout and read access.",
              ),
          }),
    workflow,
    previous,
  )
}

function captureGraph(
  request: SpaceProgramRunInput,
  read?: (
    path: string,
    remaining: number,
  ) => Effect.Effect<string, SourceError>,
  workflow = false,
  previous?: PreviousProgram,
) {
  return Effect.gen(function* () {
    const supplied = request.input
    if (
      supplied !== undefined &&
      bytes.encode(JSON.stringify(supplied)).length > workflowSourceBytes
    )
      return yield* invalid("Program input exceeds 256 KiB.")
    const graph = yield* loadGraph(request, read, workflow)
    const { entry, files, paths, moduleEntry, budget } = graph
    const frozen = previous?.frozen
    if (frozen && Object.keys(frozen.files).length !== files.size)
      return yield* invalid(
        "The frozen program graph changed. Review prior effects.",
      )
    if (
      moduleEntry &&
      (graph.legacy ||
        (frozen && frozen.host === scriptVersion) ||
        (!frozen && previous?.historical))
    )
      return yield* invalid(
        "This module requires an incompatible tool surface. Review prior effects and use tools.search() to find current operations.",
      )
    const legacy =
      !moduleEntry &&
      (frozen
        ? frozen.host === scriptVersion
        : graph.legacy || previous?.historical || previous?.recording)
    const modules = moduleEntry
      ? yield* nativeModules(entry, files, workflow, budget)
      : undefined
    const code = files.get(entry)!.source
    const capture = {
      entry,
      files: Object.fromEntries(files),
      paths: [...paths],
      compiler: ts.version,
      compilerOptions,
      sdk: legacy ? scriptVersion : placesVersion,
      input: supplied,
    }
    return { code, capture, modules }
  })
}
