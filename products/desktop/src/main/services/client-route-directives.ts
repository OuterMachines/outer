import {
  OuterClientRouteDirectiveSchema,
  type OuterClientRouteDirective,
} from "@outer/client/router-host"
import { Effect, Schema } from "effect"

import { ClientRouteDirectiveIpc } from "@/shared/ipc/client-route-directive-ipc"

export type DesktopClientRouteDisposition =
  OuterClientRouteDirective["disposition"]

interface WindowDirectiveState {
  sequence: number
  directive: OuterClientRouteDirective
  installed: boolean
}

export interface DesktopClientRouteDirectiveSender {
  readonly _desktopClientRouteDirectiveSender?: never
}

export interface DesktopClientRouteDirectiveWindow {
  readonly isDestroyed: () => boolean
  readonly webContents: DesktopClientRouteDirectiveSender & {
    readonly send: (channel: string, value: OuterClientRouteDirective) => void
  }
}

export interface DesktopClientRouteDirectivesApi {
  readonly registerWindow: (
    window: DesktopClientRouteDirectiveWindow,
    disposition: DesktopClientRouteDisposition,
  ) => void
  readonly issue: (
    window: DesktopClientRouteDirectiveWindow,
    disposition: DesktopClientRouteDisposition,
  ) => Effect.Effect<void>
  readonly snapshotFor: (
    sender: DesktopClientRouteDirectiveSender,
  ) => OuterClientRouteDirective
  readonly markInstalled: (sender: DesktopClientRouteDirectiveSender) => void
}

class DesktopClientRouteDirectiveDefect extends Error {
  readonly _tag = "DesktopClientRouteDirectiveDefect"
}

const decodeDirective = Schema.decodeUnknownSync(
  OuterClientRouteDirectiveSchema,
  { onExcessProperty: "error" },
)

export const makeDesktopClientRouteDirectives = (input: {
  readonly windowFromWebContents: (
    sender: DesktopClientRouteDirectiveSender,
  ) => DesktopClientRouteDirectiveWindow | null
}): Effect.Effect<DesktopClientRouteDirectivesApi> =>
  Effect.sync(() => {
    const states = new WeakMap<
      DesktopClientRouteDirectiveWindow,
      WindowDirectiveState
    >()

    const stateFor = (
      window: DesktopClientRouteDirectiveWindow,
    ): WindowDirectiveState => {
      const state = states.get(window)
      if (state === undefined) {
        throw new DesktopClientRouteDirectiveDefect(
          "The Desktop route directive window is not registered.",
        )
      }
      return state
    }

    const windowFor = (
      sender: DesktopClientRouteDirectiveSender,
    ): DesktopClientRouteDirectiveWindow => {
      const window = input.windowFromWebContents(sender)
      if (window === null || window.isDestroyed()) {
        throw new DesktopClientRouteDirectiveDefect(
          "The Desktop route directive sender has no current window.",
        )
      }
      return window
    }

    return Object.freeze({
      registerWindow: (
        window: DesktopClientRouteDirectiveWindow,
        disposition: DesktopClientRouteDisposition,
      ) => {
        if (states.has(window)) {
          throw new DesktopClientRouteDirectiveDefect(
            "A Desktop window may own only one route directive sequence.",
          )
        }
        states.set(window, {
          sequence: 0,
          directive: decodeDirective({
            version: 1,
            sequence: 0,
            disposition,
          }),
          installed: false,
        })
      },
      issue: (
        window: DesktopClientRouteDirectiveWindow,
        disposition: DesktopClientRouteDisposition,
      ) =>
        Effect.sync(() => {
          const state = stateFor(window)
          if (state.sequence === Number.MAX_SAFE_INTEGER) {
            throw new DesktopClientRouteDirectiveDefect(
              "The Desktop route directive sequence is exhausted.",
            )
          }
          state.sequence += 1
          state.directive = decodeDirective({
            version: 1,
            sequence: state.sequence,
            disposition,
          })
          if (state.installed && !window.isDestroyed()) {
            window.webContents.send(
              ClientRouteDirectiveIpc.changed,
              state.directive,
            )
          }
        }),
      snapshotFor: (sender: DesktopClientRouteDirectiveSender) =>
        stateFor(windowFor(sender)).directive,
      markInstalled: (sender: DesktopClientRouteDirectiveSender) => {
        stateFor(windowFor(sender)).installed = true
      },
    })
  })
