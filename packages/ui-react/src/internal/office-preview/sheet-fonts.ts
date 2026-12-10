// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type { DisplayList } from "@betteroffice/xlsx"
import { loadFace, sheetFace } from "#internal/office-preview/fonts"

export function sheetFonts() {
  const scope: typeof self & { readonly fonts?: FontFaceSet } = self
  const fonts = scope.fonts
  const loads = new Map<string, Promise<void>>()

  const load = (family: string, bold: boolean, italic: boolean) => {
    const key = `${family}\u0000${String(bold)}\u0000${String(italic)}`
    const existing = loads.get(key)
    if (existing) return existing

    const face = sheetFace(family, bold, italic)
    const loading =
      face && fonts
        ? loadFace(face)
            .then((bytes) =>
              new FontFace(family, bytes, {
                weight: face.weight === 700 ? "700" : "400",
                style: face.style === "italic" ? "italic" : "normal",
              }).load(),
            )
            .then((loaded) => void fonts.add(loaded))
            .catch(() => undefined)
        : Promise.resolve()

    loads.set(key, loading)
    return loading
  }

  return (lists: ReadonlyArray<DisplayList>) =>
    Promise.all(
      lists.flatMap((list) =>
        list.commands.flatMap((command) => {
          const family =
            command.op === "text"
              ? (/^"([^"]+)"/u.exec(command.fontFamily ?? "")?.[1] ??
                command.fontFamily)
              : undefined
          return command.op === "text" && family
            ? [load(family, Boolean(command.bold), Boolean(command.italic))]
            : []
        }),
      ),
    )
}
