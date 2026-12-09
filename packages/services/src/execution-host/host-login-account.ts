import { Data, Effect, FileSystem } from "effect"

export type OwnerOsAccountRecord = {
  readonly username: string
  readonly uid: number
  readonly gid: number
  readonly homeDirectory: string
  readonly loginShell: string
}

export type HostLoginAccount = OwnerOsAccountRecord & {
  readonly adapter: "zsh" | "bash"
}

export class HostLoginAccountError extends Data.TaggedError(
  "HostLoginAccountError",
)<{
  readonly reason:
    | "account_missing"
    | "system_account"
    | "no_login_shell"
    | "unsupported_shell"
    | "stale_account"
  readonly message: string
}> {}

function refuse(reason: HostLoginAccountError["reason"], message: string) {
  return Effect.fail(new HostLoginAccountError({ reason, message }))
}

function accountAdapter(
  loginShell: string,
): HostLoginAccount["adapter"] | null {
  if (loginShell.endsWith("/zsh")) return "zsh"
  if (loginShell.endsWith("/bash")) return "bash"
  return null
}

export function resolveHostAccount(
  account: OwnerOsAccountRecord | null,
): Effect.Effect<OwnerOsAccountRecord, HostLoginAccountError> {
  return Effect.gen(function* () {
    if (!account)
      return yield* refuse(
        "account_missing",
        "The host's login account is missing.",
      )
    if (
      !account.username.trim() ||
      account.uid < 500 ||
      account.homeDirectory === "/"
    )
      return yield* refuse(
        "system_account",
        "A person's own place never runs as a system account.",
      )
    if (!account.homeDirectory.startsWith("/"))
      return yield* refuse(
        "stale_account",
        "The host login account's home directory is not an absolute current record.",
      )
    return account
  })
}

const noLoginShells = new Set(["nologin", "false"])

const fallbackShells: ReadonlyArray<string> =
  process.platform === "darwin"
    ? ["/bin/zsh", "/bin/bash"]
    : ["/bin/bash", "/usr/bin/bash", "/bin/zsh", "/usr/bin/zsh"]

function hasNoLoginShell(loginShell: string) {
  return (
    loginShell === "" ||
    noLoginShells.has(loginShell.slice(loginShell.lastIndexOf("/") + 1))
  )
}

const firstInstalledFallbackShell = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  for (const shell of fallbackShells) {
    const installed = yield* fs
      .exists(shell)
      .pipe(Effect.orElseSucceed(() => false))
    if (installed) return shell
  }
  return null
})

export function resolveHostLoginAccount(
  account: OwnerOsAccountRecord | null,
): Effect.Effect<
  HostLoginAccount,
  HostLoginAccountError,
  FileSystem.FileSystem
> {
  return Effect.gen(function* () {
    const resolved = yield* resolveHostAccount(account)
    const adapter = accountAdapter(resolved.loginShell)
    if (adapter && resolved.loginShell.startsWith("/"))
      return { ...resolved, adapter }
    if (hasNoLoginShell(resolved.loginShell))
      return yield* refuse(
        "no_login_shell",
        `This computer's account has no login shell (${resolved.loginShell || "none"}), so it runs Tasks only in its sandbox.`,
      )
    const fallback = yield* firstInstalledFallbackShell
    const fallbackAdapter = fallback === null ? null : accountAdapter(fallback)
    if (fallback === null || fallbackAdapter === null)
      return yield* refuse(
        "unsupported_shell",
        `This computer's login shell ${resolved.loginShell} runs no zsh or bash commands, and neither zsh nor bash is installed, so it runs Tasks only in its sandbox.`,
      )
    return { ...resolved, loginShell: fallback, adapter: fallbackAdapter }
  })
}
