import { Option, Predicate, Schema } from "effect"
import {
  OUTER_TOOL_PACKAGE_DEFINITION_MARKER,
  OUTER_TOOL_PACKAGE_DEFINITION_VERSION,
  type OuterToolPackageDefinition,
  type ProcessorPlainValue,
  ProcessorUnknownRecordSchema,
} from "./types.js"

const decodeProcessorRecordOption = Schema.decodeUnknownOption(
  ProcessorUnknownRecordSchema,
)

export function isToolPackageDefinition(
  value: ProcessorPlainValue,
): value is OuterToolPackageDefinition {
  const decoded = decodeProcessorRecordOption(value)
  if (Option.isNone(decoded)) return false
  const candidate = decoded.value
  if (
    candidate[OUTER_TOOL_PACKAGE_DEFINITION_MARKER] !==
      OUTER_TOOL_PACKAGE_DEFINITION_VERSION ||
    !Predicate.isString(candidate.id) ||
    !Predicate.isString(candidate.displayName) ||
    !Predicate.isString(candidate.description) ||
    !Array.isArray(candidate.tools)
  ) {
    return false
  }

  const tools = candidate.tools
  const seen = new Set<string>()
  for (const tool of tools) {
    const decodedTool = decodeProcessorRecordOption(tool)
    if (Option.isNone(decodedTool)) return false
    const name = Predicate.isString(decodedTool.value.name)
      ? decodedTool.value.name.trim()
      : ""
    const description = Predicate.isString(decodedTool.value.description)
      ? decodedTool.value.description.trim()
      : ""
    const execute = decodedTool.value.execute
    if (
      !name ||
      !description ||
      !Predicate.isFunction(execute) ||
      seen.has(name)
    ) {
      return false
    }
    seen.add(name)
  }

  return true
}
