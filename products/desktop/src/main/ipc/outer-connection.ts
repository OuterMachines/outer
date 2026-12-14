import {
  desktopShellConnectOuterChannel,
  desktopShellOuterConnectionStatusChannel,
  desktopShellSuggestedOuterAddressChannel,
  type DesktopShellConnectOuterInput,
} from "@outer/client/desktop-shell-contract"
import type { OnboardingResult } from "@outer/client/onboarding-host"
import { Effect, FiberSet, Schema } from "effect"
import { ipcMain } from "electron"

const ConnectOuterInputSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("sign-in"),
    url: Schema.String,
    userId: Schema.String,
    password: Schema.String,
  }),
  Schema.Struct({
    kind: Schema.Literal("join"),
    address: Schema.String,
    code: Schema.String,
  }),
])

export const registerDesktopOuterConnection = (input: {
  readonly isAppFrame: (event: {
    readonly sender: { readonly id: number; readonly mainFrame: unknown }
    readonly senderFrame: { readonly url: string } | null
  }) => boolean
  readonly connect: (
    value: DesktopShellConnectOuterInput,
  ) => Effect.Effect<OnboardingResult>
  readonly status: Effect.Effect<OnboardingResult | null>
  readonly suggestedAddress: Effect.Effect<string | null>
}) =>
  Effect.gen(function* () {
    const fibers = yield* FiberSet.make<
      OnboardingResult | string | null,
      Error
    >()
    const run = yield* FiberSet.runtimePromise(fibers)()
    const refused = () =>
      Promise.reject(new Error("Connecting to another Outer is unavailable."))
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        ipcMain.handle(desktopShellConnectOuterChannel, (event, value) =>
          input.isAppFrame(event)
            ? run(
                Schema.decodeUnknownEffect(ConnectOuterInputSchema, {
                  onExcessProperty: "error",
                })(value).pipe(
                  Effect.mapError(
                    () => new Error("The connection request is malformed."),
                  ),
                  Effect.flatMap(input.connect),
                ),
              )
            : refused(),
        )
        ipcMain.handle(desktopShellOuterConnectionStatusChannel, (event) =>
          input.isAppFrame(event) ? run(input.status) : refused(),
        )
        ipcMain.handle(desktopShellSuggestedOuterAddressChannel, (event) =>
          input.isAppFrame(event) ? run(input.suggestedAddress) : refused(),
        )
      }),
      () =>
        Effect.sync(() => {
          ipcMain.removeHandler(desktopShellConnectOuterChannel)
          ipcMain.removeHandler(desktopShellOuterConnectionStatusChannel)
          ipcMain.removeHandler(desktopShellSuggestedOuterAddressChannel)
        }),
    )
  })
