import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import { lexicalTypeParameterNames } from "../shared/lexical-type-parameters.ts"
import { tupleElementType } from "../shared/tuple-types.ts"

type FunctionWithReturnType =
  | ESTree.ArrowFunctionExpression
  | ESTree.Function
  | ESTree.TSCallSignatureDeclaration
  | ESTree.TSConstructSignatureDeclaration
  | ESTree.TSConstructorType
  | ESTree.TSFunctionType
  | ESTree.TSMethodSignature

function referencedAliasName(type: ESTree.TSType): string | null {
  if (type.type === "TSParenthesizedType") {
    return referencedAliasName(type.typeAnnotation)
  }
  if (type.type !== "TSTypeReference" || type.typeName.type !== "Identifier") {
    return null
  }
  return type.typeArguments?.params.length ? null : type.typeName.name
}

/** Ban unknown in an exposed result or Effect channel while allowing named contained fields. */
export const noUnknownReturnsRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow unknown return values and unknown Promise, collection, Effect, Stream, error, or requirement channels.",
    },
    messages: {
      unknownReturn:
        "This function exposes `unknown` to its caller. Decode at the owning boundary and return a named domain value with typed Effect channels.",
    },
  },
  createOnce(context) {
    const aliases = new Map<string, ESTree.TSTypeAliasDeclaration>()

    const exposesUnknown = (
      type: ESTree.TSType,
      shadowedAliases: ReadonlySet<string>,
      visited = new Set<string>(),
    ): boolean => {
      if (type.type === "TSUnknownKeyword") return true
      if (type.type === "TSParenthesizedType") {
        return exposesUnknown(type.typeAnnotation, shadowedAliases, visited)
      }
      if (type.type === "TSArrayType") {
        return exposesUnknown(type.elementType, shadowedAliases, visited)
      }
      if (type.type === "TSUnionType") {
        return type.types.some((member) =>
          exposesUnknown(member, shadowedAliases, visited),
        )
      }
      if (type.type === "TSIntersectionType") {
        return (
          type.types.length > 0 &&
          type.types.every((member) =>
            exposesUnknown(member, shadowedAliases, visited),
          )
        )
      }
      if (type.type === "TSTupleType") {
        return type.elementTypes.some((element) =>
          exposesUnknown(tupleElementType(element), shadowedAliases, visited),
        )
      }
      if (
        type.type === "TSTypeLiteral" ||
        type.type === "TSFunctionType" ||
        type.type === "TSConstructorType"
      ) {
        return false
      }
      if (type.type === "TSTypeReference") {
        if (
          type.typeArguments?.params.some((argument) =>
            exposesUnknown(argument, shadowedAliases, visited),
          ) === true
        ) {
          return true
        }
      }

      const name = referencedAliasName(type)
      if (name === null || visited.has(name) || shadowedAliases.has(name)) {
        return false
      }
      const alias = aliases.get(name)
      if (
        alias === undefined ||
        (alias.typeParameters !== null && alias.typeParameters !== undefined)
      ) {
        return false
      }
      const nextVisited = new Set(visited)
      nextVisited.add(name)
      return exposesUnknown(alias.typeAnnotation, shadowedAliases, nextVisited)
    }

    const checkReturnType = (node: FunctionWithReturnType) => {
      const annotation = node.returnType
      if (
        annotation === null ||
        annotation === undefined ||
        !exposesUnknown(
          annotation.typeAnnotation,
          lexicalTypeParameterNames(node, context.sourceCode.visitorKeys),
        )
      ) {
        return
      }
      context.report({
        node: annotation.typeAnnotation,
        messageId: "unknownReturn",
      })
    }

    return {
      Program(node) {
        aliases.clear()
        for (const statement of node.body) {
          const declaration =
            statement.type === "ExportNamedDeclaration"
              ? statement.declaration
              : statement
          if (declaration?.type === "TSTypeAliasDeclaration") {
            aliases.set(declaration.id.name, declaration)
          }
        }
      },
      ArrowFunctionExpression: checkReturnType,
      FunctionDeclaration: checkReturnType,
      FunctionExpression: checkReturnType,
      TSCallSignatureDeclaration: checkReturnType,
      TSConstructSignatureDeclaration: checkReturnType,
      TSConstructorType: checkReturnType,
      TSDeclareFunction: checkReturnType,
      TSEmptyBodyFunctionExpression: checkReturnType,
      TSFunctionType: checkReturnType,
      TSMethodSignature: checkReturnType,
    }
  },
})
