export type LayerRow = {
  readonly path: string
  readonly kind: string
}

export type Layer<Row extends LayerRow> = ReadonlyMap<string, Row>

export type LayerState<Row extends LayerRow> =
  | { readonly kind: "file"; readonly held: Row }
  | { readonly kind: "folder" | "gone" | "beneath" }

export const layerOf = <Row extends LayerRow>(rows: ReadonlyArray<Row>) =>
  new Map(rows.map((row) => [row.path, row]))

const aboveOf = (path: string) => {
  const parts = path.split("/")
  return parts.slice(0, -1).map((_, at) => parts.slice(0, at + 1).join("/"))
}

export const heldInside = <Row extends LayerRow>(
  layer: Layer<Row>,
  folderPath: string,
) =>
  [...layer.values()].filter(
    (held) =>
      held.kind === "file" &&
      (folderPath === "" || held.path.startsWith(`${folderPath}/`)),
  )

export const layerStateAt = <Row extends LayerRow>(
  layer: Layer<Row> | null,
  path: string,
): LayerState<Row> => {
  if (layer === null || layer.size === 0 || path === "")
    return { kind: "beneath" }
  const own = layer.get(path)
  if (own?.kind === "file") return { kind: "file", held: own }
  if (heldInside(layer, path).length > 0) return { kind: "folder" }
  const above = aboveOf(path).some((ancestor) => layer.has(ancestor))
  return own !== undefined || above ? { kind: "gone" } : { kind: "beneath" }
}

export const heldNamesIn = <Row extends LayerRow>(
  layer: Layer<Row> | null,
  folderPath: string,
) => {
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
