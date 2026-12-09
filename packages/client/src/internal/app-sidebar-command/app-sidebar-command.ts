import { Action, Command } from "@outer/constellation"
import { Context, Effect, Schema } from "effect"

/**
 * Flips the persisted app sidebar open state. The application binds this to
 * its appearance owner and merges it into every partition, so a keymap chord
 * can toggle the sidebar through an Action with no React tree in the loop.
 */
export interface OuterClientAppSidebarService {
  readonly toggle: Effect.Effect<void>
  readonly toggleHidden: Effect.Effect<void>
}

export class OuterClientAppSidebar extends Context.Service<
  OuterClientAppSidebar,
  OuterClientAppSidebarService
>()("@outer/client/internal/OuterClientAppSidebar") {}

const AppSidebarToggleInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const AppSidebarToggleSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const AppSidebarToggleFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("app-sidebar-toggle-failure"),
  redacted: Schema.Literal(true),
})
const AppSidebarToggleFailurePresentationSchema = Schema.Struct({
  label: Schema.String,
})
const AppSidebarToggleDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})

export const AppSidebarToggleAction = Action.define({
  id: "sidebar.toggle",
  input: AppSidebarToggleInputSchema,
  success: AppSidebarToggleSuccessSchema,
  failure: AppSidebarToggleFailureSchema,
  requires: [OuterClientAppSidebar],
  concurrency: { policy: "replace" },
  diagnostics: {
    codec: AppSidebarToggleDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: AppSidebarToggleFailurePresentationSchema,
    map: () => ({ label: "The sidebar could not be toggled." }),
  },
  run: () =>
    Effect.gen(function* () {
      const sidebar = yield* OuterClientAppSidebar
      yield* sidebar.toggle
      return { version: 1 as const }
    }),
})

export const AppSidebarToggleCommand = Command.define({
  id: "sidebar.toggle",
  action: AppSidebarToggleAction,
})

export const AppSidebarHideToggleAction = Action.define({
  id: "sidebar.hide.toggle",
  input: AppSidebarToggleInputSchema,
  success: AppSidebarToggleSuccessSchema,
  failure: AppSidebarToggleFailureSchema,
  requires: [OuterClientAppSidebar],
  concurrency: { policy: "replace" },
  diagnostics: {
    codec: AppSidebarToggleDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: AppSidebarToggleFailurePresentationSchema,
    map: () => ({ label: "Hide sidebar could not be toggled." }),
  },
  run: () =>
    Effect.gen(function* () {
      const sidebar = yield* OuterClientAppSidebar
      yield* sidebar.toggleHidden
      return { version: 1 as const }
    }),
})

export const AppSidebarHideToggleCommand = Command.define({
  id: "sidebar.hide.toggle",
  action: AppSidebarHideToggleAction,
})
