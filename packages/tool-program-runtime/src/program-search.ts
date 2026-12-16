import { createHash } from "node:crypto"
import { Schema } from "effect"
import { SpaceToolSearchInputSchema } from "@outer/gate/contracts/space-resources"
import {
  operationDescriptor,
  programNamespaces,
  programNamespace,
  programSignature,
  type ProgramOperation,
} from "@outer/services/execution-surface/program-catalog"
import {
  getExecutionSurfaceToolInputJsonSchema,
  getExecutionSurfaceToolOutputJsonSchema,
  programMatchScore,
} from "@outer/services/execution-surface/runtime"

const queryInput = Schema.decodeUnknownSync(SpaceToolSearchInputSchema, {
  onExcessProperty: "error",
})
const detailInput = Schema.decodeUnknownSync(
  Schema.Struct({
    path: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
  }),
  { onExcessProperty: "error" },
)
const invalidCursor =
  "tool_refused: This catalog page no longer applies. Search again without cursor."
const unavailable =
  "tool_refused: The requested operation is unavailable in this Task."
const tooLarge =
  "tool_refused: The result is too large. Request fewer signatures or a narrower query."
const full = (value: string) =>
  value.startsWith("tools.") ? value : "tools." + value
const text = (op: ProgramOperation) =>
  op.entry ? (op.entry.tool.description ?? "") : op.native.description
const summary = (op: ProgramOperation) =>
  text(op).split("\n", 1)[0]!.slice(0, 160)
const bytes = (value: string) => Buffer.byteLength(value, "utf8")

function signature(op: ProgramOperation) {
  return { path: op.path, signature: programSignature(operationDescriptor(op)) }
}

export function programDirectory(
  index: ReadonlyMap<string, ProgramOperation>,
  scope: string,
) {
  const ordered = [...index.keys()].sort()
  let digest: string | undefined
  function fingerprint() {
    if (digest) return digest
    const h = createHash("sha256").update(scope)
    for (const path of ordered) {
      const op = index.get(path)!
      const { entry, native } = op
      h.update(
        JSON.stringify([
          path,
          entry?.descriptor.callableAddress,
          entry?.path,
          ...(entry?.program?.returnsJob ? ["job"] : []),
          text(op),
          entry?.tool.effects ?? native?.effects,
          entry
            ? getExecutionSurfaceToolInputJsonSchema(entry.tool)
            : native.inputSchema,
          entry
            ? (entry.program?.result?.schema ??
              getExecutionSurfaceToolOutputJsonSchema(entry.tool))
            : native.outputSchema,
        ]),
      )
    }
    digest = h.digest("base64url")
    return digest
  }
  function requireItem(path: string) {
    const op = index.get(full(path))
    if (!op) throw new Error(unavailable)
    return op
  }
  return (name: "__outerSearchTools" | "__outerDescribeTool", args: string) => {
    if (bytes(args) > 65536) throw new Error(tooLarge)
    const raw: unknown = args.length ? JSON.parse(args) : {}
    if (name === "__outerDescribeTool") {
      const { path } = detailInput(raw)
      const op = requireItem(path)
      const descriptor = operationDescriptor(op)
      const returns = op.entry?.program?.returnsJob
        ? "The completed job receipt is in details.job. Any structured output is in details.structuredContent. Read files and text from content."
        : descriptor.source === "mcp"
          ? "Returns structured data directly when the reply has no files or media. Other replies use { content, details }."
          : undefined
      const response = JSON.stringify({
        path: op.path,
        signature: programSignature(descriptor),
        description: descriptor.description,
        effects: descriptor.effects,
        examples: descriptor.examples,
        returns,
      })
      if (bytes(response) > 60_000) throw new Error(tooLarge)
      return response
    }
    const { paths, namespace, query, cursor, limit } = queryInput(raw)
    if (paths) {
      const items = []
      let used = 0
      for (const path of paths) {
        const item = signature(requireItem(path))
        used += bytes(JSON.stringify(item)) + 1
        if (used > 59_960) throw new Error(tooLarge)
        items.push(item)
      }
      return JSON.stringify({ items })
    }

    const group = namespace?.replace(/^tools\./u, "")
    const token = (offset: number) =>
      String(offset) +
      "." +
      createHash("sha256")
        .update(JSON.stringify([fingerprint(), group, query, offset]))
        .digest("base64url")
    const start = cursor === undefined ? 0 : Number.parseInt(cursor, 10)
    if (
      cursor !== undefined &&
      (!Number.isSafeInteger(start) || start < 1 || cursor !== token(start))
    )
      throw new Error(invalidCursor)

    const defaultLimit = query ? 12 : 100
    function page<A>(values: readonly A[], project: (value: A) => object) {
      if (start > 0 && start >= values.length) throw new Error(invalidCursor)
      let used = 0
      const items = []
      const maxItems = limit ?? defaultLimit
      for (let i = start; i < values.length && items.length < maxItems; i++) {
        const item = project(values[i]!)
        const length = bytes(JSON.stringify(item)) + 1
        if (items.length && used + length > 23_800) break
        if (length > 59_800) throw new Error(tooLarge)
        used += length
        items.push(item)
      }
      const end = start + items.length
      return JSON.stringify({
        items,
        ...(end < values.length && { nextCursor: token(end) }),
      })
    }
    if (!group && !query)
      return page(programNamespaces(index), (value) => value)
    const matches: Array<{ op: ProgramOperation; score: number }> = []
    for (const path of ordered) {
      if (group !== undefined && programNamespace(path) !== group) continue
      const op = index.get(path)!
      const score = query ? programMatchScore(path, text(op), query) : 0
      if (score !== undefined) matches.push({ op, score })
    }
    if (query)
      matches.sort(
        (a, b) => b.score - a.score || a.op.path.localeCompare(b.op.path),
      )
    return page(matches, ({ op }) =>
      query
        ? { ...signature(op), description: summary(op) }
        : {
            name: op.path.slice(op.path.lastIndexOf(".") + 1),
            path: op.path,
            description: summary(op),
          },
    )
  }
}
