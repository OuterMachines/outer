import { CLIENT_FIXTURE_SPACES } from "#internal/client-fixture-spaces"
import {
  AppSidebarHideToggleCommand,
  AppSidebarToggleCommand,
} from "#internal/app-sidebar-command"
import { SettingsOpenCommand } from "#internal/settings-command"
import { FindOpenCommand } from "#internal/find-command"
import {
  PaletteOpenCommand,
  SpaceSwitchCommands,
  SpaceSwitcherNextCommand,
  SpaceSwitcherPreviousCommand,
} from "#internal/command-palette"
import {
  SpaceDocumentToggleCommand,
  SpaceThreadCallToggleCommand,
} from "#internal/space-thread"
import type { ReactDomCommandKeymapV1 } from "@outer/constellation/react-dom"
import { AppSidebarItemSchema, OUTER_LOGO_URL } from "@outer/ui-react"
import { Schema } from "effect"

const OuterClientFixtureSpaceSwitchKeymap = [
  [SpaceSwitchCommands[0], "Digit1", "⌘1"],
  [SpaceSwitchCommands[1], "Digit2", "⌘2"],
  [SpaceSwitchCommands[2], "Digit3", "⌘3"],
  [SpaceSwitchCommands[3], "Digit4", "⌘4"],
  [SpaceSwitchCommands[4], "Digit5", "⌘5"],
  [SpaceSwitchCommands[5], "Digit6", "⌘6"],
  [SpaceSwitchCommands[6], "Digit7", "⌘7"],
  [SpaceSwitchCommands[7], "Digit8", "⌘8"],
  [SpaceSwitchCommands[8], "Digit9", "⌘9"],
] as const

export const OuterClientFixtureSpaceCatalog = Schema.decodeUnknownSync(
  Schema.Array(AppSidebarItemSchema),
  { onExcessProperty: "error" },
)(
  CLIENT_FIXTURE_SPACES.map((item, index) => ({
    ...item,
    ...(item.id === "outer" ? { avatar: OUTER_LOGO_URL } : {}),
    shortcut: OuterClientFixtureSpaceSwitchKeymap[index]?.[2],
  })),
)

export const OuterClientFixtureCommandKeymap: ReactDomCommandKeymapV1 = {
  version: 1,
  entries: [
    {
      commandId: PaletteOpenCommand.id,
      chord: {
        code: "KeyK",
        alt: false,
        control: false,
        meta: true,
        shift: false,
      },
    },
    {
      commandId: FindOpenCommand.id,
      chord: {
        code: "KeyF",
        alt: false,
        control: false,
        meta: true,
        shift: false,
      },
    },
    {
      commandId: AppSidebarToggleCommand.id,
      chord: {
        code: "KeyB",
        alt: false,
        control: false,
        meta: true,
        shift: false,
      },
    },
    {
      commandId: AppSidebarHideToggleCommand.id,
      chord: {
        code: "KeyB",
        alt: false,
        control: false,
        meta: true,
        shift: true,
      },
    },
    {
      commandId: SpaceDocumentToggleCommand.id,
      chord: {
        code: "KeyD",
        alt: false,
        control: false,
        meta: true,
        shift: false,
      },
    },
    {
      commandId: SpaceThreadCallToggleCommand.id,
      chord: {
        code: "KeyV",
        alt: false,
        control: false,
        meta: true,
        shift: true,
      },
    },
    {
      commandId: SpaceSwitcherNextCommand.id,
      chord: {
        code: "Tab",
        alt: false,
        control: true,
        meta: false,
        shift: false,
      },
    },
    {
      commandId: SpaceSwitcherPreviousCommand.id,
      chord: {
        code: "Tab",
        alt: false,
        control: true,
        meta: false,
        shift: true,
      },
    },
    {
      commandId: SettingsOpenCommand.id,
      chord: {
        code: "Comma",
        alt: false,
        control: false,
        meta: true,
        shift: false,
      },
    },
    ...OuterClientFixtureSpaceSwitchKeymap.map(([command, code]) => ({
      commandId: command.id,
      chord: {
        code,
        alt: false,
        control: false,
        meta: true,
        shift: false,
      },
    })),
  ],
}

export { makeOuterClientEmptyShellHostFixture } from "#internal/empty-shell-host-fixture"
export { runOnboardingFixture as runOuterClientOnboardingFixture } from "#internal/onboarding-fixture"
export { makeSpaceThreadFixturePartitionProducer as makeOuterClientSpaceThreadFixturePartitionProducer } from "#internal/space-thread-fixture-partition-producer"
export {
  readSetupFixtureOptions as readOuterClientSetupFixtureOptions,
  readSpaceThreadFixtureOptions as readOuterClientSpaceThreadFixtureOptions,
  type SetupFixtureOptions as OuterClientSetupFixtureOptions,
  type SpaceThreadFixtureOptions as OuterClientSpaceThreadFixtureOptions,
} from "#internal/space-thread-fixture-options"
