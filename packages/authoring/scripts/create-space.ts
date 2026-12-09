#!/usr/bin/env bun
import { pathToFileURL } from "node:url"
import {
  decodeSpaceRulesValue,
  SPACE_INSTRUCTIONS_PATH,
  SPACE_RULES_PATH,
  spaceRulesText,
} from "@outer/gate/contracts/space-rules"
import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

type ScaffoldFile = {
  readonly path: string
  readonly source: string
}

export type CreateSpaceScaffoldInput = {
  readonly directory: string
  readonly slug: string
  readonly displayName?: string
  readonly description?: string
  readonly force?: boolean
}

export type CreateSpaceScaffoldResult = {
  readonly directory: string
  readonly files: ReadonlyArray<string>
}

const SpaceSlugPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

const ScaffoldErrorSchema = Schema.Unknown
type ScaffoldError = Schema.Schema.Type<typeof ScaffoldErrorSchema>

function titleFromSlug(slug: string) {
  return slug
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ")
}

function normalizeSpaceInput(input: CreateSpaceScaffoldInput) {
  const slug = input.slug.trim()
  if (!SpaceSlugPattern.test(slug)) {
    throw new Error(
      `Space slug "${input.slug}" must match ${SpaceSlugPattern.source}.`,
    )
  }
  const displayName = input.displayName?.trim() || titleFromSlug(slug)
  return {
    slug,
    displayName,
    description:
      input.description?.trim() || `Scaffolded ${displayName} space for Outer.`,
  }
}

function spaceRulesSource(input: {
  readonly displayName: string
  readonly description: string
}) {
  return spaceRulesText(
    Effect.runSync(
      decodeSpaceRulesValue({
        name: input.displayName,
        description: input.description,
      }),
    ),
  )
}

export function spaceScaffoldFiles(
  input: CreateSpaceScaffoldInput,
): ReadonlyArray<ScaffoldFile> {
  const normalized = normalizeSpaceInput(input)
  return [
    {
      path: SPACE_RULES_PATH,
      source: spaceRulesSource(normalized),
    },
    {
      path: SPACE_INSTRUCTIONS_PATH,
      source: `# ${normalized.displayName}\n\n${normalized.description}\n`,
    },
  ]
}

export function createSpaceScaffold(
  input: CreateSpaceScaffoldInput,
): Effect.Effect<CreateSpaceScaffoldResult, ScaffoldError, FileSystem | Path> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const directory = path.resolve(input.directory)
    const exists = yield* fileSystem.exists(directory)
    if (exists && !input.force) {
      const entries = yield* fileSystem.readDirectory(directory)
      if (entries.length > 0) {
        return yield* Effect.fail(
          new Error(
            `Refusing to scaffold into non-empty directory "${directory}". Pass --force to overwrite scaffolded files.`,
          ),
        )
      }
    }

    yield* fileSystem.makeDirectory(directory, { recursive: true })
    const files = spaceScaffoldFiles(input)
    for (const file of files) {
      const outputPath = path.join(directory, file.path)
      yield* fileSystem.makeDirectory(path.dirname(outputPath), {
        recursive: true,
      })
      yield* fileSystem.writeFileString(outputPath, file.source)
    }

    return {
      directory,
      files: files.map((file) => file.path),
    }
  })
}

function optionValues(
  args: ReadonlyArray<string>,
  names: ReadonlyArray<string>,
) {
  const values: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    const equalsIndex = arg.indexOf("=")
    const key = equalsIndex >= 0 ? arg.slice(0, equalsIndex) : arg
    if (!names.includes(key)) continue
    if (equalsIndex >= 0) {
      values.push(arg.slice(equalsIndex + 1))
      continue
    }
    const value = args[index + 1]
    if (value === undefined || value.startsWith("--")) {
      throw new Error(`Missing value for ${arg}.`)
    }
    values.push(value)
    index += 1
  }
  return values
}

function hasFlag(args: ReadonlyArray<string>, name: string) {
  return args.includes(name)
}

function positionalArgs(args: ReadonlyArray<string>) {
  const positional: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (!arg.startsWith("--")) {
      positional.push(arg)
      continue
    }
    const key = arg.includes("=") ? arg.slice(0, arg.indexOf("=")) : arg
    if (
      ["--out", "--slug", "--display-name", "--description"].includes(key) &&
      !arg.includes("=")
    ) {
      index += 1
    }
  }
  return positional
}

function parseCreateSpaceCliInput(args: ReadonlyArray<string>) {
  const slug = optionValues(args, ["--slug"])[0]
  const out = optionValues(args, ["--out"])[0]
  const positional = positionalArgs(args)
  const target = out ?? positional[0] ?? slug ?? "memory-space"
  const spaceSlug = slug ?? target.split(/[\\/]/).filter(Boolean).at(-1)
  if (!spaceSlug) throw new Error("Space slug is required.")
  return {
    directory: target,
    slug: spaceSlug,
    displayName: optionValues(args, ["--display-name"])[0],
    description: optionValues(args, ["--description"])[0],
    force: hasFlag(args, "--force"),
  }
}

function isCliEntryPoint() {
  const scriptPath = process.argv[1]
  return scriptPath ? pathToFileURL(scriptPath).href === import.meta.url : false
}

export function runCreateSpaceCli() {
  return Effect.runPromise(
    createSpaceScaffold(parseCreateSpaceCliInput(process.argv.slice(2))).pipe(
      Effect.provide(NodeFileSystem.layer),
      Effect.provide(NodePath.layer),
    ),
  )
}

if (isCliEntryPoint()) {
  runCreateSpaceCli()
    .then((result) => {
      console.log(`Created space scaffold at ${result.directory}.`)
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error))
      process.exitCode = 1
    })
}
