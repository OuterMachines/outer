import {
  explainedToolRefusal,
  OuterTaskToolNames,
  type OuterTaskToolName,
} from "@outer/gate/contracts/task-tools"
import type { TaskPublishedToolInvocationInput } from "#outer/runtime/services/task-callable-invocation"
import { TaskVerbRejection } from "#outer/task/errors"
import { redactCredentialTextForModel } from "@outer/utils/credential-text"
import { Effect, Predicate, Schema, SchemaIssue, type SchemaAST } from "effect"

const MAX_FORMATTED_ISSUES = 6
const MAX_UNION_DESCRIPTIONS = 8
const MAX_EXPLANATION_CHARS = 760
const SAFE_PROPERTY_KEY = /^[a-zA-Z_][a-zA-Z_0-9-]{0,63}$/

export function strictDecode<
  S extends Schema.Top & { readonly DecodingServices: never },
>(schema: S) {
  return (input: unknown) =>
    Schema.decodeUnknownEffect(schema)(input, {
      onExcessProperty: "error",
      errors: "all",
    })
}

function safeSegment(part: PropertyKey): string {
  if (typeof part === "number" && Number.isSafeInteger(part) && part >= 0) {
    return String(part)
  }
  if (
    typeof part === "string" &&
    SAFE_PROPERTY_KEY.test(part) &&
    redactCredentialTextForModel(part) === part
  ) {
    return part
  }
  return "[redacted]"
}

function formatIssuePath(path: ReadonlyArray<PropertyKey>): string {
  return path.map(safeSegment).join(".")
}

function stringAnnotation(
  annotations: Schema.Annotations.Annotations | undefined,
  key: "expected" | "identifier" | "message",
): string | undefined {
  const value = annotations?.[key]
  return typeof value === "string" && value.trim().length > 0
    ? redactCredentialTextForModel(value.trim())
    : undefined
}

function describeExpectedAst(
  ast: SchemaAST.AST,
  depth = 0,
): string | undefined {
  if (depth > 3) return undefined
  const expected = stringAnnotation(ast.annotations, "expected")
  if (expected !== undefined) return expected

  switch (ast._tag) {
    case "String":
      return "string"
    case "Number":
      return "number"
    case "Boolean":
      return "boolean"
    case "Null":
      return "null"
    case "Undefined":
      return "undefined"
    case "ObjectKeyword":
    case "Objects":
      return "object"
    case "Arrays":
      return "array"
    case "Literal":
      return typeof ast.literal === "string" ||
        typeof ast.literal === "number" ||
        typeof ast.literal === "boolean"
        ? JSON.stringify(ast.literal)
        : undefined
    case "Union": {
      const nonUndefined = ast.types.filter(
        (member) => member._tag !== "Undefined",
      )
      const members = nonUndefined.length > 0 ? nonUndefined : ast.types
      const unique: Array<string> = []
      const seen = new Set<string>()
      for (const member of members) {
        const described = describeExpectedAst(member, depth + 1)
        if (described !== undefined && !seen.has(described)) {
          seen.add(described)
          unique.push(described)
        }
      }
      if (unique.length === 0) {
        return stringAnnotation(ast.annotations, "identifier")
      }
      if (unique.length <= MAX_UNION_DESCRIPTIONS) {
        return unique.join(" | ")
      }
      return `${unique.slice(0, MAX_UNION_DESCRIPTIONS).join(" | ")} | ... (${unique.length} options)`
    }
    default:
      return stringAnnotation(ast.annotations, "identifier")
  }
}

function annotatedIssueMessage(issue: SchemaIssue.Issue): string | undefined {
  if (!("annotations" in issue) || !Predicate.isObject(issue.annotations)) {
    return undefined
  }
  const message =
    "message" in issue.annotations ? issue.annotations.message : undefined
  return typeof message === "string" && message.trim().length > 0
    ? redactCredentialTextForModel(message.trim())
    : undefined
}

function collectFormattedIssues(
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<PropertyKey>,
  depth: number,
  out: Set<string>,
  filterHint?: string,
): void {
  if (out.size >= MAX_FORMATTED_ISSUES || depth > 10) return

  switch (issue._tag) {
    case "Pointer":
      collectFormattedIssues(
        issue.issue,
        [...path, ...issue.path],
        depth + 1,
        out,
        filterHint,
      )
      return
    case "Encoding":
      collectFormattedIssues(issue.issue, path, depth + 1, out, filterHint)
      return
    case "Filter": {
      const custom =
        annotatedIssueMessage(issue) ?? annotatedIssueMessage(issue.issue)
      const expected = stringAnnotation(issue.filter.annotations, "expected")
      const hint =
        custom ??
        (expected !== undefined ? `expected ${expected}` : undefined) ??
        filterHint
      if (issue.issue._tag === "InvalidValue" && hint !== undefined) {
        const at = formatIssuePath(path)
        out.add(at ? `${hint} at ${at}` : hint)
        return
      }
      collectFormattedIssues(issue.issue, path, depth + 1, out, hint)
      return
    }
    case "Composite":
      for (const child of issue.issues) {
        if (out.size >= MAX_FORMATTED_ISSUES) break
        collectFormattedIssues(child, path, depth + 1, out, filterHint)
      }
      return
    case "AnyOf":
      if (issue.issues.length > 0) {
        for (const child of issue.issues) {
          if (out.size >= MAX_FORMATTED_ISSUES) break
          collectFormattedIssues(child, path, depth + 1, out, filterHint)
        }
        return
      }
      {
        const at = formatIssuePath(path)
        const expected = filterHint ?? describeExpectedAst(issue.ast)
        out.add(
          expected !== undefined
            ? `Invalid value${at ? ` at ${at}` : ""} (expected ${expected})`
            : `Invalid argument${at ? ` at ${at}` : ""}`,
        )
        return
      }
    case "MissingKey": {
      const at = formatIssuePath(path)
      out.add(at ? `Missing key at ${at}` : "Missing key")
      return
    }
    case "UnexpectedKey": {
      const at = formatIssuePath(path)
      out.add(at ? `Unexpected key ${at}` : "Unexpected key")
      return
    }
    case "InvalidType": {
      const at = formatIssuePath(path)
      const expected = filterHint ?? describeExpectedAst(issue.ast)
      out.add(
        expected !== undefined
          ? `Invalid type${at ? ` at ${at}` : ""} (expected ${expected})`
          : `Invalid argument${at ? ` at ${at}` : ""}`,
      )
      return
    }
    case "InvalidValue": {
      const at = formatIssuePath(path)
      const expected = stringAnnotation(issue.annotations, "expected")
      const detail =
        annotatedIssueMessage(issue) ??
        (expected !== undefined ? `expected ${expected}` : undefined) ??
        filterHint
      out.add(
        detail !== undefined
          ? `${detail}${at ? ` at ${at}` : ""}`
          : `Invalid value${at ? ` at ${at}` : ""}`,
      )
      return
    }
    case "OneOf": {
      const at = formatIssuePath(path)
      out.add(at ? `Ambiguous value at ${at}` : "Ambiguous value")
      return
    }
    case "Forbidden": {
      const at = formatIssuePath(path)
      out.add(at ? `Forbidden value at ${at}` : "Forbidden value")
      return
    }
  }
}

export function formatSchemaIssues(
  issue: SchemaIssue.Issue,
  input?: {
    readonly tool?: string
    readonly rawInput?: TaskPublishedToolInvocationInput["arguments"]
  },
): string {
  const collected = new Set<string>()
  collectFormattedIssues(issue, [], 0, collected)
  const items = [...collected]
  if (
    input?.tool === OuterTaskToolNames.createTask &&
    Predicate.isObject(input.rawInput) &&
    !Array.isArray(input.rawInput) &&
    !Object.hasOwn(input.rawInput, "nodes") &&
    !Object.hasOwn(input.rawInput, "question") &&
    !items.some((entry) => /\b(nodes|question)\b/.test(entry))
  ) {
    items.unshift("Missing key at nodes (or question)")
  }
  const summary =
    items.length > 0
      ? items.slice(0, MAX_FORMATTED_ISSUES).join("; ")
      : "Invalid arguments. Check the tool signature and required fields."
  const withPlaceHint =
    input?.tool === OuterTaskToolNames.places &&
    !summary.includes("tools.places.list")
      ? `${summary}. List Places with tools.places.list({}). To run elsewhere use place(name).run(command).`
      : summary
  return redactCredentialTextForModel(withPlaceHint)
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_EXPLANATION_CHARS)
}

const KNOWN_OUTER_TASK_TOOLS = new Set<string>(
  Object.values(OuterTaskToolNames),
)

function isKnownOuterTaskToolName(tool: string): tool is OuterTaskToolName {
  return KNOWN_OUTER_TASK_TOOLS.has(tool)
}

export function explainedSchemaRefusal(
  tool: string,
  rawInput?: TaskPublishedToolInvocationInput["arguments"],
) {
  return (cause: Schema.SchemaError) => {
    const explanation = formatSchemaIssues(cause.issue, { tool, rawInput })
    return new TaskVerbRejection({
      reason: "invalid_arguments",
      message: isKnownOuterTaskToolName(tool)
        ? explainedToolRefusal(tool, explanation)
        : explanation,
      explanation,
    })
  }
}

export function taskVerbRefusal(
  message: string,
  reason:
    | "refused"
    | "invalid_arguments"
    | "processes_running"
    | "nothing_merged" = "refused",
) {
  return Effect.fail(
    new TaskVerbRejection({
      reason,
      message,
      explanation: message,
    }),
  )
}
