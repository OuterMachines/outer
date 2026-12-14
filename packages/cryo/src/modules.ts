import ts from "typescript"
import type { CryoJsonValue } from "#cryo/json"
import type { FlattenedHostCatalog } from "#cryo/host"
import { buildWrappedProgramScript } from "#cryo/bootstrap"
import {
  graphDigest,
  moduleDigest,
  validateModulePlan,
  type CryoModulePlan,
} from "#cryo/module-plan"

export interface CryoModuleGraph {
  readonly entry: string
  readonly files: Readonly<Record<string, string>>
}

export class CryoModuleSyntaxError extends SyntaxError {
  readonly location: {
    readonly source: string
    readonly line: number
    readonly column: number
  }
  readonly diagnostic: string
  constructor(
    source: string,
    line: number,
    column: number,
    diagnostic: string,
  ) {
    super(source + ":" + line + ":" + column + " " + diagnostic)
    this.location = { source, line, column }
    this.diagnostic = diagnostic
  }
}

export interface CryoHostModule {
  readonly version: string
  readonly exports: Readonly<Record<string, string>>
}
export type CryoHostModules = Readonly<Record<string, CryoHostModule>>
export type CryoVirtualModules = Readonly<
  Record<string, { readonly version: string; readonly source: string }>
>

const byteLimit = 256 * 1024
const legalFile = (file: string) =>
  Boolean(
    file &&
    Buffer.byteLength(file) < 256 &&
    !/[\\:\x00-\x1f?#%]/u.test(file) &&
    !file.startsWith("@") &&
    /\.(?:m?[jt]s)$/u.test(file) &&
    file.split("/").every((s) => s && s !== "." && s !== ".."),
  )

const stableKeys = (modules: CryoHostModules) =>
  Object.keys(modules)
    .sort()
    .map((name) => {
      const descriptor = modules[name]!
      return [
        name,
        descriptor.version,
        Object.entries(descriptor.exports).sort(([a], [b]) =>
          a < b ? -1 : a > b ? 1 : 0,
        ),
      ]
    })
export function moduleHostFingerprint(
  catalog: FlattenedHostCatalog,
  modules: CryoHostModules = {},
) {
  return moduleDigest([
    stableKeys(modules),
    catalog.descriptors
      .map((d) => [d.name, d.durable, d.inputSchema] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  ])
}

export function prepareCryoModules(
  graph: CryoModuleGraph,
  options: {
    readonly virtualModules?: CryoVirtualModules
    readonly hostSha256: string
    readonly launcher: string
  },
): CryoModulePlan {
  const { files, entry } = graph
  const virtual = options.virtualModules ?? {}
  const ordered: { name: string; source: string }[] = []
  const visiting = new Set<string>()
  const loaded = new Set<string>()
  if (
    !legalFile(entry) ||
    !Object.hasOwn(files, entry) ||
    Object.keys(files).length > 16 ||
    Object.keys(virtual).length > 8
  )
    throw new TypeError("Invalid module entry or too many modules")
  let remaining = byteLimit
  for (const [path, source] of Object.entries(files)) {
    if (!legalFile(path) || !source.trim() || Object.hasOwn(virtual, path))
      throw new TypeError("Invalid module path or empty source")
    remaining -= Buffer.byteLength(source)
    if (remaining < 0) throw new RangeError("Module sources exceed 256 KiB")
  }
  for (const [name, record] of Object.entries(virtual)) {
    if (
      !/^[a-zA-Z0-9@][a-zA-Z0-9:@/._-]*$/u.test(name) ||
      !record.version.trim() ||
      name === "cryo:entry" ||
      !record.source.trim()
    )
      throw new TypeError("Invalid virtual module")
    ordered.push({ name, source: record.source })
  }
  const visit = (path: string, depth: number) => {
    if (depth > 8 || visiting.has(path))
      throw new TypeError("Imports are cyclic or too deep")
    if (loaded.has(path)) return
    if (!Object.hasOwn(files, path))
      throw new TypeError("Module is outside the supplied graph: " + path)
    visiting.add(path)
    const source = files[path]!
    const tree = ts.createSourceFile(
      path,
      source,
      ts.ScriptTarget.ESNext,
      true,
      ts.ScriptKind.TS,
    )
    function check(node: ts.Node): void {
      if (
        node.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isImportEqualsDeclaration(node) ||
        ts.isMetaProperty(node) ||
        (ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === "require")
      )
        throw new TypeError("Only static module imports are supported")
      ts.forEachChild(node, check)
    }
    check(tree)
    for (const declaration of tree.statements) {
      if (
        !ts.isImportDeclaration(declaration) &&
        !ts.isExportDeclaration(declaration)
      )
        continue
      const spec = declaration.moduleSpecifier
      if (!spec) continue
      if (!ts.isStringLiteral(spec) || declaration.attributes)
        throw new TypeError("Expected a static module specifier")
      const name = spec.text
      if (!name.startsWith("cryo:") && Object.hasOwn(virtual, name)) continue
      const target = path.slice(0, path.lastIndexOf("/") + 1) + name.slice(2)
      if (!name.startsWith("./") || !legalFile(target))
        throw new TypeError(
          "Expected a declared virtual module or a relative file",
        )
      visit(target, depth + 1)
    }
    const compiled = ts.transpileModule(source, {
      fileName: path,
      reportDiagnostics: true,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        isolatedModules: true,
        verbatimModuleSyntax: true,
      },
    })
    const error = compiled.diagnostics?.find(
      (d) => d.category === ts.DiagnosticCategory.Error,
    )
    if (error) {
      const diagnostic = ts.flattenDiagnosticMessageText(
        error.messageText,
        "\n",
      )
      if (error.start === undefined)
        throw new SyntaxError(path + " " + diagnostic)
      const point = tree.getLineAndCharacterOfPosition(error.start)
      throw new CryoModuleSyntaxError(
        path,
        point.line + 1,
        point.character + 1,
        diagnostic,
      )
    }
    ordered.push({ name: path, source: compiled.outputText })
    visiting.delete(path)
    loaded.add(path)
  }
  visit(entry, 0)
  if (loaded.size !== Object.keys(files).length)
    throw new TypeError("Unreferenced files in the supplied module graph")
  const identity = {
    format: "cryo.esm.v1" as const,
    entry,
    compiler: "typescript@" + ts.version + "/es2022/esnext",
    sourceSha256: moduleDigest([
      Object.keys(files)
        .sort()
        .map((path) => [path, files[path]]),
      Object.keys(virtual)
        .sort()
        .map((name) => [name, virtual[name]!.version, virtual[name]!.source]),
    ]),
    hostSha256: options.hostSha256,
  }
  const plan = { identity, modules: ordered, launcher: options.launcher }
  const result = {
    ...plan,
    identity: { ...identity, graphSha256: graphDigest(plan) },
  }
  validateModulePlan(result)
  return result
}

export function standaloneModules(
  graph: CryoModuleGraph,
  options: {
    readonly catalog: FlattenedHostCatalog
    readonly hostModules?: CryoHostModules
    readonly input?: CryoJsonValue
    readonly store?: Readonly<Record<string, CryoJsonValue>>
  },
) {
  const { catalog, hostModules = {} } = options
  const virtual: Record<string, { version: string; source: string }> =
    Object.create(null)
  const setup = "cryo:initialize"
  for (const [name, mod] of Object.entries(hostModules)) {
    if (name.startsWith("cryo:") || Object.keys(mod.exports).length > 64)
      throw new TypeError("Invalid host module")
    const source = Object.entries(mod.exports)
      .map(([key, tool]) => {
        const descriptor = catalog.descriptors.find((d) => d.name === tool)
        if (!descriptor || !/^[a-zA-Z_$][\w$]*$/u.test(key))
          throw new TypeError("Invalid host module export")
        const path = [descriptor.namespace, descriptor.localName]
          .filter(Boolean)
          .map((n) => "[" + JSON.stringify(n) + "]")
          .join("")
        return (
          "export const " +
          key +
          "=(input)=>globalThis.tools" +
          path +
          "(input)"
        )
      })
      .join("\n")
    virtual[name] = { version: mod.version, source }
  }
  const program = buildWrappedProgramScript({
    catalog,
    initialStore: options.store,
    jsCode: "return (await pending)()",
  })
  virtual[setup] = {
    version: "1",
    source:
      "let start; const pending=new Promise(resolve=>{start=resolve}); export {start}; export const outcome=" +
      program +
      ";",
  }
  const input = JSON.stringify(options.input ?? null)
  if (Buffer.byteLength(input) > byteLimit)
    throw new RangeError("Module input exceeds 256 KiB")
  return prepareCryoModules(graph, {
    virtualModules: virtual,
    hostSha256: moduleHostFingerprint(catalog, hostModules),
    launcher: [
      "import {start,outcome} from " + JSON.stringify(setup) + ";",
      "import main from " + JSON.stringify(graph.entry) + ";",
      "start(()=>main(JSON.parse(" + JSON.stringify(input) + ")));",
      "export default await outcome;",
    ].join("\n"),
  })
}
