import * as NodePath from "@effect/platform-node/NodePath"
import { Effect } from "effect"
import { Path } from "effect/Path"
import { app } from "electron"
import {
  DESKTOP_BUNDLE_IDENTIFIER,
  DESKTOP_DEV_BUNDLE_IDENTIFIER,
} from "@main/services/branding"
import { DESKTOP_STATE_ROOT_ENV } from "@main/services/server-paths"

type DesktopApplicationPaths = {
  readonly applicationIdentifier: string
  readonly userDataRoot: string
}

interface DesktopApplicationPathOwner {
  readonly isPackaged: boolean
  readonly getPath: (name: "appData") => string
  readonly setAppUserModelId: (identifier: string) => void
  readonly setPath: (name: "userData", value: string) => void
}

function resolveDesktopApplicationPaths(input: {
  readonly appDataRoot: string
  readonly packaged: boolean
  readonly stateRoot?: string
}): DesktopApplicationPaths {
  return Effect.runSync(
    Effect.gen(function* () {
      const path = yield* Path
      const applicationIdentifier = input.packaged
        ? DESKTOP_BUNDLE_IDENTIFIER
        : DESKTOP_DEV_BUNDLE_IDENTIFIER
      const stateRoot = input.stateRoot?.trim()
      return {
        applicationIdentifier,
        userDataRoot: stateRoot
          ? path.resolve(stateRoot)
          : path.join(input.appDataRoot, applicationIdentifier),
      }
    }).pipe(Effect.provide(NodePath.layer)),
  )
}

export function configureDesktopApplicationPaths(
  application: DesktopApplicationPathOwner = app,
): DesktopApplicationPaths {
  const paths = resolveDesktopApplicationPaths({
    appDataRoot: application.getPath("appData"),
    packaged: application.isPackaged,
    stateRoot: process.env[DESKTOP_STATE_ROOT_ENV],
  })
  application.setAppUserModelId(paths.applicationIdentifier)
  application.setPath("userData", paths.userDataRoot)
  return paths
}
