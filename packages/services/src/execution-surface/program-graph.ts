import type Compiler from "typescript"
import { createHash } from "node:crypto"
import {
  SpaceProgramRunInputSchema,
  type SpaceProgramRunInput,
} from "@outer/gate/contracts/space-resources"
import { Data, Effect, Schema } from "effect"
import {
  workflowSourceBytes,
  workflowFileCount,
  workflowImportDepth,
} from "#services/execution-surface/runtime"
import { ToolProgramBudget } from "#services/execution-surface/tool-program-contracts"

const validFile = Schema.is(SpaceProgramRunInputSchema)
const bytes = new TextEncoder()
const oldNamespaces = new Set(["mcp", "tool", "processor", "service"])

export class ProgramSourceError extends Data.TaggedError("ProgramSourceError")<{
  readonly message: string
  readonly location?: {
    readonly source: string
    readonly line: number
    readonly column: number
  }
}> {
  get description() {
    const point = this.location
    return point
      ? point.source +
          ":" +
          point.line +
          ":" +
          point.column +
          " " +
          this.message
      : this.message
  }
}

export function invalidProgramSource(
  message: string,
  location?: ProgramSourceError["location"],
) {
  return new ProgramSourceError(location ? { message, location } : { message })
}

function atNode(
  tree: Compiler.SourceFile,
  node: Compiler.Node,
  message: string,
) {
  const point = tree.getLineAndCharacterOfPosition(node.getStart(tree))
  return invalidProgramSource(message, {
    source: tree.fileName,
    line: point.line + 1,
    column: point.character + 1,
  })
}

export function programGraphLoader(ts: typeof Compiler) {
  function declaresBudget(name: Compiler.BindingName): boolean {
    if (ts.isIdentifier(name)) return name.text === "budget"
    return name.elements.some(
      (element) =>
        !ts.isOmittedExpression(element) && declaresBudget(element.name),
    )
  }

  function entryBudget(
    tree: Compiler.SourceFile,
  ): ToolProgramBudget | undefined {
    let result: ToolProgramBudget | undefined
    const message =
      "Export budget as a const object with literal maxToolCalls (zero or more) or timeoutMs (positive)."
    const reject = (node: Compiler.Node): never => {
      throw atNode(tree, node, message)
    }
    for (const statement of tree.statements) {
      if (
        ts.isExportDeclaration(statement) &&
        !statement.isTypeOnly &&
        statement.exportClause &&
        (ts.isNamedExports(statement.exportClause)
          ? statement.exportClause.elements.some(
              (element) =>
                !element.isTypeOnly && element.name.text === "budget",
            )
          : statement.exportClause.name.text === "budget")
      )
        return reject(statement)
      if (
        !ts.canHaveModifiers(statement) ||
        !ts
          .getModifiers(statement)
          ?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
      )
        continue
      if (!ts.isVariableStatement(statement)) {
        if (
          (ts.isFunctionDeclaration(statement) ||
            ts.isClassDeclaration(statement) ||
            ts.isEnumDeclaration(statement)) &&
          statement.name?.text === "budget"
        )
          return reject(statement)
        continue
      }
      for (const declaration of statement.declarationList.declarations) {
        if (!declaresBudget(declaration.name)) continue
        if (!ts.isIdentifier(declaration.name)) return reject(declaration)
        if (
          result ||
          !(statement.declarationList.flags & ts.NodeFlags.Const) ||
          !declaration.initializer
        )
          return reject(declaration)
        let expression = declaration.initializer
        while (
          ts.isAsExpression(expression) ||
          ts.isSatisfiesExpression(expression) ||
          ts.isParenthesizedExpression(expression)
        )
          expression = expression.expression
        if (!ts.isObjectLiteralExpression(expression)) return reject(expression)
        const limits: Record<string, number> = {}
        for (const property of expression.properties) {
          if (
            !ts.isPropertyAssignment(property) ||
            !(
              ts.isIdentifier(property.name) ||
              ts.isStringLiteral(property.name)
            ) ||
            !ts.isNumericLiteral(property.initializer)
          )
            return reject(property)
          const key = property.name.text
          const value = Number(property.initializer.text)
          if (
            (key !== "maxToolCalls" && key !== "timeoutMs") ||
            Object.hasOwn(limits, key) ||
            !Number.isSafeInteger(value)
          )
            return reject(property)
          limits[key] = value
        }
        if (!Schema.is(ToolProgramBudget)(limits)) return reject(expression)
        result = limits
      }
    }
    return result
  }

  function referencedTools(tree: Compiler.SourceFile, paths: Set<string>) {
    let legacy = false
    function visit(node: Compiler.Node) {
      if (
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)
      ) {
        const segments: string[] = []
        let base: Compiler.Node = node
        while (
          ts.isPropertyAccessExpression(base) ||
          ts.isElementAccessExpression(base)
        ) {
          const segment = ts.isPropertyAccessExpression(base)
            ? base.name.text
            : ts.isStringLiteralLike(base.argumentExpression)
              ? base.argumentExpression.text
              : undefined
          if (!segment || segments.length >= 16) break
          segments.push(segment)
          base = base.expression
        }
        if (ts.isIdentifier(base) && base.text === "tools" && segments.length) {
          segments.reverse()
          if (segments.length >= 3 && oldNamespaces.has(segments[0]!))
            legacy = true
          if (segments.length > 1) {
            const key = "tools." + segments.join(".")
            paths.add(key === "tools.tasks.spawn" ? "tools.tasks.create" : key)
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
    return legacy
  }

  function parseModule(
    path: string,
    source: string,
    entry: boolean,
    paths: Set<string>,
  ) {
    return Effect.gen(function* () {
      const tree = ts.createSourceFile(
        path,
        source,
        ts.ScriptTarget.ESNext,
        true,
        ts.ScriptKind.TS,
      )
      function forbidden(node: Compiler.Node): Compiler.Node | undefined {
        if (
          node.kind === ts.SyntaxKind.ImportKeyword ||
          ts.isImportEqualsDeclaration(node) ||
          ts.isMetaProperty(node)
        )
          return node
        return ts.forEachChild(node, forbidden)
      }
      const disallowed = forbidden(tree)
      if (disallowed)
        return yield* atNode(
          tree,
          disallowed,
          "Programs require static imports.",
        )
      const imports = new Map<string, string>()
      const legacy = referencedTools(tree, paths)
      for (const statement of tree.statements) {
        if (
          !ts.isImportDeclaration(statement) &&
          !ts.isExportDeclaration(statement)
        )
          continue
        const specifier = statement.moduleSpecifier
        if (!specifier) continue
        if (!ts.isStringLiteral(specifier) || statement.attributes)
          return yield* atNode(tree, specifier, "Expected a literal import.")
        const key = specifier.text
        const file = path.slice(0, path.lastIndexOf("/") + 1) + key.slice(2)
        if (!key.startsWith("./") || !validFile({ file }))
          return yield* atNode(
            tree,
            specifier,
            "Use static relative imports such as ./helper.ts.",
          )
        imports.set(key, file)
      }
      const handler = tree.statements.some(
        (statement) =>
          (ts.isExportAssignment(statement) && !statement.isExportEquals) ||
          (ts.isFunctionDeclaration(statement) &&
            statement.modifiers?.some(
              (m) => m.kind === ts.SyntaxKind.DefaultKeyword,
            )),
      )
      const budget = yield* Effect.try({
        try: () => (entry ? entryBudget(tree) : undefined),
        catch: (cause) =>
          cause instanceof ProgramSourceError
            ? cause
            : invalidProgramSource("Invalid entrypoint budget."),
      })
      return {
        imports,
        legacy,
        module: ts.isExternalModule(tree),
        handler,
        budget,
      }
    })
  }

  return function capture<E = never, R = never>(
    request: Pick<SpaceProgramRunInput, "source" | "file">,
    read:
      | ((path: string, remaining: number) => Effect.Effect<string, E, R>)
      | undefined,
    workflow: boolean,
  ) {
    return Effect.gen(function* () {
      const entry = request.file ?? "inline.ts"
      if (entry !== "inline.ts" && !validFile({ file: entry }))
        return yield* invalidProgramSource("Invalid program entrypoint.")
      let remaining = workflowSourceBytes
      const pending = new Set<string>()
      const depths = new Map<string, number>()
      const paths = new Set<string>()
      const files = new Map<string, { source: string; digest: string }>()
      let moduleEntry = false
      let legacy = false
      let budget: ToolProgramBudget | undefined
      function load(
        path: string,
        depth: number,
      ): Effect.Effect<number, ProgramSourceError | E, R> {
        return Effect.gen(function* () {
          const height = depths.get(path)
          if (depth + (height ?? 0) > workflowImportDepth || pending.has(path))
            return yield* invalidProgramSource(
              "Program imports are cyclic or too deep.",
            )
          if (height !== undefined) return height
          if (files.size >= workflowFileCount)
            return yield* invalidProgramSource(
              "A program may contain at most 16 files.",
            )
          pending.add(path)
          const source =
            path === entry && request.source !== undefined
              ? request.source
              : read
                ? yield* read(path, remaining)
                : yield* invalidProgramSource(
                    "This adapter cannot load saved programs.",
                  )
          remaining -= bytes.encode(source).length
          if (remaining < 0 || !source.trim())
            return yield* invalidProgramSource(
              "The program is empty or exceeds 256 KiB.",
            )
          files.set(path, {
            source,
            digest:
              "sha256:" + createHash("sha256").update(source).digest("hex"),
          })
          const parsed = yield* parseModule(path, source, path === entry, paths)
          legacy ||= parsed.legacy
          if (path === entry) budget = parsed.budget
          if (path === entry && !parsed.module && !workflow) return 0
          if (path === entry) moduleEntry = true
          if (path === entry && !parsed.handler)
            return yield* invalidProgramSource(
              "Export a default handler from " + path + ".",
            )
          if (!parsed.module)
            return yield* invalidProgramSource(path + " must export a module.")
          let maximum = 0
          for (const dependency of parsed.imports.values())
            maximum = Math.max(
              maximum,
              1 + (yield* load(dependency, depth + 1)),
            )
          pending.delete(path)
          depths.set(path, maximum)
          return maximum
        })
      }
      yield* load(entry, 0)
      return { entry, files, paths, legacy, moduleEntry, budget }
    })
  }
}
