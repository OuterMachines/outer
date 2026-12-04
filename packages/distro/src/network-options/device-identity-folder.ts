import { createHash } from "node:crypto"
import type { Path } from "effect/Path"

export const DEVICE_IDENTITIES_FOLDER = "outer-device-identities"

type StateHomeInput = {
  readonly path: Path
  readonly platform: NodeJS.Platform
  readonly home: string
  readonly xdgStateHome: string
}

export function deviceStateHome(input: StateHomeInput) {
  const xdgStateHome = input.xdgStateHome.trim()
  return input.platform === "linux" &&
    xdgStateHome !== "" &&
    input.path.isAbsolute(xdgStateHome)
    ? input.path.resolve(xdgStateHome)
    : input.path.join(input.path.resolve(input.home), ".local", "state")
}

export function deviceIdentitiesRoot(input: StateHomeInput) {
  return input.path.join(deviceStateHome(input), DEVICE_IDENTITIES_FOLDER)
}

export function deviceIdentityFolder(input: {
  readonly path: Path
  readonly identitiesRoot: string
  readonly runtimeRoot: string
}) {
  const digest = createHash("sha256")
    .update(input.path.resolve(input.runtimeRoot))
    .digest("hex")
    .slice(0, 32)
  return input.path.join(input.identitiesRoot, digest)
}
