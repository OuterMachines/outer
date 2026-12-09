import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { isExactOwnerFile } from "../../shared/exact-owner-files.ts"

const conventionalServiceConstructor =
  /^make(?!Fake|Test)[A-Z][A-Za-z0-9_$]*(?:Provider|Repository|Service)$/u
const testFile = /\.(?:test|spec)\.[cm]?[jt]sx?$/u

type ConstructorOwner = {
  readonly source: string
  readonly names: ReadonlyArray<string>
  readonly allowedFiles?: ReadonlyArray<string>
}

type ServiceConstructorOptions = {
  readonly allowedFiles?: ReadonlyArray<string>
  readonly constructors?: ReadonlyArray<ConstructorOwner>
  readonly nonConstructors?: ReadonlyArray<{
    readonly source: string
    readonly names: ReadonlyArray<string>
  }>
}

function normalizedPath(value: string): string {
  return value.replaceAll("\\", "/")
}

function options(value: ReadonlyArray<unknown> | undefined) {
  const option = value?.[0]
  return typeof option === "object" && option !== null && !Array.isArray(option)
    ? (option as ServiceConstructorOptions)
    : {}
}

function isProjectOwnedSource(source: string): boolean {
  return (
    source.startsWith("./") ||
    source.startsWith("../") ||
    source.startsWith("#") ||
    source === "@outer" ||
    source.startsWith("@outer/")
  )
}

function importedName(specifier: ESTree.ImportSpecifier): string {
  return specifier.imported.type === "Identifier"
    ? specifier.imported.name
    : specifier.imported.value
}

function matchesPair(
  entries:
    | ReadonlyArray<{
        readonly source: string
        readonly names: ReadonlyArray<string>
      }>
    | undefined,
  source: string,
  name: string,
): boolean {
  return (
    entries?.some(
      (entry) => entry.source === source && entry.names.includes(name),
    ) === true
  )
}

function ownersFor(
  entries: ReadonlyArray<ConstructorOwner> | undefined,
  source: string,
  name: string,
): ReadonlyArray<string> {
  return (
    entries?.find(
      (entry) => entry.source === source && entry.names.includes(name),
    )?.allowedFiles ?? []
  )
}

function sameModuleOwnerTest(filename: string, source: string): boolean {
  if (!testFile.test(filename)) return false
  if (source.startsWith("@outer/")) {
    const [, packageName, ...moduleSegments] = source.split("/")
    if (
      !packageName ||
      moduleSegments.length === 0 ||
      moduleSegments.some(
        (segment) => segment === "" || segment === "." || segment === "..",
      )
    ) {
      return false
    }
    const sourceModule = moduleSegments
      .join("/")
      .replace(/\.[cm]?[jt]sx?$/u, "")
    const ownerModule = `packages/${packageName}/src/${sourceModule}`
    const testModule = normalizedPath(filename).replace(
      /\.(?:test|spec)\.[cm]?[jt]sx?$/u,
      "",
    )
    return testModule === ownerModule || testModule.endsWith(`/${ownerModule}`)
  }
  if (!source.startsWith(".") && !source.startsWith("#")) return false
  const sourceBase = source
    .split("/")
    .at(-1)
    ?.replace(/\.[cm]?[jt]sx?$/u, "")
  const fileBase = normalizedPath(filename)
    .split("/")
    .at(-1)
    ?.replace(/\.(?:test|spec)\.[cm]?[jt]sx?$/u, "")
  return sourceBase !== undefined && sourceBase === fileBase
}

/** Keep concrete Effect service construction inside its owner and composition roots. */
export const noServiceConstructorImportsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow imports of Outer Effect service constructors outside exact owner and composition modules.",
    },
    messages: {
      serviceConstructorImport:
        'Do not import Effect service constructor "{{name}}" here. Runtime code yields the service tag; composition roots import the owning Layer.',
    },
    schema: [
      {
        type: "object",
        properties: {
          allowedFiles: { type: "array", items: { type: "string" } },
          constructors: {
            type: "array",
            items: {
              type: "object",
              properties: {
                source: { type: "string" },
                names: { type: "array", items: { type: "string" } },
                allowedFiles: {
                  type: "array",
                  items: { type: "string" },
                },
              },
              required: ["source", "names"],
              additionalProperties: false,
            },
          },
          nonConstructors: {
            type: "array",
            items: {
              type: "object",
              properties: {
                source: { type: "string" },
                names: { type: "array", items: { type: "string" } },
              },
              required: ["source", "names"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const configured = options(context.options)
    const filename = normalizedPath(context.filename)
    if (isExactOwnerFile(filename, configured.allowedFiles ?? [])) return {}

    return {
      ImportDeclaration(node) {
        const source = node.source.value
        if (!isProjectOwnedSource(source)) return

        for (const specifier of node.specifiers) {
          if (specifier.type !== "ImportSpecifier") continue

          const name = importedName(specifier)
          if (matchesPair(configured.nonConstructors, source, name)) continue
          if (
            !conventionalServiceConstructor.test(name) &&
            !matchesPair(configured.constructors, source, name)
          ) {
            continue
          }
          if (
            sameModuleOwnerTest(filename, source) ||
            isExactOwnerFile(
              filename,
              ownersFor(configured.constructors, source, name),
            )
          ) {
            continue
          }

          context.report({
            node: specifier,
            messageId: "serviceConstructorImport",
            data: { name },
          })
        }
      },
    }
  },
})
