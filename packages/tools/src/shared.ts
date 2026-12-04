import type {
  ProcessorModelContent,
  RuntimeToolIpcFileStoreDependencies,
} from "@outer/processor"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, Layer, Schema } from "effect"
import {
  type FileSystem as EffectFileSystem,
  FileSystem,
} from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"

export type {
  RuntimeToolBridge,
  RuntimeToolContext,
  RuntimeToolIpcFileStoreDependencies,
} from "@outer/processor"

export const ToolDetailsSchema = Schema.Record(Schema.String, Schema.Unknown)
export type ToolDetails = Schema.Schema.Type<typeof ToolDetailsSchema>

export interface ToolResult {
  title?: string
  content: ProcessorModelContent[]
  details: ToolDetails
  isError?: boolean
}

const bunToolFileLayer = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

function runToolFileEffect<A, E>(
  effect: Effect.Effect<A, E, EffectFileSystem | EffectPath>,
): Promise<A> {
  return Effect.runPromise(effect.pipe(Effect.provide(bunToolFileLayer)))
}

export function toolText(text: string, isError = false): ToolResult {
  return {
    content: [{ type: "input_text", text }],
    details: {},
    isError,
  }
}

export function resolveIpcFileStore(
  deps?: RuntimeToolIpcFileStoreDependencies,
): Required<RuntimeToolIpcFileStoreDependencies> {
  return {
    writeJsonFile: deps?.writeJsonFile ?? writeIpcFile,
    stageAttachment: deps?.stageAttachment ?? stageIpcAttachment,
  }
}

export async function writeIpcFile(
  dir: string,
  data: ToolDetails,
): Promise<string> {
  return runToolFileEffect(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      yield* fileSystem.makeDirectory(dir, { recursive: true })

      const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`
      const filePath = path.join(dir, filename)
      const tempPath = `${filePath}.tmp`
      yield* fileSystem.writeFileString(tempPath, JSON.stringify(data, null, 2))
      yield* fileSystem.rename(tempPath, filePath)
      return filename
    }),
  )
}

function sanitizeFileName(value: string): string {
  const cleaned = value
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "")
  return cleaned || "attachment"
}

export async function stageIpcAttachment(input: {
  ipcDir: string
  sourcePath: string
}): Promise<{
  relativePath: string
  fileName: string
}> {
  return runToolFileEffect(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const sourcePath = path.resolve(input.sourcePath)
      const stat = yield* fileSystem.stat(sourcePath)
      if (stat.type !== "File") {
        return yield* Effect.fail(
          new Error(`Attachment path is not a file: ${sourcePath}`),
        )
      }

      const fileName = path.basename(sourcePath) || "attachment"
      const extension = path.extname(fileName)
      const stem = sanitizeFileName(path.basename(fileName, extension))
      const stagedDir = path.join(input.ipcDir, "attachments")
      const stagedName = `${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 8)}-${stem}${extension}`
      const stagedPath = path.join(stagedDir, stagedName)

      yield* fileSystem.makeDirectory(stagedDir, { recursive: true })
      yield* fileSystem.copyFile(sourcePath, stagedPath)

      return {
        relativePath: path.join("attachments", stagedName),
        fileName,
      }
    }),
  )
}
