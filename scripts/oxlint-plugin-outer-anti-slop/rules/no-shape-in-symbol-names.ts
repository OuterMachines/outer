import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

const forbiddenTerm = "shape"

type ShapeNameOptions = {
  readonly allowedNames?: ReadonlyArray<string>
}

type NameNode = ESTree.Node

function staticName(node: NameNode): string | null {
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") {
    return node.name
  }
  return "value" in node && typeof node.value === "string" ? node.value : null
}

function containsForbiddenTerm(node: NameNode): boolean {
  return staticName(node)?.toLowerCase().includes(forbiddenTerm) === true
}

function isExactProtocolField(node: NameNode): boolean {
  return staticName(node)?.toLowerCase() === forbiddenTerm
}

/** Reject vague declaration names while preserving a real protocol field named `shape`. */
export const noForbiddenTermInSymbolNamesRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        'Disallow "shape" in declarations and local bindings while permitting literal protocol keys and the exact property "shape".',
    },
    messages: {
      forbiddenSymbolName:
        'Rename symbol "{{name}}" for its domain role; "shape" describes structure rather than ownership.',
    },
    schema: [
      {
        type: "object",
        properties: {
          allowedNames: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const option = context.options?.[0]
    const allowedNames =
      typeof option === "object" && option !== null && !Array.isArray(option)
        ? ((option as ShapeNameOptions).allowedNames ?? [])
        : []
    const reported = new WeakSet<ESTree.Node>()

    const report = (node: NameNode | null | undefined) => {
      if (
        node === null ||
        node === undefined ||
        reported.has(node) ||
        allowedNames.includes(staticName(node) ?? "") ||
        !containsForbiddenTerm(node)
      ) {
        return
      }
      reported.add(node)
      context.report({
        node,
        messageId: "forbiddenSymbolName",
        data: { name: staticName(node) ?? "" },
      })
    }

    const reportBinding = (pattern: ESTree.ParamPattern | null | undefined) => {
      if (pattern === null || pattern === undefined) return
      switch (pattern.type) {
        case "Identifier":
          report(pattern)
          return
        case "AssignmentPattern":
          reportBinding(pattern.left)
          return
        case "RestElement":
          reportBinding(pattern.argument)
          return
        case "ArrayPattern":
          for (const element of pattern.elements) reportBinding(element)
          return
        case "ObjectPattern":
          for (const property of pattern.properties) {
            if (property.type === "RestElement")
              reportBinding(property.argument)
            else reportBinding(property.value)
          }
          return
        case "TSParameterProperty":
          reportBinding(pattern.parameter)
          return
      }
    }

    const reportPropertyDeclaration = (node: NameNode | null | undefined) => {
      if (
        node === null ||
        node === undefined ||
        node.type === "Literal" ||
        isExactProtocolField(node)
      )
        return
      report(node)
    }

    return {
      ArrowFunctionExpression(node) {
        for (const parameter of node.params) reportBinding(parameter)
      },
      CatchClause(node) {
        reportBinding(node.param)
      },
      ClassDeclaration(node) {
        report(node.id)
      },
      ClassExpression(node) {
        report(node.id)
      },
      FunctionDeclaration(node) {
        report(node.id)
        for (const parameter of node.params) reportBinding(parameter)
      },
      FunctionExpression(node) {
        report(node.id)
        for (const parameter of node.params) reportBinding(parameter)
      },
      ImportDefaultSpecifier(node) {
        report(node.local)
      },
      ImportNamespaceSpecifier(node) {
        report(node.local)
      },
      ImportSpecifier(node) {
        report(node.local)
      },
      MethodDefinition(node) {
        if (!node.computed) reportPropertyDeclaration(node.key)
      },
      Property(node) {
        if (
          node.parent.type !== "ObjectPattern" &&
          !node.computed &&
          (node.key.type === "Identifier" || node.key.type === "Literal")
        ) {
          reportPropertyDeclaration(node.key)
        }
      },
      PropertyDefinition(node) {
        if (!node.computed) reportPropertyDeclaration(node.key)
      },
      TSEnumDeclaration(node) {
        report(node.id)
      },
      TSInterfaceDeclaration(node) {
        report(node.id)
      },
      TSMethodSignature(node) {
        if (!node.computed) reportPropertyDeclaration(node.key)
      },
      TSPropertySignature(node) {
        if (!node.computed) reportPropertyDeclaration(node.key)
      },
      TSTypeAliasDeclaration(node) {
        report(node.id)
      },
      VariableDeclarator(node) {
        reportBinding(node.id)
      },
    }
  },
})
