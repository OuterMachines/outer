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

const MAX_ISSUE_PATHS = 8

function collectIssuePathsAt(
  issue: SchemaIssue.Issue,
  path: ReadonlyArray<PropertyKey>,
  depth: number,
  seen: Set<string>,
): void {
  if (seen.size >= MAX_ISSUE_PATHS) return
  if (depth >= 8) {
    seen.add(issuePath(path))
    return
  }
  switch (issue._tag) {
    case "Pointer":
      collectIssuePathsAt(
        issue.issue,
        [...path, ...issue.path],
        depth + 1,
        seen,
      )
      return
    case "Filter":
    case "Encoding":
      collectIssuePathsAt(issue.issue, path, depth + 1, seen)
      return
    case "Composite":
    case "AnyOf": {
      const before = seen.size
      const limit = Math.min(issue.issues.length, MAX_ISSUE_PATHS)
      for (let i = 0; i < limit && seen.size < MAX_ISSUE_PATHS; i += 1) {
        const child = issue.issues[i]
        if (child !== undefined)
          collectIssuePathsAt(child, path, depth + 1, seen)
      }
      if (seen.size === before && seen.size < MAX_ISSUE_PATHS) {
        seen.add(issuePath(path))
      }
      return
    }
    default:
      seen.add(issuePath(path))
  }
}

export function schemaIssuePaths(
  issue: SchemaIssue.Issue,
): ReadonlyArray<string> {
  const seen = new Set<string>()
  collectIssuePathsAt(issue, [], 0, seen)
  return [...seen]
}
