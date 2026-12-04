#!/usr/bin/env bun
import { BunFileSystem, BunPath, BunRuntime } from "@effect/platform-bun"
import { Data, Effect, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import * as PlatformError from "effect/PlatformError"

import {
  type AnyProtocolModule,
  allProtocols,
  DefaultProtocolSettingsSchema,
} from "#services/protocols/index"
import {
  EvidenceSearchProviderConformanceKit,
  ProcessorConformanceKit,
  SecretStoreProviderConformanceKit,
  TelemetrySinkProviderConformanceKit,
  toolProviderConformanceKit,
  toolUiRendererConformanceKit,
  triggerProviderConformanceKit,
} from "#services/protocols/conformance"
import { runPlaceConformance } from "#services/place/conformance"
import { verifyFolderKindProviderConformance } from "#services/folder-kind/conformance"
import { FOLDER_KIND_PROVIDER_OPTIONAL_OPERATIONS } from "#services/folder-kind/service"

type ProtocolDoc = {
  readonly path: string
  readonly source: string
}

function jsonFrontmatterValue(value: string) {
  return JSON.stringify(value)
}

function slugForProtocol(protocol: AnyProtocolModule) {
  return protocol.id.replaceAll(".", "-").replaceAll("_", "-")
}

function titleForProtocol(protocol: AnyProtocolModule) {
  const name = protocol.id
    .replace(/^outer\./, "")
    .split(/[.-]/)
    .filter(Boolean)
    .map((part) => `${part.charAt(0).toUpperCase()}${part.slice(1)}`)
    .join(" ")
  return `${name} Protocol`
}

function tableCell(value: string) {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ")
}

function schemaKind(schema: Schema.Top) {
  return `Effect Schema (${schema.ast._tag})`
}

function settingsSummary(protocol: AnyProtocolModule) {
  if (protocol.settings === DefaultProtocolSettingsSchema) {
    return "`DefaultProtocolSettingsSchema` (`Record<string, unknown> | null`)."
  }
  return `${schemaKind(protocol.settings)} exported by the protocol module.`
}

function providerFace(protocol: AnyProtocolModule) {
  try {
    protocol.provide(() => Effect.never)
    return "Available through `Protocol.provide(...)`."
  } catch {
    return "Not available until the protocol module declares a runtime service tag."
  }
}

function authoritySection(protocol: AnyProtocolModule) {
  if (protocol.authority.length === 0) {
    return "None declared. This protocol grants no authority by itself."
  }
  return `\`\`\`json
${JSON.stringify(protocol.authority, null, 2)}
\`\`\``
}

const PROTOCOLS_MODULE = "@outer/services/protocols"

function kitIn(module: string, kit: string) {
  return `\`${kit}\` from \`${module}\``
}

function kitMadeBy(module: string, make: { readonly name: string }) {
  return kitIn(module, `${make.name}(...)`)
}

const conformanceKits = {
  [EvidenceSearchProviderConformanceKit.protocol.id]: kitIn(
    PROTOCOLS_MODULE,
    "EvidenceSearchProviderConformanceKit",
  ),
  [ProcessorConformanceKit.protocol.id]: kitIn(
    PROTOCOLS_MODULE,
    "ProcessorConformanceKit",
  ),
  [SecretStoreProviderConformanceKit.protocol.id]: kitIn(
    PROTOCOLS_MODULE,
    "SecretStoreProviderConformanceKit",
  ),
  [TelemetrySinkProviderConformanceKit.protocol.id]: kitIn(
    PROTOCOLS_MODULE,
    "TelemetrySinkProviderConformanceKit",
  ),
  [toolUiRendererConformanceKit().protocol.id]: kitMadeBy(
    PROTOCOLS_MODULE,
    toolUiRendererConformanceKit,
  ),
  "outer.tool": kitMadeBy(PROTOCOLS_MODULE, toolProviderConformanceKit),
  "outer.trigger": kitMadeBy(PROTOCOLS_MODULE, triggerProviderConformanceKit),
  "outer.place": kitMadeBy("@outer/services/place", runPlaceConformance),
  "outer.folder-kind-provider": kitMadeBy(
    "@outer/services/folder-kind",
    verifyFolderKindProviderConformance,
  ),
} satisfies Readonly<Record<string, string>>

const optionalOperations = {
  "outer.folder-kind-provider": FOLDER_KIND_PROVIDER_OPTIONAL_OPERATIONS,
} satisfies Readonly<Record<string, ReadonlyArray<string>>>

function conformanceSection(protocol: AnyProtocolModule) {
  const kit =
    conformanceKits[protocol.id] ??
    "No named kit yet; providers are still expected to satisfy the registry schemas"
  const optional: ReadonlyArray<string> = optionalOperations[protocol.id] ?? []
  const codes = (operations: ReadonlyArray<string>) =>
    operations.map((operation) => `\`${operation}\``).join(", ")
  const required = codes(
    Object.keys(protocol.operations).filter(
      (operation) => !optional.includes(operation),
    ),
  )
  const implement =
    optional.length === 0
      ? `- Implement every operation: ${required}.`
      : `- Implement every required operation: ${required}.
- Optionally implement: ${codes(optional)}. The runtime treats each as absent when the provider omits it.`
  return `- Register with \`${protocol.id}\` at \`${protocol.version}\` inside \`${protocol.versionRange}\`.
${implement}
- Decode requests and responses against the operation schemas listed above.
- Run the protocol conformance kit where one exists: ${kit}.`
}

function operationsTable(protocol: AnyProtocolModule) {
  const rows = Object.entries(protocol.operations).map(
    ([name, operation]) =>
      `| \`${name}\` | ${tableCell(operation.summary)} | ${schemaKind(
        operation.request,
      )} | ${schemaKind(operation.response)} |`,
  )
  return [
    "| Operation | Summary | Request | Response |",
    "| --- | --- | --- | --- |",
    ...rows,
  ].join("\n")
}

function protocolPage(protocol: AnyProtocolModule) {
  const title = titleForProtocol(protocol)
  return `---
title: ${jsonFrontmatterValue(title)}
description: ${jsonFrontmatterValue(protocol.summary)}
---

<!-- This file is generated by packages/services/scripts/generate-protocol-docs.ts. -->

${protocol.summary}

| Field | Value |
| --- | --- |
| Protocol ID | \`${protocol.id}\` |
| Version | \`${protocol.version}\` |
| Compatibility range | \`${protocol.versionRange}\` |
| Requirement helper | \`${protocol.id}.require(settings?)\` via the protocol module |
| Provider helper | ${providerFace(protocol)} |

## Settings

${settingsSummary(protocol)}

## Operations

${operationsTable(protocol)}

## Conformance Expectations

${conformanceSection(protocol)}

## Declared Authority

${authoritySection(protocol)}
`
}

function indexPage(protocols: ReadonlyArray<AnyProtocolModule>) {
  const rows = protocols.map((protocol) => {
    const slug = slugForProtocol(protocol)
    return `| [\`${protocol.id}\`](/reference/protocols/${slug}/) | \`${protocol.version}\` | ${tableCell(
      protocol.summary,
    )} |`
  })
  return `---
title: "Protocol Registry"
description: "Generated capability protocol reference from @outer/services."
---

<!-- This file is generated by packages/services/scripts/generate-protocol-docs.ts. -->

These pages are generated from \`@outer/services/protocols\`. A protocol is a
capability standard: canonical ID, version, settings schema, operation
request/response schemas, and declared authority.

The [Protocol Stability Policy](/reference/protocol-stability/) defines the
semver, range, and deprecation rules these entries follow.

| Protocol | Version | Summary |
| --- | --- | --- |
${rows.join("\n")}
`
}

export function protocolDocs(): ReadonlyArray<ProtocolDoc> {
  const protocols = [...allProtocols].sort((left, right) =>
    left.id.localeCompare(right.id),
  )
  return [
    {
      path: "src/content/docs/reference/protocols.md",
      source: indexPage(protocols),
    },
    ...protocols.map((protocol) => ({
      path: `src/content/docs/reference/protocols/${slugForProtocol(
        protocol,
      )}.md`,
      source: protocolPage(protocol),
    })),
  ]
}

const PROTOCOLS_DIRECTORY = "src/content/docs/reference/protocols"

class ProtocolDocsStale extends Data.TaggedError("ProtocolDocsStale")<{
  readonly message: string
}> {}

export function generateProtocolDocs(input: {
  readonly docsRoot: string
}): Effect.Effect<
  ReadonlyArray<string>,
  PlatformError.PlatformError,
  FileSystem | Path
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const docsRoot = path.resolve(input.docsRoot)
    yield* fileSystem.remove(path.join(docsRoot, PROTOCOLS_DIRECTORY), {
      recursive: true,
      force: true,
    })
    const written: string[] = []
    for (const doc of protocolDocs()) {
      const outputPath = path.join(docsRoot, doc.path)
      yield* fileSystem.makeDirectory(path.dirname(outputPath), {
        recursive: true,
      })
      yield* fileSystem.writeFileString(outputPath, doc.source)
      written.push(outputPath)
    }
    return written
  })
}

export function checkProtocolDocs(input: {
  readonly docsRoot: string
}): Effect.Effect<
  number,
  PlatformError.PlatformError | ProtocolDocsStale,
  FileSystem | Path
> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const docsRoot = path.resolve(input.docsRoot)
    const docs = protocolDocs()
    const stale: string[] = []
    for (const doc of docs) {
      const outputPath = path.join(docsRoot, doc.path)
      const committed = (yield* fileSystem.exists(outputPath))
        ? yield* fileSystem.readFileString(outputPath)
        : undefined
      if (committed !== doc.source) stale.push(doc.path)
    }
    for (const protocolId of Object.keys(conformanceKits))
      if (!allProtocols.some((protocol) => protocol.id === protocolId))
        stale.push(`a conformance kit for ${protocolId}, which no protocol has`)
    const generated = new Set(docs.map((doc) => doc.path))
    for (const name of yield* fileSystem.readDirectory(
      path.join(docsRoot, PROTOCOLS_DIRECTORY),
    )) {
      const page = `${PROTOCOLS_DIRECTORY}/${name}`
      if (!generated.has(page)) stale.push(page)
    }
    if (stale.length > 0)
      return yield* new ProtocolDocsStale({
        message: `The protocol pages do not match @outer/services/protocols: ${stale.join(", ")}. Run bun run --cwd products/docs generate:protocol-docs.`,
      })
    return docs.length
  })
}

const checking = process.argv.includes("--check")
const docsRoot =
  process.argv.slice(2).find((argument) => argument !== "--check") ??
  "../../products/docs"

BunRuntime.runMain(
  (checking
    ? checkProtocolDocs({ docsRoot }).pipe(
        Effect.flatMap((pages) =>
          Effect.log(`The ${pages} protocol pages match their protocols.`),
        ),
      )
    : generateProtocolDocs({ docsRoot })
  ).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer)),
)
