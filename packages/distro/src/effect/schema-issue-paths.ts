import type { SchemaIssue } from "effect"

function issuePath(path: ReadonlyArray<PropertyKey>) {
  return (
    path
      .map((key) =>
        typeof key === "symbol" ? "[symbol]" : `[${JSON.stringify(key)}]`,
      )
      .join("") || "$"
  )
}

function issuePathsAt(
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<PropertyKey>,
  depth: number,
): ReadonlyArray<string> {
  if (depth >= 8) return [issuePath(path)]
  switch (issue._tag) {
    case "Pointer":
      return issuePathsAt(issue.issue, [...path, ...issue.path], depth + 1)
    case "Filter":
    case "Encoding":
      return issuePathsAt(issue.issue, path, depth + 1)
    case "Composite":
    case "AnyOf": {
      const paths = issue.issues
        .slice(0, 8)
        .flatMap((child) => issuePathsAt(child, path, depth + 1))
      return paths.length > 0 ? paths : [issuePath(path)]
    }
    default:
      return [issuePath(path)]
  }
}

export function schemaIssuePaths(
  issue: SchemaIssue.Issue,
): ReadonlyArray<string> {
  return [...new Set(issuePathsAt(issue, [], 0))].slice(0, 8)
}
