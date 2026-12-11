import {
  ReactDomCommandKeymapV1Schema,
  type ReactDomCommandKeymapV1,
} from "@outer/constellation/react-dom"
import { Option, Schema } from "effect"

export const GatewayClientKeybindingsSchema = Schema.Struct({
  rules: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      command: Schema.String,
      when: Schema.optional(Schema.String),
    }),
  ),
})

type Entry = ReactDomCommandKeymapV1["entries"][number]

const commands = new Map([
  ["palette.open", "palette.open"],
  ["sidebar.toggle", "sidebar.toggle"],
  ["sidebar.hide.toggle", "sidebar.hide.toggle"],
  ["space.document.toggle", "space.document.toggle"],
  ["realtime.toggle", "space-thread.call.toggle"],
  ["app-shell.settings.open", "settings.open"],
  ["settings.open", "settings.open"],
  ["find.open", "find.open"],
  ["space.focus.next", "space.switcher.next"],
  ["space.focus.previous", "space.switcher.previous"],
  ...Array.from({ length: 9 }, (_, index): [string, string] => [
    `space.focus.index.${index + 1}`,
    `space.switch.${index + 1}`,
  ]),
])

const namedKeys = new Map([
  ["comma", "Comma"],
  [",", "Comma"],
  ["period", "Period"],
  [".", "Period"],
  ["esc", "Escape"],
  ["escape", "Escape"],
  ["enter", "Enter"],
  ["space", "Space"],
  ["tab", "Tab"],
  ["backspace", "Backspace"],
  ["delete", "Delete"],
  ["insert", "Insert"],
  ["home", "Home"],
  ["end", "End"],
  ["pageup", "PageUp"],
  ["pagedown", "PageDown"],
  ["arrowup", "ArrowUp"],
  ["arrowdown", "ArrowDown"],
  ["arrowleft", "ArrowLeft"],
  ["arrowright", "ArrowRight"],
  ["-", "Minus"],
  ["=", "Equal"],
  ["[", "BracketLeft"],
  ["]", "BracketRight"],
  ["\\", "Backslash"],
  [";", "Semicolon"],
  ["'", "Quote"],
  ["`", "Backquote"],
  ["/", "Slash"],
])

const matchesContext = (
  expression: string | undefined,
  context: ReadonlyMap<string, boolean>,
): boolean | undefined => {
  if (expression === undefined) return true
  if (expression.length > 256) return undefined
  const tokens = expression.match(/&&|\|\||[!()]|[A-Za-z][A-Za-z0-9]*/g) ?? []
  if (tokens.join("") !== expression.replace(/\s/g, "")) return undefined
  let cursor = 0
  const primary = (): boolean | undefined => {
    const token = tokens[cursor++]
    if (token === "!") {
      const value = primary()
      return value === undefined ? undefined : !value
    }
    if (token === "(") {
      const value = disjunction()
      return tokens[cursor++] === ")" ? value : undefined
    }
    return token === undefined ? undefined : context.get(token)
  }
  const conjunction = (): boolean | undefined => {
    let value = primary()
    while (tokens[cursor] === "&&") {
      cursor++
      const next = primary()
      value =
        value === undefined || next === undefined ? undefined : value && next
    }
    return value
  }
  const disjunction = (): boolean | undefined => {
    let value = conjunction()
    while (tokens[cursor] === "||") {
      cursor++
      const next = conjunction()
      value =
        value === undefined || next === undefined ? undefined : value || next
    }
    return value
  }
  const value = disjunction()
  return cursor === tokens.length ? value : undefined
}

export type CommandChord = Entry["chord"]

export const UNASSIGNED_KEYBINDING = "none"

const modifierNames = new Set(["mod", "ctrl", "meta", "alt", "shift"])

const keyNames = new Map(
  [...namedKeys].flatMap(
    ([name, code]): Array<[string, string]> =>
      ["comma", "period", "esc"].includes(name) ||
      !["Comma", "Period", "Escape"].includes(code)
        ? [[code, name]]
        : [],
  ),
)

export const keybindingChords = (key: string): ReadonlyArray<string> =>
  key
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((binding) => binding !== "" && binding !== UNASSIGNED_KEYBINDING)

export const chordFromKeybinding = (
  binding: string,
  platform: string,
): CommandChord | undefined => {
  const parts = binding.trim().toLowerCase().split("+")
  const key = parts.pop() ?? ""
  if (parts.some((part) => !modifierNames.has(part))) return undefined
  const code =
    namedKeys.get(key) ??
    (/^[a-z]$/.test(key)
      ? `Key${key.toUpperCase()}`
      : /^\d$/.test(key)
        ? `Digit${key}`
        : /^f\d{1,2}$/.test(key)
          ? key.toUpperCase()
          : undefined)
  const decoded = Schema.decodeUnknownOption(ReactDomCommandKeymapV1Schema)({
    version: 1,
    entries: [
      {
        commandId: "keybinding.chord",
        chord: {
          code,
          alt: parts.includes("alt"),
          control:
            parts.includes("ctrl") ||
            (parts.includes("mod") && platform !== "darwin"),
          meta:
            parts.includes("meta") ||
            (parts.includes("mod") && platform === "darwin"),
          shift: parts.includes("shift"),
        },
      },
    ],
  })
  return Option.isSome(decoded) ? decoded.value.entries[0]?.chord : undefined
}

export const keybindingFromChord = (
  chord: Omit<CommandChord, "code"> & { readonly code: string },
  platform: string,
): string => {
  const letter = /^Key([A-Z])$/.exec(chord.code)?.[1]
  const digit = /^Digit(\d)$/.exec(chord.code)?.[1]
  const key =
    letter?.toLowerCase() ??
    digit ??
    keyNames.get(chord.code) ??
    chord.code.toLowerCase()
  const darwin = platform === "darwin"
  return [
    ...((darwin ? chord.control : chord.meta)
      ? [darwin ? "ctrl" : "meta"]
      : []),
    ...(chord.alt ? ["alt"] : []),
    ...(chord.shift ? ["shift"] : []),
    ...((darwin ? chord.meta : chord.control) ? ["mod"] : []),
    key,
  ].join("+")
}

/**
 * Safari keeps ⌘1–9 for itself, to show a tab or open a bookmarks bar item,
 * and never hands the digit's keydown to the page, so a ⌘-digit chord bound
 * there can never fire. Each one becomes the same chord with ⌃ in place of
 * ⌘, which Safari does deliver, unless the keymap already binds that chord;
 * labels are drawn from the keymap, so they show ⌃ too.
 */
export const commandKeymapForSafari = (
  keymap: ReactDomCommandKeymapV1,
): ReactDomCommandKeymapV1 => {
  const reserved = (chord: CommandChord) =>
    chord.meta &&
    !chord.control &&
    !chord.alt &&
    !chord.shift &&
    /^Digit[1-9]$/.test(chord.code)
  if (!keymap.entries.some((entry) => reserved(entry.chord))) return keymap
  const bound = new Set(
    keymap.entries.map(({ chord }) => JSON.stringify(chord)),
  )
  const entries: Array<Entry> = []
  for (const entry of keymap.entries) {
    if (!reserved(entry.chord)) {
      entries.push(entry)
      continue
    }
    const chord = { ...entry.chord, meta: false, control: true }
    const identity = JSON.stringify(chord)
    if (bound.has(identity)) continue
    bound.add(identity)
    entries.push({ ...entry, chord })
  }
  return Schema.decodeUnknownSync(ReactDomCommandKeymapV1Schema)({
    version: 1,
    entries,
  })
}

export const commandKeymapFromKeybindings = (input: {
  readonly rules: typeof GatewayClientKeybindingsSchema.Type.rules
  readonly platform: string
}): ReactDomCommandKeymapV1 => {
  const context = new Map([
    ["appShell", true],
    ["launcherWindow", false],
    ["spaceFocusAvailable", true],
    ["spaceFocusMultiple", true],
    ...Array.from({ length: 9 }, (_, index): [string, boolean] => [
      `spaceFocusIndex${index + 1}Available`,
      true,
    ]),
  ])
  const entries = new Map<string, Entry>()
  for (const rule of input.rules) {
    const commandId = commands.get(rule.command)
    context.set("textInputFocused", false)
    const outsideInput = matchesContext(rule.when, context)
    context.set("textInputFocused", true)
    const insideInput = matchesContext(rule.when, context)
    if (
      outsideInput === undefined ||
      insideInput === undefined ||
      (!outsideInput && !insideInput)
    )
      continue
    for (const binding of keybindingChords(rule.key)) {
      const chord = chordFromKeybinding(binding, input.platform)
      if (chord === undefined) continue
      const identity = JSON.stringify(chord)
      entries.delete(identity)
      if (commandId === undefined) continue
      const decoded = Schema.decodeUnknownOption(ReactDomCommandKeymapV1Schema)(
        {
          version: 1,
          entries: [
            {
              commandId,
              chord,
              ...(outsideInput !== insideInput
                ? { textInputFocused: insideInput }
                : {}),
            },
          ],
        },
      )
      const entry = Option.isSome(decoded)
        ? decoded.value.entries[0]
        : undefined
      if (entry !== undefined) entries.set(identity, entry)
    }
  }
  return Schema.decodeUnknownSync(ReactDomCommandKeymapV1Schema)({
    version: 1,
    entries: [...entries.values()],
  })
}
