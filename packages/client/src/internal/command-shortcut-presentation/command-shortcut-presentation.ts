import type { ReactDomCommandKeymapV1 } from "@outer/constellation/react-dom"
import { useProjection } from "@outer/constellation"
import { createContext, createElement, type ReactNode, useContext } from "react"

import type { OuterClientSpaceCatalog } from "#internal/client-root-contract"
import {
  makeOuterClientSessionCatalogStore,
  type OuterClientSessionCatalogStore,
} from "#internal/session-catalog"

/**
 * A keyboard chord as a person reads it (`⌘B`) and as assistive technology
 * expects it (`Meta+B`, the aria-keyshortcuts grammar).
 */
interface OuterClientCommandShortcut {
  readonly label: string
  readonly aria: string
}

type OuterClientCommandShortcuts = ReadonlyMap<
  string,
  OuterClientCommandShortcut
>

const keyLabels = new Map([
  ["Comma", ","],
  ["Period", "."],
  ["Minus", "-"],
  ["Equal", "="],
  ["BracketLeft", "["],
  ["BracketRight", "]"],
  ["Backslash", "\\"],
  ["Semicolon", ";"],
  ["Quote", "'"],
  ["Backquote", "`"],
  ["Slash", "/"],
  ["Escape", "Esc"],
  ["Enter", "↩"],
  ["Tab", "⇥"],
  ["Backspace", "⌫"],
  ["Delete", "⌦"],
  ["ArrowUp", "↑"],
  ["ArrowDown", "↓"],
  ["ArrowLeft", "←"],
  ["ArrowRight", "→"],
  ["PageUp", "PgUp"],
  ["PageDown", "PgDn"],
])

const keyLabel = (code: string): string => {
  const letter = /^Key([A-Z])$/.exec(code)
  if (letter?.[1] !== undefined) return letter[1]
  const digit = /^Digit(\d)$/.exec(code)
  if (digit?.[1] !== undefined) return digit[1]
  return keyLabels.get(code) ?? code
}

export const presentCommandChord = (
  chord: ReactDomCommandKeymapV1["entries"][number]["chord"],
): OuterClientCommandShortcut => {
  const key = keyLabel(chord.code)
  const { alt, control, meta, shift } = chord
  return {
    label: `${control ? "⌃" : ""}${alt ? "⌥" : ""}${shift ? "⇧" : ""}${meta ? "⌘" : ""}${key}`,
    aria: [
      ...(control ? ["Control"] : []),
      ...(alt ? ["Alt"] : []),
      ...(shift ? ["Shift"] : []),
      ...(meta ? ["Meta"] : []),
      /^(Arrow|Page)|^(Escape|Enter|Tab|Backspace|Delete)$/.test(chord.code)
        ? chord.code
        : key,
    ].join("+"),
  }
}

/**
 * Derives, per Command id, the chord a Surface may show beside that
 * Command's control. The first keymap entry for a Command wins.
 */
const presentCommandShortcuts = (
  keymap: ReactDomCommandKeymapV1,
): OuterClientCommandShortcuts => {
  const shortcuts = new Map<string, OuterClientCommandShortcut>()
  for (const entry of keymap.entries) {
    if (shortcuts.has(entry.commandId)) continue
    shortcuts.set(entry.commandId, presentCommandChord(entry.chord))
  }
  return shortcuts
}

const presentedShortcuts = new WeakMap<
  ReactDomCommandKeymapV1,
  OuterClientCommandShortcuts
>()

export const currentCommandShortcuts = (
  catalog: OuterClientSessionCatalogStore,
): OuterClientCommandShortcuts => {
  const keymap = catalog.get().commandKeymap
  const cached = presentedShortcuts.get(keymap)
  if (cached !== undefined) return cached
  const shortcuts = presentCommandShortcuts(keymap)
  presentedShortcuts.set(keymap, shortcuts)
  return shortcuts
}

const OuterClientSessionCatalogContext = createContext(
  makeOuterClientSessionCatalogStore(),
)

export function OuterClientCommandShortcutsProvider(props: {
  readonly catalog: OuterClientSessionCatalogStore
  readonly children: ReactNode
}) {
  return createElement(
    OuterClientSessionCatalogContext,
    { value: props.catalog },
    props.children,
  )
}

export function useOuterClientCommandShortcuts(): OuterClientCommandShortcuts {
  const catalog = useContext(OuterClientSessionCatalogContext)
  return useProjection(catalog, () => currentCommandShortcuts(catalog))
}

export function useOuterClientCommandShortcut(
  commandId: string,
): OuterClientCommandShortcut | undefined {
  return useOuterClientCommandShortcuts().get(commandId)
}

/** The first chord the keymap binds to a Command, as the label shows it. */
export function useOuterClientCommandChord(
  commandId: string,
): ReactDomCommandKeymapV1["entries"][number]["chord"] | undefined {
  return useProjection(
    useContext(OuterClientSessionCatalogContext),
    (snapshot) =>
      snapshot.value.commandKeymap.entries.find(
        (entry) => entry.commandId === commandId,
      )?.chord,
  )
}

export function useOuterClientCommandChords(
  commandId: string,
): ReadonlyArray<ReactDomCommandKeymapV1["entries"][number]["chord"]> {
  return useProjection(
    useContext(OuterClientSessionCatalogContext),
    (snapshot) =>
      snapshot.value.commandKeymap.entries.flatMap((entry) =>
        entry.commandId === commandId ? [entry.chord] : [],
      ),
  )
}

export function useOuterClientSessionSpaceCatalog(): OuterClientSpaceCatalog {
  return useProjection(
    useContext(OuterClientSessionCatalogContext),
    (snapshot) => snapshot.value.spaceCatalog,
  )
}
