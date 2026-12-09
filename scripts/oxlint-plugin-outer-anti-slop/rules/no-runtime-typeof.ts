import { defineRule } from "@oxlint/plugins"
import type { ESTree, Scope, SourceCode, Variable } from "@oxlint/plugins"

import {
  exactOwnerFiles,
  isExactOwnerFile,
} from "../shared/exact-owner-files.ts"

type AllowedFunctionOwner = {
  readonly file: string
  readonly names: ReadonlyArray<string>
}

type RuntimeTypeofOptions = {
  readonly allowedFiles?: ReadonlyArray<string>
  readonly allowedFunctions?: ReadonlyArray<AllowedFunctionOwner>
}

function configuredOptions(
  value: ReadonlyArray<unknown> | undefined,
): RuntimeTypeofOptions {
  const option = value?.[0]
  return typeof option === "object" && option !== null && !Array.isArray(option)
    ? (option as RuntimeTypeofOptions)
    : {}
}

function resolveVariable(
  sourceCode: SourceCode,
  identifier: ESTree.IdentifierReference,
): Variable | null {
  let scope: Scope | null = sourceCode.getScope(identifier)
  while (scope !== null) {
    const variable = scope.set.get(identifier.name)
    if (variable !== undefined) return variable
    scope = scope.upper
  }
  return null
}

function typeTextIsOpen(sourceCode: SourceCode, node: ESTree.Node): boolean {
  return /\b(?:any|unknown)\b/u.test(sourceCode.getText(node))
}

function bindingIsOpen(
  sourceCode: SourceCode,
  variable: Variable,
  visited: Set<Variable>,
): boolean {
  if (visited.has(variable)) return false
  visited.add(variable)

  if (variable.defs.length !== 1) return false
  const [definition] = variable.defs
  if (definition === undefined) return false

  if (
    definition.name.typeAnnotation !== null &&
    definition.name.typeAnnotation !== undefined
  ) {
    return typeTextIsOpen(sourceCode, definition.name.typeAnnotation)
  }

  if (
    definition.type === "Variable" &&
    definition.node.type === "VariableDeclarator" &&
    definition.node.init !== null
  ) {
    return expressionHasOpenProvenance(
      sourceCode,
      definition.node.init,
      visited,
    )
  }

  return false
}

function expressionHasOpenProvenance(
  sourceCode: SourceCode,
  expression: ESTree.Expression,
  visited = new Set<Variable>(),
): boolean {
  switch (expression.type) {
    case "Identifier": {
      const variable = resolveVariable(sourceCode, expression)
      return variable !== null && bindingIsOpen(sourceCode, variable, visited)
    }
    case "ChainExpression":
      return expressionHasOpenProvenance(
        sourceCode,
        expression.expression,
        visited,
      )
    case "MemberExpression":
      return expressionHasOpenProvenance(sourceCode, expression.object, visited)
    case "ParenthesizedExpression":
    case "TSAsExpression":
    case "TSNonNullExpression":
    case "TSSatisfiesExpression":
    case "TSTypeAssertion":
      return (
        typeTextIsOpen(sourceCode, expression) ||
        expressionHasOpenProvenance(sourceCode, expression.expression, visited)
      )
    case "CallExpression":
      return (
        expression.callee.type === "MemberExpression" &&
        !expression.callee.computed &&
        expression.callee.object.type === "Identifier" &&
        expression.callee.object.name === "JSON" &&
        expression.callee.property.name === "parse"
      )
    default:
      return false
  }
}

function enclosingFunctionName(node: ESTree.Node): string | null {
  let current: ESTree.Node = node
  while (current.parent !== null && current.parent.type !== "Program") {
    current = current.parent
    if (current.type === "FunctionDeclaration" && current.id !== null) {
      return current.id.name
    }
    if (
      (current.type === "ArrowFunctionExpression" ||
        current.type === "FunctionExpression") &&
      current.parent.type === "VariableDeclarator" &&
      current.parent.id.type === "Identifier"
    ) {
      return current.parent.id.name
    }
  }
  return null
}

function isAllowedFunction(
  filename: string,
  node: ESTree.Node,
  owners: ReadonlyArray<AllowedFunctionOwner> | undefined,
): boolean {
  const name = enclosingFunctionName(node)
  return (
    name !== null &&
    owners?.some(
      (owner) =>
        owner.names.includes(name) && isExactOwnerFile(filename, [owner.file]),
    ) === true
  )
}

/**
 * Runtime primitive checks do not establish an Outer boundary contract. TypeScript
 * `typeof` type queries have a different AST node and are intentionally unaffected.
 */
export const noRuntimeTypeofRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require Effect Schema at external boundaries and Effect predicates or discriminants for internal refinement.",
    },
    messages: {
      runtimeTypeof:
        "A runtime `typeof` check narrows a representation without establishing its contract. Decode boundary input with Schema; use an Effect predicate or domain discriminant internally.",
    },
    schema: [
      {
        type: "object",
        properties: {
          allowedFiles: { type: "array", items: { type: "string" } },
          allowedFunctions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                file: { type: "string" },
                names: { type: "array", items: { type: "string" } },
              },
              required: ["file", "names"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const options = configuredOptions(context.options)
    const allowedFiles = exactOwnerFiles(context.options)
    if (isExactOwnerFile(context.filename, allowedFiles)) return {}

    return {
      UnaryExpression(node) {
        if (
          node.operator === "typeof" &&
          !isAllowedFunction(
            context.filename,
            node,
            options.allowedFunctions,
          ) &&
          expressionHasOpenProvenance(context.sourceCode, node.argument)
        ) {
          context.report({ node, messageId: "runtimeTypeof" })
        }
      },
    }
  },
})
