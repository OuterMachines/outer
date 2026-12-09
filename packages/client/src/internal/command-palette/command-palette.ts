import { Action, Command, ViewState } from "@outer/constellation"
import { OuterClientSpaceNavigation } from "#internal/space-navigation"
import { CommandPaletteCategorySchema } from "@outer/ui-react"
import { Effect, Schema } from "effect"

const OuterCommandPaletteStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  open: Schema.Boolean,
  query: Schema.String,
  category: CommandPaletteCategorySchema,
  activeItemId: Schema.String,
  selectedItemId: Schema.UndefinedOr(Schema.String),
  switcherItemId: Schema.UndefinedOr(Schema.String),
  // Counts Space selections, so a page drawn over the open Space can close
  // when that same Space is chosen and the address does not change.
  spaceSelections: Schema.Number,
})

export type OuterCommandPaletteState =
  typeof OuterCommandPaletteStateSchema.Type

const OuterCommandPaletteEventSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("opened"),
    selectedItemId: Schema.UndefinedOr(Schema.String),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("closed"),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("query-changed"),
    query: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("category-changed"),
    category: CommandPaletteCategorySchema,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("selection-changed"),
    itemId: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("space-selected"),
    itemId: Schema.String,
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("switcher-cycled"),
    itemIds: Schema.Array(Schema.String),
    currentItemId: Schema.UndefinedOr(Schema.String),
    direction: Schema.Literals([1, -1]),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("switcher-closed"),
  }),
])

const cycledItemId = (
  itemIds: ReadonlyArray<string>,
  fromItemId: string | undefined,
  direction: 1 | -1,
): string | undefined => {
  if (itemIds.length === 0) return undefined
  const from = fromItemId === undefined ? -1 : itemIds.indexOf(fromItemId)
  const start = from !== -1 ? from : direction > 0 ? -1 : 0
  return itemIds[(start + direction + itemIds.length) % itemIds.length]
}

export const OuterCommandPaletteViewState = ViewState.define({
  id: "outer.command-palette.view",
  scope: "surface",
  state: OuterCommandPaletteStateSchema,
  event: OuterCommandPaletteEventSchema,
  initial: {
    requires: [] as const,
    acquire: Effect.sync(
      (): OuterCommandPaletteState => ({
        version: 1,
        open: false,
        query: "",
        category: "all",
        activeItemId: "outer",
        selectedItemId: undefined,
        switcherItemId: undefined,
        spaceSelections: 0,
      }),
    ),
  },
  reduce: (state, event): OuterCommandPaletteState => {
    switch (event._tag) {
      case "opened":
        return {
          ...state,
          open: true,
          query: "",
          category: "all" as const,
          selectedItemId: event.selectedItemId,
        }
      case "closed":
        return { ...state, open: false }
      case "query-changed":
        return { ...state, query: event.query }
      case "category-changed":
        return { ...state, category: event.category }
      case "selection-changed":
        return { ...state, selectedItemId: event.itemId }
      case "space-selected":
        return {
          ...state,
          open: false,
          activeItemId: event.itemId,
          selectedItemId: event.itemId,
          switcherItemId: undefined,
          spaceSelections: state.spaceSelections + 1,
        }
      case "switcher-cycled":
        return {
          ...state,
          switcherItemId: cycledItemId(
            event.itemIds,
            state.switcherItemId ?? event.currentItemId,
            event.direction,
          ),
        }
      case "switcher-closed":
        return { ...state, switcherItemId: undefined }
    }
    return event satisfies never
  },
})

const PaletteOpenInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  selectedItemId: Schema.UndefinedOr(Schema.String),
})
const PaletteOpenSuccessSchema = Schema.Struct({ version: Schema.Literal(1) })
const PaletteOpenFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("palette-open-failure"),
  redacted: Schema.Literal(true),
})
const PaletteOpenFailurePresentationSchema = Schema.Struct({
  label: Schema.String,
})
const PaletteOpenDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})

export const PaletteOpenAction = Action.define({
  id: "palette.open",
  input: PaletteOpenInputSchema,
  success: PaletteOpenSuccessSchema,
  failure: PaletteOpenFailureSchema,
  requires: [],
  concurrency: { policy: "drop-while-running" },
  diagnostics: {
    codec: PaletteOpenDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: PaletteOpenFailurePresentationSchema,
    map: () => ({ label: "The command palette could not be opened." }),
  },
  run: ({ input }) =>
    ViewState.transition(OuterCommandPaletteViewState, {
      version: 1,
      _tag: "opened",
      selectedItemId: input.selectedItemId,
    }).pipe(Effect.as({ version: 1 as const })),
})

export const PaletteOpenCommand = Command.define({
  id: PaletteOpenAction.id,
  action: PaletteOpenAction,
})

const SpaceSelectInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  itemId: Schema.String,
})
const SpaceSelectSuccessSchema = Schema.Struct({ version: Schema.Literal(1) })
const SpaceSelectFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("space-select-failure"),
  redacted: Schema.Literal(true),
})
const SpaceSelectFailurePresentationSchema = Schema.Struct({
  label: Schema.String,
})
const SpaceSelectDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})

export const SpaceSelectAction = Action.define({
  id: "space.select",
  input: SpaceSelectInputSchema,
  success: SpaceSelectSuccessSchema,
  failure: SpaceSelectFailureSchema,
  requires: [OuterClientSpaceNavigation],
  concurrency: { policy: "replace" },
  diagnostics: {
    codec: SpaceSelectDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceSelectFailurePresentationSchema,
    map: () => ({ label: "The Space could not be selected." }),
  },
  // Selecting a Space both marks it in the palette and opens its thread, so a
  // keymap switch and a sidebar press land on the same route.
  run: ({ input }) =>
    Effect.gen(function* () {
      yield* ViewState.transition(OuterCommandPaletteViewState, {
        version: 1,
        _tag: "space-selected",
        itemId: input.itemId,
      })
      const navigation = yield* OuterClientSpaceNavigation
      yield* navigation.openSpace(input.itemId)
      return { version: 1 as const }
    }),
})

export const SpaceSwitchCommands = [
  Command.define({ id: "space.switch.1", action: SpaceSelectAction }),
  Command.define({ id: "space.switch.2", action: SpaceSelectAction }),
  Command.define({ id: "space.switch.3", action: SpaceSelectAction }),
  Command.define({ id: "space.switch.4", action: SpaceSelectAction }),
  Command.define({ id: "space.switch.5", action: SpaceSelectAction }),
  Command.define({ id: "space.switch.6", action: SpaceSelectAction }),
  Command.define({ id: "space.switch.7", action: SpaceSelectAction }),
  Command.define({ id: "space.switch.8", action: SpaceSelectAction }),
  Command.define({ id: "space.switch.9", action: SpaceSelectAction }),
] as const

const SpaceSwitcherCycleInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  itemIds: Schema.Array(Schema.String),
  currentItemId: Schema.UndefinedOr(Schema.String),
  direction: Schema.Literals([1, -1]),
})
const SpaceSwitcherCycleSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const SpaceSwitcherCycleFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("space-switcher-cycle-failure"),
  redacted: Schema.Literal(true),
})
const SpaceSwitcherCycleFailurePresentationSchema = Schema.Struct({
  label: Schema.String,
})
const SpaceSwitcherCycleDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})

export const SpaceSwitcherCycleAction = Action.define({
  id: "space.switcher.cycle",
  input: SpaceSwitcherCycleInputSchema,
  success: SpaceSwitcherCycleSuccessSchema,
  failure: SpaceSwitcherCycleFailureSchema,
  requires: [],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: SpaceSwitcherCycleDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: SpaceSwitcherCycleFailurePresentationSchema,
    map: () => ({ label: "The Space switcher could not move." }),
  },
  run: ({ input }) =>
    ViewState.transition(OuterCommandPaletteViewState, {
      version: 1,
      _tag: "switcher-cycled",
      itemIds: input.itemIds,
      currentItemId: input.currentItemId,
      direction: input.direction,
    }).pipe(Effect.as({ version: 1 as const })),
})

export const SpaceSwitcherNextCommand = Command.define({
  id: "space.switcher.next",
  action: SpaceSwitcherCycleAction,
})

export const SpaceSwitcherPreviousCommand = Command.define({
  id: "space.switcher.previous",
  action: SpaceSwitcherCycleAction,
})
