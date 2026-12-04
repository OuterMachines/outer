import type { ESTree } from "@oxlint/plugins"

/** Resolve tuple-only optional/rest wrappers to the TSType they expose. */
export function tupleElementType(
  element: ESTree.TSTupleElement,
): ESTree.TSType {
  if (element.type === "TSNamedTupleMember") {
    return tupleElementType(element.elementType)
  }
  if (element.type === "TSOptionalType" || element.type === "TSRestType") {
    return element.typeAnnotation
  }
  return element
}
