import {
  type GatewayJsonValue,
  GatewayJsonValueSchema,
} from "@outer/gate/contracts/common"
import {
  KeybindingCommandSchema,
  KeybindingDeleteInputSchema,
  KeybindingIssueSchema,
  KeybindingKeySchema,
  KeybindingRuleSchema,
  KeybindingsStateSchema,
  KeybindingWhenSchema,
} from "@outer/gate/contracts/gateway-api-workspace-schemas"
import { Effect, Option, Schema } from "effect"
import { FileSystem } from "effect/FileSystem"
import { type Path as EffectPath, Path } from "effect/Path"
import {
  outerRuntimeRoots,
  durableRuntimePathSegment,
} from "#outer/runtime/services/plugin-runtime/runtime-paths"

const KEYBINDINGS_CONFIG_FILENAME = "keybind.json"
const MAX_KEYBINDINGS_COUNT = 256
const KeybindingKey = KeybindingKeySchema
type KeybindingKey = Schema.Schema.Type<typeof KeybindingKey>

const KeybindingCommand = KeybindingCommandSchema
type KeybindingCommand = Schema.Schema.Type<typeof KeybindingCommand>

const KeybindingWhen = KeybindingWhenSchema
type KeybindingWhen = Schema.Schema.Type<typeof KeybindingWhen>

export const KeybindingRule = KeybindingRuleSchema
export type KeybindingRule = Schema.Schema.Type<typeof KeybindingRule>

export const KeybindingDeleteInput = KeybindingDeleteInputSchema
export type KeybindingDeleteInput = Schema.Schema.Type<
  typeof KeybindingDeleteInput
>

const KeybindingIssue = KeybindingIssueSchema
type KeybindingIssue = Schema.Schema.Type<typeof KeybindingIssue>

const KeybindingsState = KeybindingsStateSchema
type KeybindingsState = Schema.Schema.Type<typeof KeybindingsState>

export class KeybindingsConfigError extends Schema.TaggedError<KeybindingsConfigError>()(
  "KeybindingsConfigError",
  {
    message: Schema.String,
    details: Schema.optional(Schema.Unknown),
  },
) {}

const decodeKeybindingRuleOption = Schema.decodeUnknownOption(KeybindingRule)
const decodeKeybindingsJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(GatewayJsonValueSchema),
)
const decodeKeybindingRuleInputs = Schema.decodeUnknownOption(
  Schema.Array(GatewayJsonValueSchema),
)

const SPACE_FOCUS_NEXT_COMMAND = "space.focus.next"
const SPACE_FOCUS_PREVIOUS_COMMAND = "space.focus.previous"
const SPACE_FOCUS_INDEX_COMMAND_PREFIX = "space.focus.index."
const SPACE_FOCUS_MAX_INDEX = 9
const SPACE_FOCUS_AVAILABLE_CONTEXT_KEY = "spaceFocusAvailable"
const SPACE_FOCUS_MULTIPLE_CONTEXT_KEY = "spaceFocusMultiple"
const THREAD_CLOSE_COMMAND = "thread.close"
const LEGACY_SESSION_CLOSE_COMMAND = "session.close"
const TASK_STOP_COMMAND = "task.stop"
const REALTIME_TOGGLE_COMMAND = "realtime.toggle"
const SIDEBAR_TOGGLE_COMMAND = "sidebar.toggle"
const SIDEBAR_HIDE_TOGGLE_COMMAND = "sidebar.hide.toggle"
const SPACE_COMMANDS_OPEN_COMMAND = "space.commands.open"
const PALETTE_OPEN_COMMAND = "palette.open"
const FIND_OPEN_COMMAND = "find.open"
const PALETTE_PICKERS_OPEN_COMMAND = "palette.pickers.open"
const PALETTE_NAVIGATE_BACK_COMMAND = "palette.navigate.back"
const PALETTE_MOVE_UP_COMMAND = "palette.move.up"
const PALETTE_MOVE_DOWN_COMMAND = "palette.move.down"
const PALETTE_DEFAULT_INVOKE_COMMAND = "palette.default.invoke"
const PALETTE_ACTIONS_OPEN_COMMAND = "palette.actions.open"
const PALETTE_MARK_TOGGLE_COMMAND = "palette.mark.toggle"
const PALETTE_CLOSE_COMMAND = "palette.close"
const PALETTE_ACTION_OPEN_BESIDE_COMMAND = "palette.action.open-beside"
const PALETTE_ACTION_OPEN_TAB_COMMAND = "palette.action.open-tab"
const PALETTE_ACTION_CITE_COMMAND = "palette.action.cite"
const PALETTE_ACTION_SETTLE_COMMAND = "palette.action.settle"
const PALETTE_ACTION_SNOOZE_COMMAND = "palette.action.snooze"
const PALETTE_ACTION_CANCEL_COMMAND = "palette.action.cancel"
const PALETTE_OPEN_CONTEXT_KEY = "paletteOpen"
const PALETTE_RESULTS_CONTEXT_KEY = "paletteResults"
const PALETTE_PICKERS_CONTEXT_KEY = "palettePickers"
const PALETTE_ACTIONS_CONTEXT_KEY = "paletteActions"
const PALETTE_QUERY_EMPTY_CONTEXT_KEY = "paletteQueryEmpty"
const PALETTE_TASKS_CONTEXT_KEY = "paletteRoots"
const PALETTE_CAN_MARK_CONTEXT_KEY = "paletteCanMark"
const PALETTE_CAN_CITE_CONTEXT_KEY = "paletteCanCite"
const PALETTE_CAN_SETTLE_CONTEXT_KEY = "paletteCanSettle"
const PALETTE_CAN_SNOOZE_CONTEXT_KEY = "paletteCanSnooze"
const PALETTE_CAN_CANCEL_CONTEXT_KEY = "paletteCanCancel"
const SPACE_SIDE_PANEL_TOGGLE_COMMAND = "space.sidePanel.toggle"
const SPACE_DOCUMENT_TOGGLE_COMMAND = "space.document.toggle"
const TASK_DOCK_TOGGLE_COMMAND = "task.dock.toggle"
const SPACE_CREATE_COMMAND = "space.create"
const SPACE_TASK_CREATE_COMMAND = "space.task.create"
const SPACE_TASK_PIN_COMMAND = "space.task.pin"
const TASK_INBOX_MOVE_UP_COMMAND = "task-inbox.move.up"
const TASK_INBOX_MOVE_DOWN_COMMAND = "task-inbox.move.down"
const TASK_INBOX_OPEN_COMMAND = "task-inbox.open"
const TASK_INBOX_SETTLE_COMMAND = "task-inbox.settle"
const TASK_INBOX_SNOOZE_COMMAND = "task-inbox.snooze"
const TASK_INBOX_REPLY_COMMAND = "task-inbox.reply"
const TASK_INBOX_CONTEXT_KEY = "taskInbox"
const SPACE_SETTINGS_OPEN_COMMAND = "space.settings.open"
const APP_SHELL_SETTINGS_OPEN_COMMAND = "app-shell.settings.open"
const APP_SHELL_INBOX_OPEN_COMMAND = "app-shell.inbox.open"
const APP_SHELL_SPACES_OPEN_COMMAND = "app-shell.spaces.open"
const APP_SHELL_WORKFLOWS_OPEN_COMMAND = "app-shell.workflows.open"
const APP_SHELL_PLUGINS_OPEN_COMMAND = "app-shell.plugins.open"
const APP_SHELL_USAGE_OPEN_COMMAND = "app-shell.usage.open"
const APP_SHELL_PAGE_SEARCH_FOCUS_COMMAND = "app-shell.page-search.focus"
const APP_SHELL_PAGE_SEARCH_AVAILABLE_CONTEXT_KEY =
  "appShellPageSearchAvailable"
const APP_SHELL_SESSIONS_OPEN_COMMAND = "app-shell.sessions.open"
const APP_SHELL_NAVIGATION_BACK_COMMAND = "app-shell.navigation.back"
const APP_SHELL_NAVIGATION_FORWARD_COMMAND = "app-shell.navigation.forward"
const SPACE_SESSION_NEW_COMMAND = "space.session.new"
const APP_SHELL_CONTEXT_KEY = "appShell"
const SPACE_ROOT_VISIBLE_CONTEXT_KEY = "rootVisible"
const TEXT_INPUT_FOCUSED_CONTEXT_KEY = "textInputFocused"
const LAUNCHER_COMPANION_BACK_COMMAND = "launcher.companion.back"
const LAUNCHER_COMPANION_VIEW_CONTEXT_KEY = "launcherCompanionView"
const LAUNCHER_SESSION_NEW_COMMAND = "launcher.session.new"
const LAUNCHER_SESSION_OPEN_COMMAND = "launcher.session.open"
const LAUNCHER_SESSION_AVAILABLE_CONTEXT_KEY = "launcherSessionAvailable"
const LAUNCHER_WINDOW_CONTEXT_KEY = "launcherWindow"
const RETIRED_KEYBINDING_COMMANDS = new Set([
  "app-shell.sites.open",
  "site-library.move.up",
  "site-library.move.down",
  "site-library.open",
  "app-shell.space.next",
  "app-shell.space.previous",
  "palette.back",
  "palette.mode.insert",
  "palette.mode.normal",
])
const RETIRED_PALETTE_NORMAL_CONTEXT_KEY = "paletteNormal"
const APP_SHELL_NON_TEXT_INPUT_CONTEXT = `${APP_SHELL_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`

function spaceFocusIndexCommand(index: number) {
  return `${SPACE_FOCUS_INDEX_COMMAND_PREFIX}${index}`
}

function spaceFocusIndexAvailableContextKey(index: number) {
  return `spaceFocusIndex${index}Available`
}

const DEFAULT_KEYBINDINGS = [
  {
    key: "mod+w",
    command: THREAD_CLOSE_COMMAND,
  },
  {
    key: "esc",
    command: TASK_STOP_COMMAND,
    when: `!${PALETTE_OPEN_CONTEXT_KEY}`,
  },
  {
    key: "mod+k",
    command: PALETTE_OPEN_COMMAND,
  },
  {
    key: "mod+f",
    command: FIND_OPEN_COMMAND,
    when: APP_SHELL_CONTEXT_KEY,
  },
  {
    key: "mod+p",
    command: PALETTE_PICKERS_OPEN_COMMAND,
    when: PALETTE_OPEN_CONTEXT_KEY,
  },
  {
    key: "backspace",
    command: PALETTE_NAVIGATE_BACK_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && (${PALETTE_ACTIONS_CONTEXT_KEY} || (${PALETTE_RESULTS_CONTEXT_KEY} && ${PALETTE_QUERY_EMPTY_CONTEXT_KEY}))`,
  },
  {
    key: "arrowup",
    command: PALETTE_MOVE_UP_COMMAND,
    when: PALETTE_OPEN_CONTEXT_KEY,
  },
  {
    key: "ctrl+p",
    command: PALETTE_MOVE_UP_COMMAND,
    when: PALETTE_OPEN_CONTEXT_KEY,
  },
  {
    key: "arrowdown",
    command: PALETTE_MOVE_DOWN_COMMAND,
    when: PALETTE_OPEN_CONTEXT_KEY,
  },
  {
    key: "ctrl+n",
    command: PALETTE_MOVE_DOWN_COMMAND,
    when: PALETTE_OPEN_CONTEXT_KEY,
  },
  {
    key: "enter",
    command: PALETTE_DEFAULT_INVOKE_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && (${PALETTE_RESULTS_CONTEXT_KEY} || ${PALETTE_PICKERS_CONTEXT_KEY} || ${PALETTE_ACTIONS_CONTEXT_KEY})`,
  },
  {
    key: "tab",
    command: PALETTE_ACTIONS_OPEN_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && ${PALETTE_RESULTS_CONTEXT_KEY}`,
  },
  {
    key: "ctrl+space",
    command: PALETTE_MARK_TOGGLE_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && ${PALETTE_RESULTS_CONTEXT_KEY} && ${PALETTE_CAN_MARK_CONTEXT_KEY}`,
  },
  {
    key: "esc",
    command: PALETTE_CLOSE_COMMAND,
    when: PALETTE_OPEN_CONTEXT_KEY,
  },
  {
    key: "mod+enter",
    command: PALETTE_ACTION_OPEN_BESIDE_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && ${PALETTE_RESULTS_CONTEXT_KEY}`,
  },
  {
    key: "alt+enter",
    command: PALETTE_ACTION_OPEN_TAB_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && ${PALETTE_RESULTS_CONTEXT_KEY}`,
  },
  {
    key: "mod+y",
    command: PALETTE_ACTION_CITE_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && ${PALETTE_RESULTS_CONTEXT_KEY} && ${PALETTE_CAN_CITE_CONTEXT_KEY}`,
  },
  {
    key: "e",
    command: PALETTE_ACTION_SETTLE_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && ${PALETTE_RESULTS_CONTEXT_KEY} && ${PALETTE_TASKS_CONTEXT_KEY} && ${PALETTE_CAN_SETTLE_CONTEXT_KEY}`,
  },
  {
    key: "h",
    command: PALETTE_ACTION_SNOOZE_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && ${PALETTE_RESULTS_CONTEXT_KEY} && ${PALETTE_TASKS_CONTEXT_KEY} && ${PALETTE_CAN_SNOOZE_CONTEXT_KEY}`,
  },
  {
    key: "ctrl+c",
    command: PALETTE_ACTION_CANCEL_COMMAND,
    when: `${PALETTE_OPEN_CONTEXT_KEY} && ${PALETTE_RESULTS_CONTEXT_KEY} && ${PALETTE_TASKS_CONTEXT_KEY} && ${PALETTE_CAN_CANCEL_CONTEXT_KEY}`,
  },
  {
    key: "mod+b",
    command: SIDEBAR_TOGGLE_COMMAND,
  },
  {
    key: "mod+d",
    command: SPACE_DOCUMENT_TOGGLE_COMMAND,
  },
  {
    key: "n,s",
    command: SPACE_CREATE_COMMAND,
    when: `!${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "c",
    command: SPACE_TASK_CREATE_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "p",
    command: SPACE_TASK_PIN_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} && ${SPACE_ROOT_VISIBLE_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "arrowup",
    command: TASK_INBOX_MOVE_UP_COMMAND,
    when: `${TASK_INBOX_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "arrowdown",
    command: TASK_INBOX_MOVE_DOWN_COMMAND,
    when: `${TASK_INBOX_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "j",
    command: TASK_INBOX_MOVE_DOWN_COMMAND,
    when: `${TASK_INBOX_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "k",
    command: TASK_INBOX_MOVE_UP_COMMAND,
    when: `${TASK_INBOX_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "enter",
    command: TASK_INBOX_OPEN_COMMAND,
    when: `${TASK_INBOX_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "e",
    command: TASK_INBOX_SETTLE_COMMAND,
    when: `${TASK_INBOX_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "h",
    command: TASK_INBOX_SNOOZE_COMMAND,
    when: `${TASK_INBOX_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "r",
    command: TASK_INBOX_REPLY_COMMAND,
    when: `${TASK_INBOX_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "g,i",
    command: APP_SHELL_INBOX_OPEN_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "g,s",
    command: APP_SHELL_SPACES_OPEN_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "g,w",
    command: APP_SHELL_WORKFLOWS_OPEN_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "g,p",
    command: APP_SHELL_PLUGINS_OPEN_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "g,u",
    command: APP_SHELL_USAGE_OPEN_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "/",
    command: APP_SHELL_PAGE_SEARCH_FOCUS_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} && ${APP_SHELL_PAGE_SEARCH_AVAILABLE_CONTEXT_KEY} && !${TEXT_INPUT_FOCUSED_CONTEXT_KEY}`,
  },
  {
    key: "shift+mod+b",
    command: SIDEBAR_HIDE_TOGGLE_COMMAND,
  },
  {
    key: "alt+d",
    command: TASK_DOCK_TOGGLE_COMMAND,
  },
  {
    key: "mod+comma",
    command: APP_SHELL_SETTINGS_OPEN_COMMAND,
    when: APP_SHELL_CONTEXT_KEY,
  },
  {
    key: "shift+mod+comma",
    command: SPACE_SETTINGS_OPEN_COMMAND,
    when: `${APP_SHELL_CONTEXT_KEY} || ${LAUNCHER_WINDOW_CONTEXT_KEY}`,
  },
  {
    key: "mod+t",
    command: SPACE_SESSION_NEW_COMMAND,
    when: APP_SHELL_CONTEXT_KEY,
  },
  {
    key: "shift+mod+v",
    command: REALTIME_TOGGLE_COMMAND,
    when: APP_SHELL_CONTEXT_KEY,
  },
  {
    key: "shift+mod+l",
    command: APP_SHELL_SESSIONS_OPEN_COMMAND,
    when: APP_SHELL_CONTEXT_KEY,
  },
  {
    key: "mod+[",
    command: APP_SHELL_NAVIGATION_BACK_COMMAND,
    when: APP_SHELL_CONTEXT_KEY,
  },
  {
    key: "mod+]",
    command: APP_SHELL_NAVIGATION_FORWARD_COMMAND,
    when: APP_SHELL_CONTEXT_KEY,
  },
  {
    key: "mod+n",
    command: LAUNCHER_SESSION_NEW_COMMAND,
    when: LAUNCHER_WINDOW_CONTEXT_KEY,
  },
  {
    key: "mod+[",
    command: LAUNCHER_COMPANION_BACK_COMMAND,
    when: LAUNCHER_COMPANION_VIEW_CONTEXT_KEY,
  },
  {
    key: "mod+o",
    command: LAUNCHER_SESSION_OPEN_COMMAND,
    when: LAUNCHER_SESSION_AVAILABLE_CONTEXT_KEY,
  },
  {
    key: "ctrl+tab",
    command: SPACE_FOCUS_NEXT_COMMAND,
    when: SPACE_FOCUS_AVAILABLE_CONTEXT_KEY,
  },
  {
    key: "ctrl+shift+tab",
    command: SPACE_FOCUS_PREVIOUS_COMMAND,
    when: SPACE_FOCUS_AVAILABLE_CONTEXT_KEY,
  },
  ...Array.from({ length: SPACE_FOCUS_MAX_INDEX }, (_, offset) => {
    const index = offset + 1
    return {
      key: `mod+${index}`,
      command: spaceFocusIndexCommand(index),
      when: spaceFocusIndexAvailableContextKey(index),
    } satisfies KeybindingRule
  }),
] satisfies ReadonlyArray<KeybindingRule>

function defaultKeybindings() {
  return DEFAULT_KEYBINDINGS.map((rule) => ({ ...rule }))
}

function keybindingsConfigPath(input: {
  readonly path: EffectPath
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const roots = outerRuntimeRoots(input.path)
    const userSegment = yield* durableRuntimePathSegment(input.personId, "user")
    return input.path.resolve(
      roots.dataRoot,
      "users",
      userSegment,
      KEYBINDINGS_CONFIG_FILENAME,
    )
  })
}

type KeybindingRuleNormalization = {
  readonly rules: KeybindingRule[]
  readonly issues: KeybindingIssue[]
}

function normalizeKeybindingRules(
  input: Option.Option<ReadonlyArray<GatewayJsonValue>>,
): KeybindingRuleNormalization {
  if (Option.isNone(input)) {
    return {
      rules: [],
      issues: [
        {
          kind: "keybindings.malformed-config",
          message: "Keybindings config must be a JSON array.",
        },
      ],
    } satisfies KeybindingRuleNormalization
  }

  const rules: KeybindingRule[] = []
  const issues: KeybindingIssue[] = []
  for (const [index, candidate] of input.value.entries()) {
    const decoded = decodeKeybindingRuleOption(candidate)
    if (Option.isSome(decoded)) {
      rules.push(decoded.value)
      continue
    }

    issues.push({
      kind: "keybindings.invalid-entry",
      index,
      message: "Keybinding entry must include key and command strings.",
    })
  }

  return {
    rules: rules.slice(0, MAX_KEYBINDINGS_COUNT),
    issues,
  } satisfies KeybindingRuleNormalization
}

function mergeDefaultKeybindings(rules: ReadonlyArray<KeybindingRule>) {
  const migratedRules = rules
    .filter((rule) => {
      if (RETIRED_KEYBINDING_COMMANDS.has(rule.command)) return false
      if (
        rule.when?.includes(RETIRED_PALETTE_NORMAL_CONTEXT_KEY) &&
        ((rule.key === "j" && rule.command === PALETTE_MOVE_DOWN_COMMAND) ||
          (rule.key === "k" && rule.command === PALETTE_MOVE_UP_COMMAND))
      ) {
        return false
      }
      return true
    })
    .map((rule) => {
      if (
        (rule.command === SPACE_FOCUS_NEXT_COMMAND ||
          rule.command === SPACE_FOCUS_PREVIOUS_COMMAND) &&
        rule.when === SPACE_FOCUS_MULTIPLE_CONTEXT_KEY
      ) {
        return {
          ...rule,
          when: SPACE_FOCUS_AVAILABLE_CONTEXT_KEY,
        } satisfies KeybindingRule
      }

      if (
        rule.key === "shift+mod+b" &&
        (rule.command === SPACE_SIDE_PANEL_TOGGLE_COMMAND ||
          rule.command === SIDEBAR_TOGGLE_COMMAND)
      ) {
        return {
          ...rule,
          command: SIDEBAR_HIDE_TOGGLE_COMMAND,
        } satisfies KeybindingRule
      }

      if (rule.command === LEGACY_SESSION_CLOSE_COMMAND) {
        return {
          ...rule,
          command: THREAD_CLOSE_COMMAND,
        } satisfies KeybindingRule
      }

      if (rule.command === TASK_STOP_COMMAND && rule.when === undefined) {
        return {
          ...rule,
          when: `!${PALETTE_OPEN_CONTEXT_KEY}`,
        } satisfies KeybindingRule
      }

      if (rule.command === SPACE_COMMANDS_OPEN_COMMAND) {
        return {
          ...rule,
          command: PALETTE_OPEN_COMMAND,
        } satisfies KeybindingRule
      }

      if (
        rule.key === "esc" &&
        rule.command === PALETTE_CLOSE_COMMAND &&
        rule.when?.includes(RETIRED_PALETTE_NORMAL_CONTEXT_KEY)
      ) {
        return {
          ...rule,
          when: PALETTE_OPEN_CONTEXT_KEY,
        } satisfies KeybindingRule
      }

      if (rule.when?.includes(RETIRED_PALETTE_NORMAL_CONTEXT_KEY)) {
        return {
          ...rule,
          when: rule.when
            .replaceAll(` && ${RETIRED_PALETTE_NORMAL_CONTEXT_KEY}`, "")
            .replaceAll(`${RETIRED_PALETTE_NORMAL_CONTEXT_KEY} && `, ""),
        } satisfies KeybindingRule
      }

      if (
        rule.key === "mod+t" &&
        rule.command === SPACE_SESSION_NEW_COMMAND &&
        rule.when === undefined
      ) {
        return {
          key: "mod+t",
          command: SPACE_SESSION_NEW_COMMAND,
          when: APP_SHELL_CONTEXT_KEY,
        } satisfies KeybindingRule
      }

      if (
        ["g,s", "mod+comma", "mod+,"].includes(rule.key) &&
        rule.command === APP_SHELL_SETTINGS_OPEN_COMMAND &&
        rule.when === APP_SHELL_NON_TEXT_INPUT_CONTEXT
      ) {
        return {
          key: "mod+comma",
          command: APP_SHELL_SETTINGS_OPEN_COMMAND,
          when: APP_SHELL_CONTEXT_KEY,
        } satisfies KeybindingRule
      }

      return rule
    })
  const customCommands = new Set(migratedRules.map((rule) => rule.command))
  return [
    ...defaultKeybindings().filter((rule) => !customCommands.has(rule.command)),
    ...migratedRules,
  ].slice(0, MAX_KEYBINDINGS_COUNT)
}

function equalKeybindingRules(
  left: ReadonlyArray<KeybindingRule>,
  right: ReadonlyArray<KeybindingRule>,
) {
  return JSON.stringify(left) === JSON.stringify(right)
}

function readJsonFile(filePath: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    if (!(yield* fileSystem.exists(filePath))) {
      return { exists: false as const }
    }

    const raw = yield* fileSystem.readFileString(filePath).pipe(
      Effect.mapError(
        (error) =>
          new KeybindingsConfigError({
            message: "Failed to read keybindings config.",
            details: error,
          }),
      ),
    )
    const value = yield* decodeKeybindingsJson(raw).pipe(
      Effect.mapError(
        (error) =>
          new KeybindingsConfigError({
            message: "Keybindings config contains invalid JSON.",
            details: error,
          }),
      ),
    )
    return { exists: true as const, value }
  })
}

function writeKeybindingRules(input: {
  readonly filePath: string
  readonly rules: ReadonlyArray<KeybindingRule>
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    yield* fileSystem.makeDirectory(path.dirname(input.filePath), {
      recursive: true,
    })
    const tempPath = `${input.filePath}.${process.pid}.${Date.now().toString(36)}.tmp`
    yield* fileSystem.writeFileString(
      tempPath,
      `${JSON.stringify(input.rules, null, 2)}\n`,
      { mode: 0o600 },
    )
    yield* fileSystem.rename(tempPath, input.filePath)
    yield* fileSystem
      .chmod(input.filePath, 0o600)
      .pipe(Effect.catch(() => Effect.void))
  }).pipe(
    Effect.mapError(
      (error) =>
        new KeybindingsConfigError({
          message: "Failed to write keybindings config.",
          details: error,
        }),
    ),
  )
}

export function loadKeybindingsState(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const path = yield* Path
    const configPath = yield* keybindingsConfigPath({
      path,
      personId: input.personId,
    })
    const loaded = yield* readJsonFile(configPath).pipe(
      Effect.catchTag("KeybindingsConfigError", (error) => {
        if (error.message !== "Keybindings config contains invalid JSON.") {
          return Effect.fail(error)
        }
        return Effect.succeed({
          _tag: "InvalidJson" as const,
        })
      }),
    )

    if ("_tag" in loaded) {
      return {
        configPath,
        rules: defaultKeybindings(),
        issues: [
          {
            kind: "keybindings.malformed-config",
            message: "Keybindings config contains invalid JSON.",
          },
        ],
      } satisfies KeybindingsState
    }

    if (!loaded.exists) {
      yield* writeKeybindingRules({
        filePath: configPath,
        rules: defaultKeybindings(),
      })
      return {
        configPath,
        rules: defaultKeybindings(),
        issues: [],
      } satisfies KeybindingsState
    }

    const normalized = normalizeKeybindingRules(
      decodeKeybindingRuleInputs(loaded.value),
    )
    const malformed = normalized.issues.some(
      (issue) => issue.kind === "keybindings.malformed-config",
    )
    const rules =
      malformed && normalized.rules.length === 0
        ? defaultKeybindings()
        : mergeDefaultKeybindings(normalized.rules)

    if (
      normalized.issues.length === 0 &&
      !equalKeybindingRules(normalized.rules, rules)
    ) {
      yield* writeKeybindingRules({ filePath: configPath, rules })
    }

    return {
      configPath,
      rules,
      issues: normalized.issues,
    } satisfies KeybindingsState
  })
}

function loadWritableKeybindingRules(input: { readonly personId: string }) {
  return Effect.gen(function* () {
    const path = yield* Path
    const configPath = yield* keybindingsConfigPath({
      path,
      personId: input.personId,
    })
    const loaded = yield* readJsonFile(configPath)
    if (!loaded.exists) {
      return { configPath, rules: defaultKeybindings() }
    }

    const normalized = normalizeKeybindingRules(
      decodeKeybindingRuleInputs(loaded.value),
    )
    if (normalized.issues.length > 0) {
      return yield* Effect.fail(
        new KeybindingsConfigError({
          message: "Cannot update keybindings while the config has errors.",
          details: normalized.issues,
        }),
      )
    }

    return {
      configPath,
      rules: mergeDefaultKeybindings(normalized.rules),
    }
  })
}

export function upsertKeybindingRule(input: {
  readonly personId: string
  readonly rule: KeybindingRule
}) {
  return Effect.gen(function* () {
    const state = yield* loadWritableKeybindingRules({
      personId: input.personId,
    })
    const rules = [
      ...state.rules.filter((rule) => rule.command !== input.rule.command),
      input.rule,
    ].slice(0, MAX_KEYBINDINGS_COUNT)
    yield* writeKeybindingRules({ filePath: state.configPath, rules })
    return yield* loadKeybindingsState({ personId: input.personId })
  })
}

export function deleteKeybindingRule(input: {
  readonly personId: string
  readonly command: string
  readonly key?: string
}) {
  return Effect.gen(function* () {
    const state = yield* loadWritableKeybindingRules({
      personId: input.personId,
    })
    const rules = state.rules.filter((rule) => {
      if (rule.command !== input.command) return true
      return input.key !== undefined && rule.key !== input.key
    })
    yield* writeKeybindingRules({ filePath: state.configPath, rules })
    return yield* loadKeybindingsState({ personId: input.personId })
  })
}
