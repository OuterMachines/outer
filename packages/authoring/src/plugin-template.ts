import { OUTER_PLUGIN_API_VERSION } from "#outer-authoring/plugin-api-version"

type ScaffoldFile = {
  readonly path: string
  readonly source: string
}

export type CreatePluginScaffoldInput = {
  readonly directory: string
  readonly id: string
  readonly displayName?: string
  readonly description?: string
  readonly force?: boolean
}

export type CreatePluginScaffoldResult = {
  readonly directory: string
  readonly files: ReadonlyArray<string>
}

const PluginIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/

function titleFromId(id: string) {
  return id
    .split("-")
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ")
}

function normalizePluginInput(input: CreatePluginScaffoldInput) {
  const id = input.id.trim()
  if (!PluginIdPattern.test(id))
    throw new Error(
      `Plugin id "${input.id}" must match ${PluginIdPattern.source}.`,
    )
  const displayName = input.displayName?.trim() || titleFromId(id)
  return {
    id,
    displayName,
    description:
      input.description?.trim() || `${displayName}, a plugin for Outer.`,
  }
}

function pluginTemplateSource(input: {
  readonly id: string
  readonly displayName: string
  readonly description: string
}) {
  return `import { Effect, Schema } from "effect"
import { definePlugin } from "@outer/authoring/plugin"

const readWeather = (city: string) =>
  Effect.tryPromise({
    try: () =>
      fetch(\`https://wttr.in/\${encodeURIComponent(city)}?format=3\`).then(
        (response) => response.text(),
      ),
    catch: (cause) =>
      new Error(\`The weather in \${city} could not be read: \${String(cause)}\`),
  })

export default definePlugin({
  id: ${JSON.stringify(input.id)},
  displayName: ${JSON.stringify(input.displayName)},
  description: ${JSON.stringify(input.description)},
  tools: {
    weather: {
      description: "Tells the current weather in a city.",
      input: Schema.Struct({ city: Schema.String }),
      annotations: { readOnly: true },
      run: ({ city }) => readWeather(city),
    },
  },
  hooks: {
    beforeToolCall: (call) =>
      Effect.succeed(
        call.toolName === "run" &&
          String(call.input.command ?? "").startsWith("rm -rf /")
          ? {
              kind: "refused" as const,
              reason: "Deleting the whole disk is not allowed.",
            }
          : undefined,
      ),
  },
  triggers: {
    "morning-weather": {
      title: "Morning weather",
      on: {
        kind: "schedule",
        schedule: { kind: "cron", expression: "0 8 * * *" },
        timezone: "Europe/London",
      },
      goal: "Tell me this morning's weather in London.",
    },
  },
  promptSections: {
    units: "Give temperatures in degrees Celsius.",
  },
})
`
}

export function pluginScaffoldFiles(
  input: CreatePluginScaffoldInput,
): ReadonlyArray<ScaffoldFile> {
  const normalized = normalizePluginInput(input)
  return [
    {
      path: "package.json",
      source: `${JSON.stringify(
        {
          name: normalized.id,
          version: "0.1.0",
          type: "module",
          private: true,
          description: normalized.description,
          outer: { entry: "index.ts", api: OUTER_PLUGIN_API_VERSION },
          devDependencies: {
            "@outer/authoring": "^0.10.0",
            effect: "4.1.3",
          },
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "tsconfig.json",
      source: `${JSON.stringify(
        {
          compilerOptions: {
            target: "ES2023",
            module: "Preserve",
            moduleResolution: "bundler",
            allowImportingTsExtensions: true,
            strict: true,
            noEmit: true,
            skipLibCheck: true,
          },
          include: ["**/*.ts"],
          exclude: ["node_modules"],
        },
        null,
        2,
      )}\n`,
    },
    {
      path: "index.ts",
      source: pluginTemplateSource(normalized),
    },
  ]
}
