import type { HeldPath } from "#outer/folders/copy-on-edit/held-paths"
import type { HeldBranch } from "#outer/folders/service/held"

export type HeldLayer = {
  readonly folderId: string
  readonly files: string
  readonly real: string
  readonly changed: ReadonlyMap<string, HeldPath>
}

type HeldState =
  | { readonly kind: "file"; readonly held: HeldPath }
  | { readonly kind: "folder" | "gone" | "beneath" }

export function heldLayerOf(branch: HeldBranch): HeldLayer {
  return {
    folderId: branch.folderId,
    files: branch.files,
    real: branch.files,
    changed: new Map(branch.paths.map((held) => [held.path, held])),
  }
}

function aboveOf(path: string) {
  const parts = path.split("/")
  return parts.slice(0, -1).map((_, at) => parts.slice(0, at + 1).join("/"))
}

export function heldInside(layer: HeldLayer, folderPath: string) {
  return [...layer.changed.values()].filter(
    (held) =>
      held.kind === "file" &&
      (folderPath === "" || held.path.startsWith(`${folderPath}/`)),
  )
}

export function heldState(layer: HeldLayer | null, path: string): HeldState {
  if (layer === null || layer.changed.size === 0 || path === "")
    return { kind: "beneath" }
  const own = layer.changed.get(path)
  if (own?.kind === "file") return { kind: "file", held: own }
  if (heldInside(layer, path).length > 0) return { kind: "folder" }
  const above = aboveOf(path).flatMap((ancestor) => {
    const held = layer.changed.get(ancestor)
    return held === undefined ? [] : [held]
  })
  return own !== undefined || above.length > 0
    ? { kind: "gone" }
    : { kind: "beneath" }
}

export function heldNamesIn(layer: HeldLayer | null, folderPath: string) {
  if (layer === null) return []
  const prefix = folderPath === "" ? "" : `${folderPath}/`
  return [
    ...new Set(
      heldInside(layer, folderPath).map(
        (held) => held.path.slice(prefix.length).split("/")[0] ?? "",
      ),
    ),
  ]
}
