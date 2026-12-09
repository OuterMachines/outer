import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  Button,
  ChoiceInput,
  SearchField,
  SettingsGroup,
  SettingsGroupSkeleton,
  SettingsPage,
  SettingsRow,
  SettingsSearchSkeleton,
  SettingsSkeleton,
  ShortcutRecorder,
  type ShortcutRecorderChord,
} from "@outer/ui-react"
import { useState } from "react"

import {
  APP_SETTINGS_SECTION_COPY,
  KEYBOARD_SHORTCUT_COMMANDS,
  type KeyboardShortcutCommand,
  SPACE_NUMBER_SHORTCUT_COMMANDS,
} from "#internal/app-settings-contract"
import {
  chordFromKeybinding,
  type CommandChord,
  keybindingChords,
  keybindingFromChord,
  UNASSIGNED_KEYBINDING,
} from "#internal/command-keymap-rules"
import { presentCommandChord } from "#internal/command-shortcut-presentation"
import {
  type KeyboardShortcutRule,
  type KeyboardShortcuts,
  KeyboardShortcutsResetAction,
  KeyboardShortcutsSetAction,
  OuterKeyboardShortcutsResource,
} from "#keyboard-shortcuts-data"

const MAX_KEY_LENGTH = 64

const sameChord = (left: CommandChord, right: CommandChord) =>
  left.code === right.code &&
  left.alt === right.alt &&
  left.control === right.control &&
  left.meta === right.meta &&
  left.shift === right.shift

const chordsOf = (
  shortcuts: KeyboardShortcuts,
  command: string,
): ReadonlyArray<CommandChord> =>
  shortcuts.rules
    .filter((rule) => rule.command === command)
    .flatMap((rule) => keybindingChords(rule.key))
    .flatMap((binding) => {
      const chord = chordFromKeybinding(binding, shortcuts.platform)
      return chord === undefined ? [] : [chord]
    })

const ruleOf = (
  shortcuts: KeyboardShortcuts,
  command: string,
  fallbackWhen: string | undefined,
  key: string,
): KeyboardShortcutRule => {
  const when =
    shortcuts.rules.find((rule) => rule.command === command)?.when ??
    fallbackWhen
  return { key, command, ...(when === undefined ? {} : { when }) }
}

const keyOf = (
  shortcuts: KeyboardShortcuts,
  chords: ReadonlyArray<CommandChord>,
) =>
  chords.length === 0
    ? UNASSIGNED_KEYBINDING
    : chords
        .map((chord) => keybindingFromChord(chord, shortcuts.platform))
        .join(" ")

const allCommands: ReadonlyArray<{
  readonly command: string
  readonly when?: string
}> = [...KEYBOARD_SHORTCUT_COMMANDS, ...SPACE_NUMBER_SHORTCUT_COMMANDS]

const spaceModifiers = (platform: string) =>
  platform === "darwin"
    ? [
        { value: "mod", label: "⌘1–9" },
        { value: "ctrl", label: "⌃1–9" },
        { value: "alt", label: "⌥1–9" },
      ]
    : [
        { value: "mod", label: "⌃1–9" },
        { value: "alt", label: "⌥1–9" },
      ]

const spaceModifierOf = (shortcuts: KeyboardShortcuts) => {
  const keys = SPACE_NUMBER_SHORTCUT_COMMANDS.map(({ command, digit }) => {
    const chords = chordsOf(shortcuts, command)
    const [chord] = chords
    if (chord === undefined) return "off"
    if (chords.length > 1) return "custom"
    const binding = keybindingFromChord(chord, shortcuts.platform)
    return binding.endsWith(`+${digit}`)
      ? binding.slice(0, -`+${digit}`.length)
      : "custom"
  })
  const [first] = keys
  return first !== undefined &&
    keys.every((key) => key === first) &&
    (first === "off" ||
      spaceModifiers(shortcuts.platform).some(
        (modifier) => modifier.value === first,
      ))
    ? first
    : "custom"
}

const matches = (query: string, ...texts: ReadonlyArray<string>) => {
  const needle = query.trim().toLowerCase()
  return (
    needle === "" || texts.some((text) => text.toLowerCase().includes(needle))
  )
}

function ShortcutsPage({
  shortcuts,
  field,
}: {
  readonly shortcuts: KeyboardShortcuts
  readonly field: string | undefined
}) {
  const set = useAction(KeyboardShortcutsSetAction)
  const reset = useAction(KeyboardShortcutsResetAction)
  const [query, setQuery] = useState("")
  const saving =
    set.state.active.length > 0 ||
    set.state.queued.length > 0 ||
    reset.state.active.length > 0 ||
    reset.state.queued.length > 0
  const failed =
    set.state.latest._tag === "expected-failure" ||
    reset.state.latest._tag === "expected-failure"

  const assign = (
    entry: KeyboardShortcutCommand,
    chords: ReadonlyArray<CommandChord>,
    taken: ReadonlyArray<CommandChord>,
  ) => {
    const own = ruleOf(
      shortcuts,
      entry.command,
      entry.when,
      keyOf(shortcuts, chords),
    )
    const released = allCommands.flatMap((other) => {
      if (other.command === entry.command) return []
      const before = chordsOf(shortcuts, other.command)
      const after = before.filter(
        (chord) => !taken.some((claimed) => sameChord(chord, claimed)),
      )
      return after.length === before.length
        ? []
        : [
            ruleOf(
              shortcuts,
              other.command,
              other.when,
              keyOf(shortcuts, after),
            ),
          ]
    })
    set.execute({ version: 1, rules: [...released, own] })
  }

  const record =
    (entry: KeyboardShortcutCommand) =>
    (
      slot: number | undefined,
      pressed: ShortcutRecorderChord,
    ): string | undefined => {
      if (saving) return "Saving, try again"
      const chord = chordFromKeybinding(
        keybindingFromChord(pressed, shortcuts.platform),
        shortcuts.platform,
      )
      if (chord === undefined) return "That key can't be used"
      if (
        !chord.alt &&
        !chord.control &&
        !chord.meta &&
        !/^F\d/.test(chord.code)
      )
        return shortcuts.platform === "darwin"
          ? "Add ⌘, ⌃ or ⌥"
          : "Add Ctrl or Alt"
      const current = chordsOf(shortcuts, entry.command)
      const chords = (
        slot === undefined
          ? [...current, chord]
          : current.map((existing, index) =>
              index === slot ? chord : existing,
            )
      ).filter(
        (candidate, index, all) =>
          all.findIndex((other) => sameChord(other, candidate)) === index,
      )
      if (keyOf(shortcuts, chords).length > MAX_KEY_LENGTH)
        return "Too many shortcuts"
      assign(entry, chords, [chord])
      return undefined
    }

  const remove = (entry: KeyboardShortcutCommand) => (slot: number) => {
    if (saving) return
    assign(
      entry,
      chordsOf(shortcuts, entry.command).filter((_, index) => index !== slot),
      [],
    )
  }

  const spaceModifier = spaceModifierOf(shortcuts)
  const spaceChoices = [
    ...spaceModifiers(shortcuts.platform),
    { value: "off", label: "Off" },
    ...(spaceModifier === "custom"
      ? [{ value: "custom", label: "Custom", disabled: true }]
      : []),
  ]
  const setSpaceModifier = (modifier: string) => {
    if (saving || modifier === spaceModifier || modifier === "custom") return
    set.execute({
      version: 1,
      rules: SPACE_NUMBER_SHORTCUT_COMMANDS.map(({ command, digit, when }) =>
        ruleOf(
          shortcuts,
          command,
          when,
          modifier === "off" ? UNASSIGNED_KEYBINDING : `${modifier}+${digit}`,
        ),
      ),
    })
  }

  const rows = KEYBOARD_SHORTCUT_COMMANDS.filter((entry) =>
    matches(query, entry.title, entry.description),
  )
  const spaceRowShown = matches(
    query,
    "Switch Spaces by number",
    "Jump to one of your first nine Spaces.",
  )
  const copy = APP_SETTINGS_SECTION_COPY.keyboard
  return (
    <SettingsPage
      title={copy.title}
      description={copy.description}
      action={
        <Button
          size="settings"
          disabled={saving}
          onPress={() =>
            reset.execute({
              version: 1,
              commands: allCommands.map(({ command }) => command),
            })
          }
        >
          Reset all to defaults
        </Button>
      }
    >
      <SearchField
        presentation="settings"
        label="Search shortcuts"
        value={query}
        onValueChange={setQuery}
      />
      {failed ? (
        <p role="alert">The shortcut could not be saved. Please try again.</p>
      ) : null}
      {spaceRowShown ? (
        <SettingsGroup label="Spaces" variant="page">
          <ChoiceInput
            presentation="settings-page"
            label="Switch Spaces by number"
            description="Jump to one of your first nine Spaces."
            highlighted={field === "space-number-shortcuts"}
            value={spaceModifier}
            choices={spaceChoices}
            disabled={saving}
            onValueChange={setSpaceModifier}
          />
        </SettingsGroup>
      ) : null}
      {rows.length > 0 ? (
        <SettingsGroup label="Commands" variant="page">
          {rows.map((entry) => (
            <SettingsRow
              key={entry.command}
              variant="page"
              highlighted={field === entry.field}
              title={entry.title}
              description={entry.description}
              control={{
                kind: "custom",
                node: (
                  <ShortcutRecorder
                    label={entry.title}
                    bindings={chordsOf(shortcuts, entry.command).map(
                      presentCommandChord,
                    )}
                    disabled={saving}
                    onRecord={record(entry)}
                    onRemove={remove(entry)}
                  />
                ),
              }}
            />
          ))}
        </SettingsGroup>
      ) : null}
      {rows.length === 0 && !spaceRowShown ? (
        <p>No shortcuts match “{query}”.</p>
      ) : null}
    </SettingsPage>
  )
}

export function KeyboardShortcutsSettingsPage({
  field,
}: {
  readonly field: string | undefined
}) {
  const resource = useResource(OuterKeyboardShortcutsResource, { version: 1 })
  if (resource.status === "ready" || resource.status === "refreshing")
    return <ShortcutsPage shortcuts={resource.value} field={field} />
  const copy = APP_SETTINGS_SECTION_COPY.keyboard
  const pending = resource.status === "pending"
  return (
    <SettingsPage
      title={copy.title}
      description={copy.description}
      action={
        pending ? (
          <Button size="settings" disabled>
            Reset all to defaults
          </Button>
        ) : undefined
      }
    >
      {pending ? (
        <SettingsSkeleton label="Loading keyboard shortcuts">
          <SettingsSearchSkeleton />
          <SettingsGroupSkeleton rows={[{ control: "select" }]} />
          <SettingsGroupSkeleton
            rows={KEYBOARD_SHORTCUT_COMMANDS.map(() => ({
              control: "shortcut" as const,
            }))}
          />
        </SettingsSkeleton>
      ) : (
        <p role="alert">
          Keyboard shortcuts are unavailable. Reopen this page to try again.
        </p>
      )}
    </SettingsPage>
  )
}
