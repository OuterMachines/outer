#!/usr/bin/env bun

import { BunFileSystem, BunPath, BunRuntime } from "@effect/platform-bun"
import { Console, Effect, Layer } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import {
  type BootEnvInput,
  type BootResourceCapabilities,
  bootEnvContractForMode,
  bootEnvValidationReport,
  resolveBootEnvMode,
  validateBootEnv,
} from "#outer/gateway/boot-env"

const platformLayer = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

export const COMPILED_OPERATOR_TEMPLATE_CONTRACT =
  "compiled-operator-template" as const
export const COMPLETE_BOOT_ENV_TEMPLATE_CONTRACT = "complete" as const
export type BootEnvTemplateContract =
  | typeof COMPILED_OPERATOR_TEMPLATE_CONTRACT
  | typeof COMPLETE_BOOT_ENV_TEMPLATE_CONTRACT

type TemplateCapabilities = Pick<BootResourceCapabilities, "embeddedWebShell">

export type TemplateValidationArgs = {
  readonly capabilities: TemplateCapabilities | null
  readonly contract: BootEnvTemplateContract
  readonly templatePath: string
}

export function parseTemplateValidationArgs(
  argv: ReadonlyArray<string>,
): TemplateValidationArgs {
  if (argv[0] !== "--contract") {
    throw new Error(
      "Gateway env template validation requires explicit --contract complete or --contract compiled-operator-template.",
    )
  }
  const contract = argv[1]
  if (
    contract !== COMPLETE_BOOT_ENV_TEMPLATE_CONTRACT &&
    contract !== COMPILED_OPERATOR_TEMPLATE_CONTRACT
  ) {
    throw new Error(`Unknown gateway env template contract: ${contract}`)
  }
  if (contract === COMPLETE_BOOT_ENV_TEMPLATE_CONTRACT) {
    if (argv.length !== 3) {
      throw new Error(
        "The complete gateway env template contract accepts no compiled capability flags and requires one template path.",
      )
    }
    const templatePath = argv[2]?.trim()
    if (!templatePath) {
      throw new Error(
        "Gateway env template validation requires one template path.",
      )
    }
    return { capabilities: null, contract, templatePath }
  }
  if (argv.length !== 5 || argv[2] !== "--embedded-web-shell") {
    throw new Error(
      "The compiled operator template contract requires explicit --embedded-web-shell true|false before one template path.",
    )
  }
  const decodeBoolean = (value: string | undefined, name: string) => {
    if (value === "true") return true
    if (value === "false") return false
    throw new Error(`${name} must be exactly true or false.`)
  }
  const templatePath = argv[4]?.trim()
  if (!templatePath) {
    throw new Error(
      "Gateway env template validation requires one template path.",
    )
  }
  return {
    capabilities: {
      embeddedWebShell: decodeBoolean(argv[3], "--embedded-web-shell"),
    },
    contract,
    templatePath,
  }
}

export function parseEnvTemplate(contents: string): BootEnvInput {
  const env: Record<string, string> = {}
  const errors: string[] = []

  contents.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith("#")) return

    const separator = trimmed.indexOf("=")
    if (separator <= 0) {
      errors.push(`line ${index + 1}: expected KEY=value`)
      return
    }

    const key = trimmed.slice(0, separator).trim()
    const value = trimmed.slice(separator + 1).trim()
    if (!/^[A-Z0-9_]+$/.test(key)) {
      errors.push(`line ${index + 1}: invalid env key ${JSON.stringify(key)}`)
      return
    }

    env[key] = value
  })

  if (errors.length > 0) {
    throw new Error(
      `Invalid gateway env template:\n${errors.map((error) => `- ${error}`).join("\n")}`,
    )
  }

  return env
}

function requiredForTemplate(input: {
  readonly capabilities: BootResourceCapabilities | null
  readonly contract: BootEnvTemplateContract
  readonly mode: Exclude<ReturnType<typeof resolveBootEnvMode>, "default">
  readonly name: string
  readonly requiredIn: string
}): boolean {
  if (input.requiredIn !== "always" && input.requiredIn !== input.mode) {
    return false
  }
  if (input.contract !== COMPILED_OPERATOR_TEMPLATE_CONTRACT) return true
  if (
    input.name === "OUTER_SERVED_WEB_APP_ROOT" &&
    input.capabilities?.embeddedWebShell
  )
    return false
  if (
    input.name === "OUTER_MARKETPLACE_ROOT" &&
    input.capabilities?.bundledPlugins
  )
    return false
  return true
}

export function validateBootEnvTemplate(input: {
  readonly capabilities: TemplateCapabilities | null
  readonly contents: string
  readonly contract: BootEnvTemplateContract
  readonly logicalPath: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const templateEnv = parseEnvTemplate(input.contents)
    const mode = resolveBootEnvMode(templateEnv)
    if (mode === "default") {
      return yield* Effect.fail(
        new Error(
          `${input.logicalPath} must set OUTER_BOOT_ENV_CONTRACT to hosted, hosted-compose or self-host.`,
        ),
      )
    }
    const compiledOperatorTemplate =
      input.contract === COMPILED_OPERATOR_TEMPLATE_CONTRACT
    if (compiledOperatorTemplate !== (input.capabilities !== null)) {
      return yield* Effect.fail(
        new Error(
          "Gateway env template capabilities must be present exactly for the compiled operator template contract.",
        ),
      )
    }
    const capabilities: BootResourceCapabilities | null =
      input.capabilities === null
        ? null
        : {
            ...input.capabilities,
            bundledPlugins:
              !templateEnv.OUTER_GATEWAY_MARKETPLACE_CATALOG_SHA256?.trim(),
          }

    const requiredNames = new Set(
      bootEnvContractForMode(mode)
        .filter((entry) =>
          requiredForTemplate({
            contract: input.contract,
            capabilities,
            mode,
            name: entry.name,
            requiredIn: entry.requiredIn,
          }),
        )
        .map((entry) => entry.name),
    )
    const omitted = [...requiredNames].filter((name) => !(name in templateEnv))
    if (omitted.length > 0) {
      return yield* Effect.fail(
        new Error(
          `gateway env template omits ${mode} variable(s): ${omitted.join(", ")}`,
        ),
      )
    }

    const tempRoot = yield* fileSystem.makeTempDirectory()
    const webRoot = path.join(tempRoot, "web-dist")
    const marketplaceRoot = path.join(tempRoot, "marketplace")
    yield* fileSystem.makeDirectory(webRoot, { recursive: true })
    yield* fileSystem.makeDirectory(marketplaceRoot, { recursive: true })

    const validationEnv: BootEnvInput = {
      ...templateEnv,
      OUTER_MARKETPLACE_ROOT:
        templateEnv.OUTER_MARKETPLACE_ROOT === undefined
          ? undefined
          : marketplaceRoot,
      OUTER_SERVED_WEB_APP_ROOT: capabilities?.embeddedWebShell
        ? templateEnv.OUTER_SERVED_WEB_APP_ROOT
        : templateEnv.OUTER_SERVED_WEB_APP_ROOT === undefined
          ? undefined
          : webRoot,
    }

    const result = yield* validateBootEnv({
      mode,
      env: validationEnv,
      capabilities: capabilities ?? {
        embeddedWebShell: false,
        bundledPlugins: false,
      },
    }).pipe(
      Effect.ensuring(
        fileSystem
          .remove(tempRoot, { recursive: true, force: true })
          .pipe(Effect.ignore),
      ),
    )

    if (!result.ok) {
      return yield* Effect.fail(new Error(bootEnvValidationReport(result)))
    }

    return { mode, requiredNames: [...requiredNames] } as const
  })
}

const program = Effect.gen(function* () {
  const fileSystem = yield* FileSystem
  const path = yield* Path
  const { capabilities, contract, templatePath } = parseTemplateValidationArgs(
    process.argv.slice(2),
  )
  const absoluteTemplatePath = path.resolve(templatePath)
  const contents = yield* fileSystem.readFileString(absoluteTemplatePath)
  const result = yield* validateBootEnvTemplate({
    contents,
    capabilities,
    contract,
    logicalPath: absoluteTemplatePath,
  })

  yield* Console.log(
    `Validated ${absoluteTemplatePath} against ${result.requiredNames.length} ${result.mode} ${contract} boot-env variable(s).`,
  )
}).pipe(Effect.provide(platformLayer))

if (import.meta.main) BunRuntime.runMain(program)
