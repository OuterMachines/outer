interface DesktopMacSigningEnvironment {
  readonly APPLE_APP_SPECIFIC_PASSWORD?: string
  readonly APPLE_ID?: string
  readonly APPLE_KEYCHAIN_PROFILE?: string
  readonly APPLE_SIGN_IDENTITY?: string
  readonly APPLE_TEAM_ID?: string
  readonly OUTER_DESKTOP_SIGNED?: string
}

interface DesktopMacSigningPolicy {
  readonly hardenedRuntime?: boolean
  readonly identity: string | null
  readonly notarize?: boolean
}

export function resolveDesktopMacSigningPolicy(
  environment: DesktopMacSigningEnvironment,
): DesktopMacSigningPolicy {
  if (environment.OUTER_DESKTOP_SIGNED !== "1") {
    return { identity: null }
  }

  const identity = environment.APPLE_SIGN_IDENTITY?.trim() || "-"
  const hasDeveloperIdentity = identity !== "-"
  return {
    identity,
    hardenedRuntime: hasDeveloperIdentity,
    notarize: Boolean(
      hasDeveloperIdentity &&
      (environment.APPLE_KEYCHAIN_PROFILE?.trim() ||
        (environment.APPLE_ID?.trim() &&
          environment.APPLE_APP_SPECIFIC_PASSWORD?.trim() &&
          environment.APPLE_TEAM_ID?.trim())),
    ),
  }
}
