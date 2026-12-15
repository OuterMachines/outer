import {
  decodePluginRequirements,
  type PluginRequirements,
} from "@outer/gate/contracts/plugin-dependencies"
import {
  PluginHostDeclarationsSchema,
  type PluginHostDeclarations,
} from "@outer/gate/contracts/plugin-host-declarations"
import { builtinModules } from "node:module"
import type { GatewayJsonValue } from "@outer/gate/contracts/common"
import { pluginApiRefusal } from "@outer/gate/contracts/plugin-runtime-services"
import { prepareTriggerSurfaceContribution } from "@outer/services/trigger"
import * as EffectModule from "effect"
import { Data, Effect, Option, Predicate, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as PluginApi from "#outer-authoring/plugin"
import { OUTER_PLUGIN_API_VERSION } from "#outer-authoring/plugin-api-version"
import { pluginToolRefusal } from "#outer-authoring/plugin-tool-refusal"
import { isPluginDefinition } from "#outer-authoring/runtime"
import type {
  OuterPluginDefinition,
  AuthoringValue,
} from "#outer-authoring/types"

export const PLUGIN_API_MODULE = "@outer/authoring/plugin"
export const SOURCE_PLUGIN_MANIFEST = "package.json"

import {
  PluginLoadDeadline,
  pluginLoadDeadlineText,
  underPluginLoadDeadline,
} from "#outer-authoring/plugin-load-policy"

export const SourcePluginLoadDeadline = PluginLoadDeadline

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".js", ".mjs", ".json"]

export class SourcePluginLoadError extends Data.TaggedError(
  "SourcePluginLoadError",
)<{
  readonly file: string
  readonly message: string
  readonly cause?: AuthoringValue
}> {}

const SourcePluginManifestSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  outer: Schema.Struct({
    entry: Schema.String,
    api: Schema.optional(Schema.String),
  }),
})
export type SourcePluginManifest = {
  readonly name: string | null
  readonly version: string | null
  readonly description: string | null
  readonly entry: string
  readonly api: string
}

const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(SourcePluginManifestSchema),
)

const PLATFORM_MODULES = new Set(
  builtinModules.flatMap((specifier) => [
    specifier,
    specifier.startsWith("node:") ? specifier.slice(5) : `node:${specifier}`,
  ]),
)

function hostModules(): Map<string, Record<string, AuthoringValue>> {
  const modules = new Map<string, Record<string, AuthoringValue>>([
    ["effect", { ...EffectModule }],
    [PLUGIN_API_MODULE, { ...PluginApi }],
  ])
  for (const [name, value] of Object.entries(EffectModule))
    if (Predicate.isObject(value) && /^[A-Z]/u.test(name))
      modules.set(`effect/${name}`, { ...value })
  return modules
}

let hostModulesRegistered: Map<string, Record<string, AuthoringValue>> | null =
  null

function registerHostModules() {
  if (hostModulesRegistered !== null) return hostModulesRegistered
  const modules = hostModules()
  const bun = "Bun" in globalThis ? globalThis.Bun : undefined
  if (bun !== undefined)
    bun.plugin({
      name: "outer-plugin-host-modules",
      setup(build) {
        for (const [specifier, exports] of modules)
          build.module(specifier, () => ({ exports, loader: "object" }))
      },
    })
  hostModulesRegistered = modules
  return modules
}

const evaluations = new Map<
  string,
  {
    readonly prefix: string
    readonly pending: Map<string, true>
    readonly read: (file: string) => Promise<string>
  }
>()
let evaluationPluginRegistered = false
const evaluationSymbol = "outer.source-plugin-evaluation"

function trackEvaluation(root: string) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const bun = globalThis.Bun
    if (!evaluationPluginRegistered) {
      Object.defineProperty(globalThis, Symbol.for(evaluationSymbol), {
        value: (directory: string, file: string, started: boolean) => {
          const held = evaluations.get(directory)
          if (started) held?.pending.set(file, true)
          else held?.pending.delete(file)
        },
      })
      bun.plugin({
        name: "outer-source-plugin-evaluation",
        setup(build) {
          build.onLoad(
            { filter: /\/plugin-sources\/.*\.[cm]?[jt]sx?$/u },
            (args) => {
              const found = [...evaluations].find(([, held]) =>
                args.path.startsWith(held.prefix),
              )
              if (found === undefined)
                return Effect.runPromise(fs.readFileString(args.path)).then(
                  (contents) => ({ contents, loader: "tsx" }),
                )
              const [directory, held] = found
              const file = args.path
                .slice(held.prefix.length)
                .split(path.sep)
                .join("/")
              const signal = `globalThis[Symbol.for(${JSON.stringify(evaluationSymbol)})]`
              const parameters = `${JSON.stringify(directory)}, ${JSON.stringify(file)}`
              return held.read(args.path).then((source) => ({
                contents: `${signal}?.(${parameters}, true);\n${source}\n;${signal}?.(${parameters}, false);`,
                loader: "tsx",
              }))
            },
          )
        },
      })
      evaluationPluginRegistered = true
    }
    return yield* Effect.acquireRelease(
      Effect.sync(() => {
        const held = {
          prefix: `${root}${path.sep}`,
          pending: new Map<string, true>(),
          read: (file: string) => Effect.runPromise(fs.readFileString(file)),
        }
        evaluations.set(root, held)
        return held
      }),
      (held) =>
        Effect.sync(() => {
          if (evaluations.get(root) === held) evaluations.delete(root)
        }),
    )
  })
}

function registerEffectSubpath(specifier: string) {
  return Effect.tryPromise({
    try: () => import(specifier),
    catch: (cause) => cause,
  }).pipe(
    Effect.tap((exports) =>
      Effect.sync(() => {
        registerHostModules().set(specifier, { ...exports })
        globalThis.Bun.plugin({
          name: `outer-host-${specifier}`,
          setup(build) {
            build.module(specifier, () => ({ exports, loader: "object" }))
          },
        })
      }),
    ),
  )
}

function firstLine(text: string) {
  return (text.split("\n").find((line) => line.trim().length > 0) ?? text)
    .trim()
    .replace(/\.$/u, "")
}

function innerErrors(cause: AuthoringValue): ReadonlyArray<AuthoringValue> {
  return Predicate.hasProperty(cause, "errors") && Array.isArray(cause.errors)
    ? cause.errors
    : []
}

function causeText(cause: AuthoringValue) {
  const inner = innerErrors(cause)[0]
  if (inner instanceof Error) return firstLine(inner.message)
  return cause instanceof Error
    ? firstLine(cause.message)
    : firstLine(String(cause))
}

function failingFile(cause: AuthoringValue, root: string, separator: string) {
  const positions = innerErrors(cause).flatMap((inner) =>
    Predicate.hasProperty(inner, "position") &&
    Predicate.hasProperty(inner.position, "file") &&
    Predicate.isString(inner.position.file)
      ? [inner.position.file]
      : [],
  )
  const texts = [
    ...positions,
    cause instanceof Error ? (cause.stack ?? "") : "",
    cause instanceof Error ? cause.message : String(cause),
  ]
  const prefix = `${root}${separator}`
  for (const text of texts) {
    const at = text.indexOf(prefix)
    if (at === -1) continue
    const file = text.slice(at + prefix.length).split(/[:)"\s]/u)[0]
    if (file !== undefined && file.length > 0)
      return file.split(separator).join("/")
  }
  return undefined
}

function packageNameOf(specifier: string) {
  const parts = specifier.split("/")
  return specifier.startsWith("@")
    ? parts.slice(0, 2).join("/")
    : (parts[0] ?? specifier)
}

export function readSourcePluginManifest(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const text = yield* fileSystem
      .readFileString(path.join(root, SOURCE_PLUGIN_MANIFEST))
      .pipe(Effect.option)
    return Option.flatMap(text, decodeManifest).pipe(
      Option.map(
        (manifest): SourcePluginManifest => ({
          name: manifest.name ?? null,
          version: manifest.version ?? null,
          description: manifest.description ?? null,
          entry: manifest.outer.entry.replace(/^\.\//u, ""),
          api: manifest.outer.api ?? OUTER_PLUGIN_API_VERSION,
        }),
      ),
    )
  })
}

function scanImports(input: { readonly root: string; readonly entry: string }) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const bun = "Bun" in globalThis ? globalThis.Bun : undefined
    if (bun === undefined)
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: input.entry,
          message: `${input.entry} can only be loaded by Outer running on Bun.`,
        }),
      )
    const root = yield* fileSystem.realPath(input.root).pipe(Effect.orDie)
    const relative = (file: string) =>
      path.relative(root, file).split(path.sep).join("/")
    const inside = (file: string) => {
      const within = path.relative(root, file)
      return (
        within.length > 0 &&
        within !== ".." &&
        !within.startsWith(`..${path.sep}`) &&
        !path.isAbsolute(within)
      )
    }
    const refuse = (file: string, message: string, cause?: AuthoringValue) =>
      new SourcePluginLoadError({
        file: relative(file),
        message,
        ...(cause === undefined ? {} : { cause }),
      })
    const existingFile = (candidate: string) =>
      fileSystem.stat(candidate).pipe(
        Effect.map((info) => info.type === "File"),
        Effect.orElseSucceed(() => false),
      )
    const resolveRelative = (from: string, specifier: string) =>
      Effect.gen(function* () {
        const base = path.resolve(path.dirname(from), specifier)
        if (!inside(base)) return Option.some(base)
        for (const candidate of [
          base,
          ...SOURCE_EXTENSIONS.map((extension) => `${base}${extension}`),
          ...SOURCE_EXTENSIONS.map((extension) =>
            path.join(base, `index${extension}`),
          ),
        ])
          if (yield* existingFile(candidate))
            return Option.some(
              yield* fileSystem.realPath(candidate).pipe(Effect.orDie),
            )
        return Option.none<string>()
      })
    const vendoredRoot = (from: string, name: string) =>
      Effect.gen(function* () {
        let directory = path.dirname(from)
        while (inside(directory) || directory === root) {
          const candidate = path.join(directory, "node_modules", name)
          if (
            yield* fileSystem
              .exists(candidate)
              .pipe(Effect.orElseSucceed(() => false))
          )
            return Option.some(candidate)
          if (directory === root) break
          directory = path.dirname(directory)
        }
        return Option.none<string>()
      })
    const transpiler = new bun.Transpiler({ loader: "tsx" })
    const hosted = registerHostModules()
    const entryFile = path.resolve(root, input.entry)
    if (!(yield* existingFile(entryFile)) || !inside(entryFile))
      return yield* Effect.fail(
        refuse(
          entryFile,
          `${input.entry}, the entry file package.json names, is not in the plugin's folder.`,
        ),
      )
    const canonicalEntryFile = yield* fileSystem
      .realPath(entryFile)
      .pipe(Effect.orDie)
    if (!inside(canonicalEntryFile))
      return yield* Effect.fail(
        refuse(
          entryFile,
          `${input.entry}, the entry file package.json names, resolves outside the plugin's folder.`,
        ),
      )
    const seen = new Set<string>()
    const pending = [canonicalEntryFile]
    while (pending.length > 0) {
      const file = pending.pop()!
      if (seen.has(file)) continue
      seen.add(file)
      if (file.endsWith(".json")) continue
      const source = yield* fileSystem
        .readFileString(file)
        .pipe(
          Effect.mapError((cause) =>
            refuse(
              file,
              `${relative(file)} could not be read: ${causeText(cause)}.`,
              cause,
            ),
          ),
        )
      const specifiers = yield* Effect.try({
        try: () =>
          transpiler
            .scanImports(source)
            .map((entry) => entry.path)
            .filter((specifier) => specifier.length > 0),
        catch: (cause) =>
          refuse(
            file,
            `${relative(file)} could not be read as code: ${causeText(cause)}.`,
            cause,
          ),
      })
      for (const specifier of specifiers) {
        if (
          hosted.has(specifier) ||
          PLATFORM_MODULES.has(specifier) ||
          specifier.startsWith("bun:")
        )
          continue
        if (specifier.startsWith("effect/")) {
          yield* registerEffectSubpath(specifier).pipe(
            Effect.mapError((cause) =>
              refuse(
                file,
                `${relative(file)} imports "${specifier}", which this Outer does not provide: ${causeText(cause)}.`,
                cause,
              ),
            ),
          )
          continue
        }
        if (specifier.startsWith("#")) {
          const resolved = yield* Effect.try({
            try: () => bun.resolveSync(specifier, path.dirname(file)),
            catch: (cause) =>
              refuse(
                file,
                `${relative(file)} imports "${specifier}", which package.json does not provide: ${causeText(cause)}.`,
                cause,
              ),
          })
          const real = yield* fileSystem.realPath(resolved).pipe(Effect.orDie)
          if (!inside(real))
            return yield* Effect.fail(
              refuse(
                file,
                `${relative(file)} imports "${specifier}", which resolves outside the plugin's folder.`,
              ),
            )
          pending.push(real)
          continue
        }
        if (
          specifier.startsWith("./") ||
          specifier.startsWith("../") ||
          specifier.startsWith("/")
        ) {
          const resolved = yield* resolveRelative(file, specifier)
          if (Option.isNone(resolved))
            return yield* Effect.fail(
              refuse(
                file,
                `${relative(file)} imports "${specifier}", which does not exist.`,
              ),
            )
          if (!inside(resolved.value))
            return yield* Effect.fail(
              refuse(
                file,
                `${relative(file)} imports "${specifier}", which is outside the plugin's folder.`,
              ),
            )
          pending.push(resolved.value)
          continue
        }
        const vendored = yield* vendoredRoot(file, packageNameOf(specifier))
        if (Option.isNone(vendored))
          return yield* Effect.fail(
            refuse(
              file,
              `${relative(file)} imports "${specifier}", a package that is not in the plugin's folder; vendor or bundle it into the folder, since Outer never installs packages.`,
            ),
          )
        const resolved = yield* Effect.try({
          try: () => bun.resolveSync(specifier, path.dirname(file)),
          catch: (cause) =>
            refuse(
              file,
              `${relative(file)} imports "${specifier}", which its vendored copy does not provide: ${causeText(cause)}.`,
              cause,
            ),
        })
        const real = yield* fileSystem.realPath(resolved).pipe(Effect.orDie)
        if (!inside(real))
          return yield* Effect.fail(
            refuse(
              file,
              `${relative(file)} imports "${specifier}", which resolves outside the plugin's folder.`,
            ),
          )
        pending.push(real)
      }
    }
    return {
      root,
      entryFile: yield* fileSystem.realPath(entryFile).pipe(Effect.orDie),
    }
  })
}

export const PLUGIN_RESOLUTION_FENCE = "node_modules"

export function stageSourcePluginFolder(input: {
  readonly from: string
  readonly to: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* fileSystem.makeDirectory(
      path.join(path.dirname(input.to), PLUGIN_RESOLUTION_FENCE),
      { recursive: true },
    )
    yield* fileSystem.copy(input.from, input.to)
  })
}

export function loadSourcePluginFolder(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const staged = path.join(
      yield* fileSystem.makeTempDirectoryScoped({
        prefix: "outer-plugin-stage-",
      }),
      "plugin-sources",
      "plugin",
    )
    yield* stageSourcePluginFolder({ from: root, to: staged })
    return yield* loadSourcePlugin(staged)
  })
}

export function loadSourcePlugin(root: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const fenced = yield* fileSystem
      .stat(path.join(path.dirname(root), PLUGIN_RESOLUTION_FENCE))
      .pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      )
    if (!fenced)
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: SOURCE_PLUGIN_MANIFEST,
          message: `Outer loads a plugin only from a staged copy of its folder, and ${root} is not one.`,
        }),
      )
    const manifest = yield* readSourcePluginManifest(root)
    if (Option.isNone(manifest))
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: SOURCE_PLUGIN_MANIFEST,
          message: `${SOURCE_PLUGIN_MANIFEST} does not name the plugin's entry file under "outer": { "entry": ... }.`,
        }),
      )
    const entry = manifest.value.entry
    const apiRefusal = pluginApiRefusal({
      plugin: manifest.value.name ?? root,
      builtFor: manifest.value.api,
    })
    if (apiRefusal !== null)
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: SOURCE_PLUGIN_MANIFEST,
          message: apiRefusal,
        }),
      )
    const scanned = yield* scanImports({ root, entry })
    const url = yield* path.toFileUrl(scanned.entryFile).pipe(Effect.orDie)
    const evaluation = yield* trackEvaluation(scanned.root)
    const evaluationFile = () => [...evaluation.pending.keys()].at(-1)
    const module = yield* Effect.tryPromise({
      try: () => import(url.href),
      catch: (cause) => {
        const file =
          failingFile(cause, scanned.root, path.sep) ??
          evaluationFile() ??
          entry
        return new SourcePluginLoadError({
          file,
          message: `${file} failed to load: ${causeText(cause)}.`,
          cause,
        })
      },
    }).pipe((load) =>
      underPluginLoadDeadline(load, (deadline) => {
        const file = evaluationFile() ?? entry
        return Effect.fail(
          new SourcePluginLoadError({
            file,
            message: `${file} did not finish loading within ${pluginLoadDeadlineText(deadline)}.`,
          }),
        )
      }),
    )
    const exported: AuthoringValue = Predicate.hasProperty(module, "default")
      ? module.default
      : undefined
    if (!isPluginDefinition(exported))
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: entry,
          message: `${entry} does not export definePlugin(...) as its default export.`,
        }),
      )
    return {
      manifest: manifest.value,
      definition: exported,
      root: scanned.root,
    }
  }).pipe(Effect.scoped)
}

function jsonData(value: AuthoringValue): GatewayJsonValue | undefined {
  if (value === null) return null
  if (
    Predicate.isString(value) ||
    Predicate.isNumber(value) ||
    Predicate.isBoolean(value)
  )
    return value
  if (Array.isArray(value))
    return value.flatMap((item) => {
      const data = jsonData(item)
      return data === undefined ? [] : [data]
    })
  if (!Predicate.isObject(value)) return undefined
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) => {
      if (Predicate.isFunction(item) || Predicate.isSymbol(item)) return []
      const data = jsonData(item)
      return data === undefined ? [] : [[key, data]]
    }),
  )
}

function recordOf(value: AuthoringValue) {
  const data = jsonData(value)
  return Predicate.isObject(data) && !Array.isArray(data)
    ? Object.fromEntries(Object.entries(data))
    : {}
}

function scopePolicy(scope: GatewayJsonValue | undefined) {
  switch (scope) {
    case "gateway":
      return "gateway-scoped"
    case "space":
      return "space-scoped"
    case "run":
      return "run-scoped"
    default:
      return "user-scoped"
  }
}

function providerRecord(provider: AuthoringValue) {
  const record = recordOf(provider)
  const providerId = Predicate.isString(record.providerId)
    ? record.providerId
    : Predicate.isString(record.id)
      ? record.id
      : ""
  const scope = record.scope ?? "gateway"
  return {
    ...record,
    providerId,
    id: record.id ?? providerId,
    capabilities: Array.isArray(record.capabilities) ? record.capabilities : [],
    activationEvents: [],
    scope,
    scopePolicy: scopePolicy(scope),
    idlePolicy: record.idlePolicy ?? {
      kind: "idle_timeout",
      idleTimeoutMs: 300_000,
    },
    permissions: [],
    restartPolicy: record.restartPolicy ?? {
      kind: "on_failure",
      maxRestarts: 3,
    },
  }
}

type GeneratedContributes = {
  providers: Array<GatewayJsonValue>
  spaceDeclarations: boolean
  promptSections?: boolean
  staticPromptSections?: Array<GatewayJsonValue>
  placePromptSections?: Array<GatewayJsonValue>
  toolCallHooks?: Array<"before" | "after">
  requestReviewers?: Array<GatewayJsonValue>
  triggerSurface?: GatewayJsonValue
  spaceDocuments?: { directory: string }
  spaceView?: {
    path: string
    pages?: string
    label: string
    icon: string
    description?: string
  }
  remoteMcpServers?: Array<GatewayJsonValue>
  accounts?: GatewayJsonValue
  setup?: {
    label: string
    description?: string
    spaceFields?: ReadonlyArray<string>
    spaceAvatar?: boolean
    auto?: boolean
    account?: string
    steps?: Array<GatewayJsonValue>
  }
  settings?: { userSettingsForm?: GatewayJsonValue }
}

type GeneratedManifest = PluginHostDeclarations &
  PluginRequirements & {
    schemaVersion: 4
    id: string
    displayName: string
    description: string
    version: string
    engine: { outer: string }
    protocol: { name: string; version: string }
    entrypoint: string
    permissions: Array<string>
    runtimePacks?: Array<GatewayJsonValue>
  }

export function sourcePluginManifest(input: {
  readonly manifest: SourcePluginManifest
  readonly definition: OuterPluginDefinition
}) {
  return Effect.gen(function* () {
    const definition = input.definition
    const refusal = definition.providers
      .map((provider) =>
        pluginToolRefusal({
          pluginId: definition.id,
          capabilities: provider.capabilities,
        }),
      )
      .find(Predicate.isNotUndefined)
    if (refusal !== undefined)
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: input.manifest.entry,
          message: `${input.manifest.entry} defines a tool Outer refuses: ${refusal}`,
        }),
      )
    const toolCallHooks = (["before", "after"] as const).filter(
      (phase) => definition.toolCallHooks?.[phase] !== undefined,
    )
    const triggerSurface =
      definition.triggerSurface === undefined
        ? undefined
        : jsonData(
            yield* prepareTriggerSurfaceContribution(definition.triggerSurface),
          )
    const contributes: GeneratedContributes = {
      providers: definition.providers.map(providerRecord),
      spaceDeclarations: typeof definition.declare === "function",
    }
    if (toolCallHooks.length > 0) contributes.toolCallHooks = toolCallHooks
    if (definition.promptSections !== undefined)
      contributes.promptSections = true
    if (definition.staticPromptSections !== undefined)
      contributes.staticPromptSections = definition.staticPromptSections.map(
        (section) => ({
          contributionId: section.contributionId,
          version: section.version,
          content: section.content,
        }),
      )
    if (definition.placePromptSections !== undefined)
      contributes.placePromptSections = definition.placePromptSections.flatMap(
        (section) => {
          const data = jsonData({ ...section })
          return data === undefined ? [] : [data]
        },
      )
    if (definition.requestReviewers !== undefined)
      contributes.requestReviewers = definition.requestReviewers.map(
        (reviewer) => recordOf(reviewer),
      )
    if (triggerSurface !== undefined)
      contributes.triggerSurface = triggerSurface
    if (definition.spaceDocuments !== undefined)
      contributes.spaceDocuments = { ...definition.spaceDocuments }
    if (definition.spaceView !== undefined)
      contributes.spaceView = { ...definition.spaceView }
    if (definition.remoteMcpServers !== undefined)
      contributes.remoteMcpServers = definition.remoteMcpServers.flatMap(
        (server) => {
          const data = jsonData({ ...server })
          return data === undefined ? [] : [data]
        },
      )
    if (definition.accounts !== undefined)
      contributes.accounts = jsonData({ ...definition.accounts })
    if (definition.settings?.user?.form !== undefined)
      contributes.settings = {
        userSettingsForm: jsonData(definition.settings.user.form),
      }
    if (definition.setup !== undefined) {
      const setup: NonNullable<GeneratedContributes["setup"]> = {
        label: definition.setup.label,
      }
      if (definition.setup.description !== undefined)
        setup.description = definition.setup.description
      if (definition.setup.account !== undefined)
        setup.account = definition.setup.account
      else {
        if (definition.setup.spaceFields !== undefined)
          setup.spaceFields = [...definition.setup.spaceFields]
        if (definition.setup.spaceAvatar === true) setup.spaceAvatar = true
      }
      if (definition.setup.auto === false) setup.auto = false
      if (definition.setup.steps !== undefined)
        setup.steps = definition.setup.steps.flatMap((step) => {
          const data = jsonData(
            step.link === undefined
              ? { text: step.text }
              : { text: step.text, link: { ...step.link } },
          )
          return data === undefined ? [] : [data]
        })
      contributes.setup = setup
    }
    const requirements = yield* decodePluginRequirements(definition)
    const declaredHost: {
      -readonly [K in keyof PluginHostDeclarations]: PluginHostDeclarations[K]
    } = {}
    if (definition.credentialOperationAdapters !== undefined)
      declaredHost.credentialOperationAdapters =
        definition.credentialOperationAdapters
    if (definition.credentialHttpAdapters !== undefined)
      declaredHost.credentialHttpAdapters = definition.credentialHttpAdapters
    const hostDeclarations = yield* Schema.decodeUnknownEffect(
      PluginHostDeclarationsSchema,
      { onExcessProperty: "error" },
    )(declaredHost)
    const manifest: GeneratedManifest = {
      ...hostDeclarations,
      ...requirements,
      schemaVersion: 4,
      id: definition.id,
      displayName: definition.displayName,
      description: definition.description,
      version: definition.version ?? input.manifest.version ?? "0.0.0",
      engine: { outer: "^1.0.0" },
      protocol: {
        name: "outer.plugin.runtime",
        version: input.manifest.api,
      },
      entrypoint: input.manifest.entry,
      permissions: [],
    }
    if (definition.runtimePacks !== undefined)
      manifest.runtimePacks = definition.runtimePacks.map((pack) =>
        recordOf(pack),
      )
    return {
      manifest,
      contributions: {
        schemaVersion: 4,
        pluginId: definition.id,
        activationEvents: [],
        contributes,
      },
      triggerSurface,
    }
  })
}

export function tryPluginTool(input: {
  readonly root: string
  readonly tool: string
  readonly input: AuthoringValue
  readonly options?: Readonly<Record<string, AuthoringValue>>
}) {
  return Effect.gen(function* () {
    const loaded = yield* loadSourcePluginFolder(input.root)
    const tool = loaded.definition.tools?.find(
      (candidate) => candidate.name === input.tool,
    )
    if (tool === undefined)
      return yield* Effect.fail(
        new SourcePluginLoadError({
          file: loaded.manifest.entry,
          message: `${loaded.manifest.entry} defines no tool named ${input.tool}.`,
        }),
      )
    return yield* Effect.tryPromise({
      try: () => tool.execute(input.input, { options: input.options ?? {} }),
      catch: (cause) =>
        new SourcePluginLoadError({
          file: loaded.manifest.entry,
          message: `The ${input.tool} tool in ${loaded.manifest.entry} failed: ${causeText(cause)}.`,
          cause,
        }),
    })
  }).pipe(Effect.scoped)
}
