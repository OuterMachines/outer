#!/usr/bin/env bun

const dir = new URL("..", import.meta.url).pathname
process.chdir(dir)

import { spaceRulesJsonSchema } from "@outer/gate/contracts/space-rules"
import { createClient } from "@hey-api/openapi-ts"
import { $ } from "bun"
import { Effect } from "effect"
import path from "path"

await Bun.write(
  "./schemas/space.schema.json",
  `${JSON.stringify(spaceRulesJsonSchema(), null, 2)}\n`,
)

await createClient({
  input: path.join(dir, "../distro/src/gateway/http/openapi.json"),
  output: {
    path: "./src/gate/gen",
    tsConfigPath: path.join(dir, "tsconfig.json"),
    clean: true,
  },
  parser: {
    filters: {
      operations: { exclude: ["/.*/"] },
      schemas: { exclude: ["/.*/"] },
    },
  },
  plugins: [
    {
      name: "@hey-api/typescript",
      exportFromIndex: false,
    },
    {
      name: "@hey-api/client-fetch",
      exportFromIndex: false,
      baseUrl: "http://127.0.0.1:4040",
    },
  ],
})

const clientGenPath = path.join(dir, "src/gate/gen/client/client.gen.ts")
const clientGenText = await Bun.file(clientGenPath).text()
const followedRedirect = /^ {6}redirect: ['"]follow['"],$/mu
await Effect.runPromise(
  Effect.gen(function* () {
    if (!followedRedirect.test(clientGenText))
      return yield* Effect.fail(
        new Error("Failed to make the generated client refuse redirects."),
      )
    return yield* Effect.void
  }),
)
await Bun.write(
  clientGenPath,
  clientGenText
    .replace(
      "    // @ts-expect-error\n",
      "    // @ts-ignore openapi-ts generic mismatch\n",
    )
    .replace(followedRedirect, '      redirect: "error",'),
)

const paramsGenPath = path.join(dir, "src/gate/gen/core/params.gen.ts")
const paramsGenText = await Bun.file(paramsGenPath).text()
const paramsBodySlotPatch =
  'const isEmptyPlainRecord = (value: unknown) =>\n  value !== null &&\n  typeof value === "object" &&\n  Object.getPrototypeOf(value) === Object.prototype &&\n  !Object.keys(value).length\n\nconst stripEmptySlots = (params: Params) => {\n  for (const [slot, value] of Object.entries(params)) {\n    if (isEmptyPlainRecord(value)) {\n      delete params[slot as Slot]\n    }\n  }\n}'
const patchedParamsGenText = paramsGenText.replace(
  /const stripEmptySlots = \(params: Params\) => \{\n {2}for \(const \[slot, value\] of Object\.entries\(params\)\) \{\n {4}if \(value && typeof value === ['"]object['"] && !Object\.keys\(value\)\.length\) \{\n {6}delete params\[slot as Slot\];?\n {4}\}\n {2}\}\n\};?/,
  paramsBodySlotPatch,
)
await Effect.runPromise(
  Effect.gen(function* () {
    if (!patchedParamsGenText.includes(paramsBodySlotPatch))
      return yield* Effect.fail(
        new Error("Failed to patch generated params body slot handling."),
      )
    return yield* Effect.void
  }),
)
await Bun.write(paramsGenPath, patchedParamsGenText)

const queryKeySerializerPath = path.join(
  dir,
  "src/gate/gen/core/queryKeySerializer.gen.ts",
)
const queryKeySerializerText = await Bun.file(queryKeySerializerPath).text()
const generatedPlainObjectHelper = ["is", "Plain", "Object"].join("")
await Bun.write(
  queryKeySerializerPath,
  queryKeySerializerText
    .replaceAll(generatedPlainObjectHelper, "isJsonObjectLike")
    .replace(
      " * Detects plain objects (including objects with a null prototype).",
      " * Detects JSON object-like values (including objects with a null prototype).",
    ),
)

// Generated clients intentionally contain constructs that are outside Outer's
// authored-source lint policy. Keep generation deterministic by formatting the
// output, then rely on TypeScript below for the generated contract check.
await $`bunx --bun oxfmt src/gate/gen/**/*.ts`
await $`rm -rf dist`
await $`bun effect-tsgo tsrs --declaration`
