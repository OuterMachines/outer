import type { ESTree } from "@oxlint/plugins"

type RuntimeFunction = ESTree.ArrowFunctionExpression | ESTree.Function

function staticName(
  node: ESTree.Expression | ESTree.PrivateIdentifier,
): string | null {
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") {
    return node.name
  }
  if (node.type === "Literal" && typeof node.value === "string") {
    return node.value
  }
  return null
}

function containingFunction(node: ESTree.Node): RuntimeFunction | null {
  let current: ESTree.Node | null = node.parent
  while (current !== null && current.type !== "Program") {
    if (
      current.type === "ArrowFunctionExpression" ||
      current.type === "FunctionDeclaration" ||
      current.type === "FunctionExpression"
    ) {
      return current
    }
    current = current.parent
  }
  return null
}

function identifierName(node: ESTree.Node | null | undefined): string | null {
  return node?.type === "Identifier" ? node.name : null
}

/** Permit only the canonical three-argument forwarding form of Proxy get/apply traps. */
export function isCanonicalProxyForwarding(
  node: ESTree.CallExpression,
  method: "apply" | "get",
): boolean {
  const owner = containingFunction(node)
  if (owner === null || owner.parent.type !== "Property") return false
  if (staticName(owner.parent.key) !== method) return false
  if (owner.params.length !== 3 || node.arguments.length !== 3) return false

  return owner.params.every((parameter, index) => {
    const argument = node.arguments[index]
    return (
      identifierName(parameter) !== null &&
      identifierName(parameter) === identifierName(argument)
    )
  })
}
