import { Schema } from "effect"

import { CommandDefinitionIdSchema } from "#contracts/registration"

const ReactDomCommandCodeSchema = Schema.Literals([
  "KeyA",
  "KeyB",
  "KeyC",
  "KeyD",
  "KeyE",
  "KeyF",
  "KeyG",
  "KeyH",
  "KeyI",
  "KeyJ",
  "KeyK",
  "KeyL",
  "KeyM",
  "KeyN",
  "KeyO",
  "KeyP",
  "KeyQ",
  "KeyR",
  "KeyS",
  "KeyT",
  "KeyU",
  "KeyV",
  "KeyW",
  "KeyX",
  "KeyY",
  "KeyZ",
  "Digit0",
  "Digit1",
  "Digit2",
  "Digit3",
  "Digit4",
  "Digit5",
  "Digit6",
  "Digit7",
  "Digit8",
  "Digit9",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "Escape",
  "Enter",
  "Space",
  "Tab",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Minus",
  "Equal",
  "BracketLeft",
  "BracketRight",
  "Backslash",
  "Semicolon",
  "Quote",
  "Backquote",
  "Comma",
  "Period",
  "Slash",
])

const ReactDomCommandChordV1Schema = Schema.Struct({
  code: ReactDomCommandCodeSchema,
  alt: Schema.Boolean,
  control: Schema.Boolean,
  meta: Schema.Boolean,
  shift: Schema.Boolean,
})

const ReactDomCommandKeymapEntryV1Schema = Schema.Struct({
  commandId: CommandDefinitionIdSchema,
  chord: ReactDomCommandChordV1Schema,
  textInputFocused: Schema.optional(Schema.Boolean),
})

const chordIdentity = (
  chord: Schema.Schema.Type<typeof ReactDomCommandChordV1Schema>,
): string =>
  `${chord.code}:${Number(chord.alt)}:${Number(chord.control)}:${Number(chord.meta)}:${Number(chord.shift)}`

const ReactDomCommandKeymapEntriesV1Schema = Schema.Array(
  ReactDomCommandKeymapEntryV1Schema,
).check(
  Schema.isMaxLength(128),
  Schema.makeFilter((entries) => {
    const identities = entries.map(({ chord }) => chordIdentity(chord))
    return identities.some(
      (identity, index) => identities.indexOf(identity) !== index,
    )
      ? "Expected duplicate-free React DOM physical command chords"
      : undefined
  }),
)

export const ReactDomCommandKeymapV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  entries: ReactDomCommandKeymapEntriesV1Schema,
})

export type ReactDomCommandKeymapV1 = Schema.Schema.Type<
  typeof ReactDomCommandKeymapV1Schema
>
