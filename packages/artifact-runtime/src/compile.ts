import { Data, Effect, Option, Schema } from "effect"
import {
  ARTIFACT_DOCUMENT_HEAD,
  ARTIFACT_DOCUMENT_MAX_BYTES,
  ARTIFACT_DOCUMENT_POLICY,
  ARTIFACTS_DIRECTORY,
} from "@outer/gate/contracts/artifact"
import { artifactRuntimeSource } from "#artifact-runtime/runtime-source" with { type: "macro" }

export const ARTIFACT_ENTRY_FILE = "page.tsx"
export const ARTIFACT_MANIFEST_FILE = "artifact.json"
export const ARTIFACT_SOURCE_FILES_MAX = 64
export const ARTIFACT_SOURCE_BYTES_MAX = 4 * 1024 * 1024

export class ArtifactInvalid extends Data.TaggedError("ArtifactInvalid")<{
  readonly message: string
}> {}

export type ArtifactFiles<E, R> = {
  readonly slug: string
  readonly read: (
    relative: string,
  ) => Effect.Effect<Option.Option<Uint8Array>, E, R>
}

export type CompiledArtifact = {
  readonly title: string
  readonly description: string | undefined
  readonly document: string
}

const ManifestSchema = Schema.Struct({
  title: Schema.optional(
    Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(120)),
  ),
  description: Schema.optional(Schema.Trim.check(Schema.isMaxLength(500))),
})

const SCRIPT_LOADERS = {
  ".tsx": "tsx",
  ".ts": "ts",
  ".jsx": "jsx",
  ".js": "js",
} as const

const IMAGE_TYPES = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
} as const

const GLOBAL_MODULES = new Map([
  ["react", "module.exports = globalThis.React"],
  ["@outer/artifact", "module.exports = globalThis.OuterArtifact"],
])

const ENTRY = "/artifact/__outer_entry.tsx"

const extensionOf = (path: string) => {
  const dot = path.lastIndexOf(".")
  return dot <= path.lastIndexOf("/") ? "" : path.slice(dot).toLowerCase()
}

const isScript = (
  extension: string,
): extension is keyof typeof SCRIPT_LOADERS => extension in SCRIPT_LOADERS

const isImage = (extension: string): extension is keyof typeof IMAGE_TYPES =>
  extension in IMAGE_TYPES

const where = (slug: string, relative: string) =>
  `${ARTIFACTS_DIRECTORY}/${slug}/${relative}`

const invalid = (message: string) =>
  Effect.fail(new ArtifactInvalid({ message }))

const joined = (from: string, specifier: string) => {
  const parts = from.split("/").slice(0, -1)
  for (const part of specifier.split("/")) {
    if (part === "" || part === ".") continue
    if (part === "..") {
      if (parts.length === 0) return undefined
      parts.pop()
    } else parts.push(part)
  }
  return parts.join("/")
}

const humanTitle = (slug: string) => {
  const words = slug.replace(/[-_]+/gu, " ").trim()
  return words.length === 0
    ? "Artifact"
    : `${words.charAt(0).toUpperCase()}${words.slice(1)}`
}

const htmlText = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

const inlineScript = (source: string) =>
  source.replace(/<\/script/giu, "<\\/script").replaceAll("<!--", "<\\!--")

const bytesToBase64 = (bytes: Uint8Array) =>
  Buffer.from(bytes).toString("base64")

type Gathered = {
  readonly scripts: Map<string, string>
  readonly images: Map<string, string>
  readonly json: Map<string, string>
}

function gather<E, R>(files: ArtifactFiles<E, R>) {
  return Effect.gen(function* () {
    const gathered: Gathered = {
      scripts: new Map(),
      images: new Map(),
      json: new Map(),
    }
    const decoder = new TextDecoder("utf-8", { fatal: true })
    let total = 0
    const queue = [ARTIFACT_ENTRY_FILE]
    const seen = new Set<string>()
    while (queue.length > 0) {
      const relative = queue.shift()
      if (relative === undefined || seen.has(relative)) continue
      seen.add(relative)
      if (seen.size > ARTIFACT_SOURCE_FILES_MAX)
        return yield* invalid(
          `${where(files.slug, "")} imports more than ${ARTIFACT_SOURCE_FILES_MAX} files.`,
        )
      const read = yield* files.read(relative)
      if (Option.isNone(read))
        return yield* invalid(
          relative === ARTIFACT_ENTRY_FILE
            ? `${where(files.slug, ARTIFACT_ENTRY_FILE)} is missing. An artifact's page is page.tsx in its folder, with export default function Page() { ... }.`
            : `${where(files.slug, relative)} is imported but is not in the folder.`,
        )
      total += read.value.byteLength
      if (total > ARTIFACT_SOURCE_BYTES_MAX)
        return yield* invalid(
          `${where(files.slug, "")} holds more than ${ARTIFACT_SOURCE_BYTES_MAX / 1024 / 1024} MiB of imported files.`,
        )
      const extension = extensionOf(relative)
      if (isImage(extension)) {
        gathered.images.set(
          relative,
          `data:${IMAGE_TYPES[extension]};base64,${bytesToBase64(read.value)}`,
        )
        continue
      }
      const text = yield* Effect.try({
        try: () => decoder.decode(read.value),
        catch: () =>
          new ArtifactInvalid({
            message: `${where(files.slug, relative)} is not UTF-8 text.`,
          }),
      })
      if (extension === ".json") {
        gathered.json.set(relative, text)
        continue
      }
      if (!isScript(extension))
        return yield* invalid(
          `${where(files.slug, relative)} cannot be imported: an artifact imports .tsx, .ts, .jsx, .js, .json and image files.`,
        )
      gathered.scripts.set(relative, text)
      const scanned = yield* Effect.try({
        try: () => {
          const options: Bun.TranspilerOptions = {
            loader: SCRIPT_LOADERS[extension],
          }
          Reflect.set(options, "macro", false)
          return new Bun.Transpiler(options).scan(text)
        },
        catch: (cause) =>
          new ArtifactInvalid({
            message: `${where(files.slug, relative)} does not parse: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      })
      if (
        relative === ARTIFACT_ENTRY_FILE &&
        !scanned.exports.includes("default")
      )
        return yield* invalid(
          `${where(files.slug, ARTIFACT_ENTRY_FILE)} has no default export. Export the page: export default function Page() { ... }.`,
        )
      for (const imported of scanned.imports) {
        if (GLOBAL_MODULES.has(imported.path)) continue
        if (!imported.path.startsWith("./") && !imported.path.startsWith("../"))
          return yield* invalid(
            `${where(files.slug, relative)} imports ${imported.path}. An artifact imports only react, @outer/artifact and files in its own folder.`,
          )
        const target = joined(relative, imported.path)
        if (target === undefined || target.length === 0)
          return yield* invalid(
            `${where(files.slug, relative)} imports ${imported.path}, which is outside the artifact's folder.`,
          )
        queue.push(
          extensionOf(target) === ""
            ? yield* resolvedWithoutExtension(files, target)
            : target,
        )
      }
    }
    return gathered
  })
}

function resolvedWithoutExtension<E, R>(
  files: ArtifactFiles<E, R>,
  target: string,
) {
  return Effect.gen(function* () {
    for (const extension of Object.keys(SCRIPT_LOADERS)) {
      const candidate = `${target}${extension}`
      if (Option.isSome(yield* files.read(candidate))) return candidate
    }
    return yield* invalid(
      `${where(files.slug, target)} is imported but no .tsx, .ts, .jsx or .js file has that name.`,
    )
  })
}

function bundle(slug: string, gathered: Gathered) {
  return Effect.tryPromise({
    try: () =>
      // SAFETY: Bun.build supports `macros: false` at runtime to disable compile-time import macros.
      Bun.build({
        entrypoints: [ENTRY],
        files: { [ENTRY]: "" },
        target: "browser",
        format: "iife",
        minify: true,
        macros: false,
        jsx: {
          runtime: "classic",
          factory: "React.createElement",
          fragment: "React.Fragment",
        },
        define: { "process.env.NODE_ENV": '"production"' },
        plugins: [
          {
            name: "outer-artifact",
            setup(build) {
              build.onResolve({ filter: /.*/u }, (args) => {
                if (GLOBAL_MODULES.has(args.path))
                  return { path: args.path, namespace: "outer-global" }
                if (args.path === ENTRY)
                  return { path: ENTRY, namespace: "outer-artifact" }
                const from =
                  args.importer === ENTRY
                    ? ARTIFACT_ENTRY_FILE
                    : args.importer.slice("/artifact/".length)
                const target = joined(from, args.path) ?? args.path
                const resolved =
                  extensionOf(target) !== ""
                    ? target
                    : (Object.keys(SCRIPT_LOADERS)
                        .map((extension) => `${target}${extension}`)
                        .find((candidate) => gathered.scripts.has(candidate)) ??
                      target)
                return {
                  path: `/artifact/${resolved}`,
                  namespace: "outer-artifact",
                }
              })
              build.onLoad(
                { filter: /.*/u, namespace: "outer-global" },
                (args) => ({
                  contents: GLOBAL_MODULES.get(args.path) ?? "",
                  loader: "js",
                }),
              )
              build.onLoad(
                { filter: /.*/u, namespace: "outer-artifact" },
                (args) => {
                  if (args.path === ENTRY)
                    return {
                      contents: `import Page from "./${ARTIFACT_ENTRY_FILE}"\nglobalThis.__outerArtifactMount(Page)\n`,
                      loader: "tsx",
                    }
                  const relative = args.path.slice("/artifact/".length)
                  const image = gathered.images.get(relative)
                  if (image !== undefined)
                    return {
                      contents: `export default ${JSON.stringify(image)}`,
                      loader: "js",
                    }
                  const json = gathered.json.get(relative)
                  if (json !== undefined)
                    return { contents: json, loader: "json" }
                  const extension = extensionOf(relative)
                  return {
                    contents: gathered.scripts.get(relative) ?? "",
                    loader: isScript(extension)
                      ? SCRIPT_LOADERS[extension]
                      : "js",
                  }
                },
              )
            },
          },
        ],
      } as Bun.BuildConfig),
    catch: (cause) =>
      new ArtifactInvalid({
        message: `${where(slug, "")} did not build: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  }).pipe(
    Effect.flatMap((built) => {
      const output = built.outputs[0]
      return built.success && output !== undefined
        ? Effect.promise(() => output.text())
        : invalid(
            `${where(slug, "")} did not build: ${built.logs.map(String).join("\n")}`,
          )
    }),
  )
}

function manifestOf<E, R>(files: ArtifactFiles<E, R>) {
  return Effect.gen(function* () {
    const read = yield* files.read(ARTIFACT_MANIFEST_FILE)
    if (Option.isNone(read)) return { title: undefined, description: undefined }
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(ManifestSchema),
    )(new TextDecoder().decode(read.value)).pipe(
      Effect.mapError(
        () =>
          new ArtifactInvalid({
            message: `${where(files.slug, ARTIFACT_MANIFEST_FILE)} must be JSON like {"title": "...", "description": "..."}, with a title of at most 120 characters.`,
          }),
      ),
    )
  })
}

export function compileArtifact<E, R>(files: ArtifactFiles<E, R>) {
  return Effect.gen(function* () {
    const manifest = yield* manifestOf(files)
    const gathered = yield* gather(files)
    const module = yield* bundle(files.slug, gathered)
    const title = manifest.title ?? humanTitle(files.slug)
    const runtime: string = artifactRuntimeSource()
    const document = `${ARTIFACT_DOCUMENT_HEAD}<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta http-equiv="Content-Security-Policy" content="${ARTIFACT_DOCUMENT_POLICY}"><meta name="referrer" content="no-referrer"><title>${htmlText(title)}</title></head><body><div id="root"></div><script>${inlineScript(runtime)}</script><script>${inlineScript(module)}</script></body></html>`
    if (
      new TextEncoder().encode(document).byteLength >
      ARTIFACT_DOCUMENT_MAX_BYTES
    )
      return yield* invalid(
        `${where(files.slug, "")} makes a page larger than ${ARTIFACT_DOCUMENT_MAX_BYTES / 1024 / 1024} MiB.`,
      )
    return {
      title,
      description: manifest.description,
      document,
    } satisfies CompiledArtifact
  })
}
