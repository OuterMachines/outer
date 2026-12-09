import {
  SEATBELT_EXECUTABLE,
  seatbeltProfile,
} from "@outer/process-environment/seatbelt"

const LINUX_BUBBLEWRAP = "/usr/bin/bwrap"

export type ExecServerCommandLauncher = {
  readonly executable: string
  readonly socket: string
}

export function execServerCommandLauncherOf(
  environment: Readonly<Record<string, string | undefined>>,
): ExecServerCommandLauncher | undefined {
  const executable = environment.OUTER_EXEC_COMMAND_LAUNCHER
  const socket = environment.OUTER_EXEC_COMMAND_SOCKET
  return executable === undefined || socket === undefined
    ? undefined
    : { executable, socket }
}

export type WorkspaceWriteCommandSandbox = {
  readonly platform: string
  readonly writableRoots: ReadonlyArray<string>
  readonly network: boolean
  readonly launcher?: ExecServerCommandLauncher
  readonly environment?: Readonly<Record<string, string>>
  readonly pathPrefix?: string
  readonly environmentFile?: string
}

function shellQuoted(value: string) {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

const CHROMIUM_TEMPORARY_DIRECTORY = `${shellQuoted("MAC_CHROMIUM_TMPDIR=")}"\${TMPDIR:-/tmp}"`

function commandEnvironment(sandbox: WorkspaceWriteCommandSandbox) {
  const entries = Object.entries(sandbox.environment ?? {}).map(
    ([name, value]) => shellQuoted(`${name}=${value}`),
  )
  const path =
    sandbox.pathPrefix === undefined
      ? []
      : [`${shellQuoted(`PATH=${sandbox.pathPrefix}:`)}"$PATH"`]
  return ["/usr/bin/env", ...entries, ...path, CHROMIUM_TEMPORARY_DIRECTORY]
}

export function workspaceWriteSandboxedCommand(
  command: string,
  sandbox: WorkspaceWriteCommandSandbox,
): string | null {
  if (sandbox.platform !== "darwin" && sandbox.platform !== "linux") return null
  const shell = [
    ...commandEnvironment(sandbox),
    "/bin/sh",
    "-c",
    shellQuoted(command),
  ]
  if (sandbox.platform === "linux")
    return [
      LINUX_BUBBLEWRAP,
      "--ro-bind",
      "/",
      "/",
      "--dev-bind",
      "/dev",
      "/dev",
      ...sandbox.writableRoots.flatMap((root) => {
        const resolved = `"$(readlink -m -- ${shellQuoted(root)})"`
        return ["--bind-try", resolved, resolved]
      }),
      ...(sandbox.network ? [] : ["--unshare-net"]),
      "--die-with-parent",
      "--",
      ...shell,
    ].join(" ")
  const launcher = sandbox.launcher
  if (launcher !== undefined)
    return [
      shellQuoted(launcher.executable),
      "command",
      "--socket",
      shellQuoted(launcher.socket),
      ...(sandbox.network ? ["--network"] : []),
      ...sandbox.writableRoots.flatMap((root) => ["--root", shellQuoted(root)]),
      "--",
      ...shell,
    ].join(" ")
  return [
    SEATBELT_EXECUTABLE,
    "-p",
    shellQuoted(
      seatbeltProfile({
        kind: "open",
        writes: { kind: "within", roots: sandbox.writableRoots },
        network: sandbox.network,
        deniedSocketFolders: [],
      }),
    ),
    ...shell,
  ].join(" ")
}

export function commandEnvironmentExports(input: {
  readonly environment: Readonly<Record<string, string>>
  readonly pathPrefix: string | undefined
  readonly inherited: Readonly<Record<string, string | undefined>>
}): string | null {
  const exports = Object.entries(input.environment)
    .filter(([name, value]) => input.inherited[name] !== value)
    .map(([name, value]) => `export ${shellQuoted(`${name}=${value}`)}`)
  const prefix = input.pathPrefix
  const lines =
    prefix === undefined ||
    (input.inherited.PATH ?? "").split(":").includes(prefix)
      ? exports
      : [...exports, `export PATH=${shellQuoted(prefix)}:"$PATH"`]
  return lines.length === 0 ? null : `${lines.join("\n")}\n`
}

export function environmentSourcedCommand(
  command: string,
  sandbox: Pick<WorkspaceWriteCommandSandbox, "environmentFile">,
): string | null {
  return sandbox.environmentFile === undefined
    ? null
    : `. ${shellQuoted(sandbox.environmentFile)}; ${command}`
}
