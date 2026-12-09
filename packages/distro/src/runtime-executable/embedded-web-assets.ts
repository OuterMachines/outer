import { file as bunFile, CryptoHasher } from "bun"
import { Data, Effect, Schema } from "effect"
import {
  EmbeddedWebShellManifestSchema,
  type EmbeddedWebShellManifest,
} from "#outer/runtime-executable/release"

const EMBEDDED_WEB_SHELL_SYMBOL = Symbol.for(
  "@outer/distro/runtime-executable/embedded-web-shell",
)

export type EmbeddedWebShellRegistration = {
  readonly manifest: EmbeddedWebShellManifest
  readonly embeddedPaths: Readonly<Record<string, string>>
}

export class EmbeddedWebShellError extends Data.TaggedError(
  "EmbeddedWebShellError",
)<{
  readonly code:
    | "embedded_web_shell_absent"
    | "embedded_web_shell_duplicate"
    | "embedded_web_shell_roster_mismatch"
    | "embedded_web_shell_corrupt"
  readonly message: string
}> {}

const EmbeddedWebShellRegistrationSchema = Schema.Struct({
  manifest: EmbeddedWebShellManifestSchema,
  embeddedPaths: Schema.Record(Schema.String, Schema.String),
})

export function registerEmbeddedWebShell(
  registration: EmbeddedWebShellRegistration,
): void {
  if (Object.hasOwn(globalThis, EMBEDDED_WEB_SHELL_SYMBOL)) {
    throw new EmbeddedWebShellError({
      code: "embedded_web_shell_duplicate",
      message: "The compiled browser shell was registered more than once.",
    })
  }
  const declaredRoutes = registration.manifest.assets
    .map((asset) => asset.routePath)
    .sort((left, right) => left.localeCompare(right))
  const embeddedRoutes = Object.keys(registration.embeddedPaths).sort(
    (left, right) => left.localeCompare(right),
  )
  if (
    declaredRoutes.length !== embeddedRoutes.length ||
    declaredRoutes.some((route, index) => route !== embeddedRoutes[index])
  ) {
    throw new EmbeddedWebShellError({
      code: "embedded_web_shell_roster_mismatch",
      message:
        "The compiled browser shell paths do not match its identity-bound manifest.",
    })
  }
  Object.defineProperty(globalThis, EMBEDDED_WEB_SHELL_SYMBOL, {
    value: registration,
    configurable: true,
  })
}

export function currentEmbeddedWebShell(): EmbeddedWebShellRegistration | null {
  const registration = Object.getOwnPropertyDescriptor(
    globalThis,
    EMBEDDED_WEB_SHELL_SYMBOL,
  )?.value
  return Schema.decodeUnknownOption(EmbeddedWebShellRegistrationSchema)(
    registration,
  ).pipe((result) => (result._tag === "Some" ? result.value : null))
}

export function readVerifiedEmbeddedWebAsset(routePath: string) {
  return Effect.gen(function* () {
    const registration = currentEmbeddedWebShell()
    if (!registration) {
      return yield* Effect.fail(
        new EmbeddedWebShellError({
          code: "embedded_web_shell_absent",
          message: "The compiled browser shell is not registered.",
        }),
      )
    }
    const declared = registration.manifest.assets.find(
      (asset) => asset.routePath === routePath,
    )
    const embeddedPath = registration.embeddedPaths[routePath]
    if (!declared || !embeddedPath) {
      return yield* Effect.fail(
        new EmbeddedWebShellError({
          code: "embedded_web_shell_roster_mismatch",
          message: `The compiled browser shell does not declare ${routePath}.`,
        }),
      )
    }
    const bytes = new Uint8Array(
      yield* Effect.promise(() => bunFile(embeddedPath).arrayBuffer()),
    )
    const sha256 = `sha256:${new CryptoHasher("sha256")
      .update(bytes)
      .digest("hex")}`
    if (bytes.byteLength !== declared.byteCount || sha256 !== declared.sha256) {
      return yield* Effect.fail(
        new EmbeddedWebShellError({
          code: "embedded_web_shell_corrupt",
          message: `The compiled browser shell asset ${routePath} does not match its release manifest.`,
        }),
      )
    }
    return bytes
  })
}
