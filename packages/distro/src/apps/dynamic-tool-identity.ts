import type { SpaceCallableAdmissionEntry } from "@outer/gate/contracts/callable-admission"

type Group = "mcp" | "app"

function legacySegment(value: string, fallback: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replaceAll(/[^a-z0-9._-]+/g, "-")
      .replaceAll(/-+/g, "-")
      .replaceAll(/^[^a-z0-9]+|[^a-z0-9]+$/g, "") || fallback
  )
}

function encoded(value: string) {
  return Buffer.from(JSON.stringify(value)).toString("hex")
}

function plainSource(sourceId: string) {
  return (
    !sourceId.includes(".") && legacySegment(sourceId, "source") === sourceId
  )
}

export function dynamicSourceSegments(group: Group, sourceId: string) {
  const kind = group === "app" ? "app-socket-provider" : "mcp-server"
  return plainSource(sourceId)
    ? [kind, sourceId]
    : [kind + "-x", encoded(sourceId)]
}

export function dynamicCallableName(
  group: Group,
  sourceId: string,
  toolName: string,
) {
  const prefix = group === "app" ? "app-tool" : "mcp"
  if (plainSource(sourceId) && legacySegment(toolName, "tool") === toolName) {
    return [prefix, sourceId, toolName].join(".")
  }
  return [prefix + "-x", encoded(sourceId), encoded(toolName)].join(".")
}

export function renamedDynamicAddress(entry: SpaceCallableAdmissionEntry) {
  const { group, sourceId } = entry.source
  if (group !== "app" && group !== "mcp") return undefined
  const prefix = group === "app" ? "app-tool" : "mcp"
  const prior = [
    prefix,
    legacySegment(sourceId, "source"),
    legacySegment(entry.displayName, "tool"),
  ].join(".")
  if (!entry.address.endsWith("/callables/" + prior)) return undefined
  const current = dynamicCallableName(group, sourceId, entry.displayName)
  return current === prior
    ? undefined
    : entry.address.slice(0, -prior.length) + current
}

export function currentDynamicEntries(
  entries: readonly SpaceCallableAdmissionEntry[],
) {
  const indexed = new Map(entries.map((entry) => [entry.address, entry]))
  for (const entry of entries) {
    const address = renamedDynamicAddress(entry)
    if (!address) continue
    if (!indexed.has(address)) indexed.set(address, { ...entry, address })
    indexed.set(entry.address, { ...entry, exposure: "off", stale: true })
  }
  return [...indexed.values()]
}
