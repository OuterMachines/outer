import { defineRule } from "@oxlint/plugins"
import type { ESTree } from "@oxlint/plugins"

import {
  exactOwnerFiles,
  isExactOwnerFile,
} from "../shared/exact-owner-files.ts"
import { tupleElementType } from "../shared/tuple-types.ts"

type Parameter = ESTree.ParamPattern
type ParameterOwner =
  | ESTree.ArrowFunctionExpression
  | ESTree.Function
  | ESTree.TSCallSignatureDeclaration
  | ESTree.TSConstructSignatureDeclaration
  | ESTree.TSConstructorType
  | ESTree.TSFunctionType
  | ESTree.TSMethodSignature

const boundaryConsumer =
  /\b(?:Schema\.(?:decodeUnknown(?:Effect|Option|Result|Sync)?|is)|Predicate\.[A-Za-z_$][\w$]*)\b/u

function parameterAnnotation(
  parameter: Parameter,
): ESTree.TSTypeAnnotation | null | undefined {
  if (parameter.type === "TSParameterProperty") {
    return parameterAnnotation(parameter.parameter)
  }
  if (parameter.type === "RestElement") {
    return parameter.typeAnnotation ?? parameterAnnotation(parameter.argument)
  }
  if (parameter.type === "AssignmentPattern") {
    return parameter.typeAnnotation ?? parameter.left.typeAnnotation
  }
  return parameter.typeAnnotation
}

function parameterName(parameter: Parameter, sourceText: string): string {
  if (parameter.type === "TSParameterProperty") {
    return parameterName(parameter.parameter, sourceText)
  }
  if (parameter.type === "AssignmentPattern") {
    return parameterName(parameter.left, sourceText)
  }
  if (parameter.type === "RestElement") {
    return parameterName(parameter.argument, sourceText)
  }
  return parameter.type === "Identifier"
    ? parameter.name
    : sourceText.replace(/\s*:\s*unknown\s*$/u, "")
}

function exposesUnknown(type: ESTree.TSType): boolean {
  if (type.type === "TSUnknownKeyword") return true
  if (type.type === "TSParenthesizedType") {
    return exposesUnknown(type.typeAnnotation)
  }
  if (type.type === "TSArrayType") {
    return exposesUnknown(type.elementType)
  }
  if (type.type === "TSUnionType" || type.type === "TSIntersectionType") {
    return type.types.some(exposesUnknown)
  }
  if (type.type === "TSTupleType") {
    return type.elementTypes.some((element) =>
      exposesUnknown(tupleElementType(element)),
    )
  }
  if (type.type === "TSTypeReference") {
    return type.typeArguments?.params.some(exposesUnknown) === true
  }
  return false
}

function isTypePredicate(node: ParameterOwner): boolean {
  return node.returnType?.typeAnnotation.type === "TSTypePredicate"
}

function propertyName(node: ESTree.Node): string | null {
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") {
    return node.name
  }
  return "value" in node && typeof node.value === "string" ? node.value : null
}

function isDecoderContract(node: ParameterOwner): boolean {
  if (node.type !== "TSFunctionType") return false
  const annotation = node.parent
  if (annotation.type !== "TSTypeAnnotation") return false
  const owner = annotation.parent
  if (owner.type === "Identifier")
    return /^decode(?:r|[A-Z_].*)?$/u.test(owner.name)
  if (
    owner.type === "TSPropertySignature" ||
    owner.type === "TSMethodSignature"
  ) {
    return /^decode(?:r|[A-Z_].*)?$/u.test(propertyName(owner.key) ?? "")
  }
  return false
}

function firstExecutableText(
  node: ParameterOwner,
  getText: (node: ESTree.Node) => string,
): string | null {
  if (
    node.type !== "ArrowFunctionExpression" &&
    node.type !== "FunctionDeclaration" &&
    node.type !== "FunctionExpression"
  ) {
    return null
  }
  if (node.body === null) return null
  if (node.body.type !== "BlockStatement") return getText(node.body)
  const first = node.body.body.find(
    (statement) =>
      statement.type !== "ExpressionStatement" ||
      typeof statement.directive !== "string",
  )
  return first === undefined ? null : getText(first)
}

function immediatelyEstablishesBoundary(
  node: ParameterOwner,
  name: string,
  getText: (node: ESTree.Node) => string,
): boolean {
  const text = firstExecutableText(node, getText)
  if (text === null || !boundaryConsumer.test(text)) return false
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")
  return new RegExp(`\\b${escapedName}\\b`, "u").test(text)
}

/** Permit unknown only where an Effect boundary owner immediately establishes evidence. */
export const noUnknownParametersRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow unknown service/domain inputs while preserving explicit Schema, predicate, cause, and defect boundaries.",
    },
    messages: {
      unknownParameter:
        "Parameter `{{parameter}}` exposes unparsed input. Accept a named domain type, or consume it immediately through Effect Schema/Predicate in the boundary owner.",
    },
    schema: [
      {
        type: "object",
        properties: {
          allowedFiles: { type: "array", items: { type: "string" } },
        },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const allowedFiles = exactOwnerFiles(context.options)
    if (isExactOwnerFile(context.filename, allowedFiles)) return {}

    const checkParameters = (node: ParameterOwner) => {
      for (const parameter of node.params) {
        const annotation = parameterAnnotation(parameter)
        if (
          annotation === null ||
          annotation === undefined ||
          !exposesUnknown(annotation.typeAnnotation)
        ) {
          continue
        }
        const name = parameterName(
          parameter,
          context.sourceCode.getText(parameter),
        )
        if (
          name === "cause" ||
          name === "defect" ||
          isTypePredicate(node) ||
          isDecoderContract(node) ||
          immediatelyEstablishesBoundary(
            node,
            name,
            context.sourceCode.getText.bind(context.sourceCode),
          )
        ) {
          continue
        }
        context.report({
          node: annotation.typeAnnotation,
          messageId: "unknownParameter",
          data: { parameter: name },
        })
      }
    }

    return {
      ArrowFunctionExpression: checkParameters,
      FunctionDeclaration: checkParameters,
      FunctionExpression: checkParameters,
      TSCallSignatureDeclaration: checkParameters,
      TSConstructSignatureDeclaration: checkParameters,
      TSConstructorType: checkParameters,
      TSDeclareFunction: checkParameters,
      TSEmptyBodyFunctionExpression: checkParameters,
      TSFunctionType: checkParameters,
      TSMethodSignature: checkParameters,
    }
  },
})
