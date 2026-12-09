import { Effect, FileSystem, Path, Schema } from "effect"

export class LinuxPreparationConfinementError extends Schema.TaggedError<LinuxPreparationConfinementError>()(
  "LinuxPreparationConfinementError",
  { message: Schema.String },
) {}

function networkOnlySeccomp(architecture: string) {
  const target =
    architecture === "arm64"
      ? { audit: 0xc00000b7, socket: 198, socketpair: 199 }
      : architecture === "x64"
        ? { audit: 0xc000003e, socket: 41, socketpair: 53 }
        : undefined
  if (target === undefined)
    return Effect.fail(
      new LinuxPreparationConfinementError({
        message:
          "Linux preparation requires a supported native syscall architecture.",
      }),
    )
  const load = 0x20
  const equal = 0x15
  const greaterOrEqual = 0x35
  const returnValue = 0x06
  const allow = 0x7fff0000
  const kill = 0x80000000
  const permissionDenied = 0x00050001
  const createAsyncIoRing = 425
  const instructions = [
    [load, 0, 0, 4],
    [equal, 1, 0, target.audit],
    [returnValue, 0, 0, kill],
    [load, 0, 0, 0],
    [greaterOrEqual, 0, 1, 0x40000000],
    [returnValue, 0, 0, kill],
    [equal, 0, 1, createAsyncIoRing],
    [returnValue, 0, 0, permissionDenied],
    [equal, 2, 0, target.socket],
    [equal, 1, 0, target.socketpair],
    [returnValue, 0, 0, allow],
    [load, 0, 0, 16],
    [equal, 0, 1, 1],
    [returnValue, 0, 0, permissionDenied],
    [returnValue, 0, 0, allow],
  ] as const
  const bytes = new Uint8Array(instructions.length * 8)
  const view = new DataView(bytes.buffer)
  instructions.forEach(([code, yes, no, value], index) => {
    view.setUint16(index * 8, code, true)
    view.setUint8(index * 8 + 2, yes)
    view.setUint8(index * 8 + 3, no)
    view.setUint32(index * 8 + 4, value, true)
  })
  return Effect.succeed(bytes)
}

export const linuxPreparationCommand = (input: {
  readonly architecture: string
  readonly executablePath: string
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly sourcePath: string
  readonly outputPath: string
  readonly runtimePaths: ReadonlyArray<string>
  readonly network: "deny" | "allow"
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const deniedRoots = new Set([
      "/",
      "/home",
      "/root",
      "/etc",
      "/usr",
      "/var",
      "/tmp",
      "/run",
      "/proc",
      "/sys",
      "/dev",
    ])
    for (const candidate of [
      input.executablePath,
      input.command,
      path.dirname(input.command),
      input.sourcePath,
      input.outputPath,
      ...input.runtimePaths,
    ]) {
      if (
        !path.isAbsolute(candidate) ||
        candidate.includes("\0") ||
        path.normalize(candidate) !== candidate ||
        deniedRoots.has(candidate) ||
        (yield* fs.realPath(candidate)) !== candidate
      )
        return yield* new LinuxPreparationConfinementError({
          message: "Linux preparation requires exact canonical confined paths.",
        })
    }
    const encloses = (parent: string, child: string) =>
      parent === child || child.startsWith(`${parent}/`)
    if (
      encloses(input.sourcePath, input.outputPath) ||
      encloses(input.outputPath, input.sourcePath) ||
      encloses(input.outputPath, input.command) ||
      input.runtimePaths.some(
        (candidate) =>
          encloses(input.outputPath, candidate) ||
          encloses(candidate, input.sourcePath) ||
          encloses(candidate, input.outputPath),
      )
    )
      return yield* new LinuxPreparationConfinementError({
        message: "Preparation output cannot overlap its source or toolchain.",
      })
    const readPaths = [
      "/usr/lib",
      "/usr/lib64",
      "/lib",
      "/lib64",
      "/etc/ld.so.cache",
      "/etc/ssl/certs",
      ...(input.network === "allow"
        ? ["/etc/resolv.conf", "/etc/hosts", "/etc/nsswitch.conf"]
        : []),
    ]
    const args = [
      "--unshare-all",
      "--unshare-user",
      ...(input.network === "allow" ? ["--share-net"] : []),
      "--die-with-parent",
      "--new-session",
      "--disable-userns",
      "--cap-drop",
      "ALL",
      ...(input.network === "allow" ? ["--seccomp", "3"] : []),
      "--proc",
      "/proc",
      "--dev",
      "/dev",
    ]
    for (const candidate of readPaths) {
      if (yield* fs.exists(candidate))
        args.push(
          "--ro-bind",
          yield* fs
            .realPath(candidate)
            .pipe(Effect.orElseSucceed(() => candidate)),
          candidate,
        )
    }
    for (const candidate of [
      path.dirname(input.command),
      ...input.runtimePaths,
      input.sourcePath,
    ])
      args.push("--ro-bind", candidate, candidate)
    args.push(
      "--bind",
      input.outputPath,
      input.outputPath,
      "--chdir",
      input.sourcePath,
      "--remount-ro",
      "/",
      "--",
      input.command,
      ...input.args,
    )
    return {
      command: input.executablePath,
      args,
      ...(input.network === "allow"
        ? { preparationSeccomp: yield* networkOnlySeccomp(input.architecture) }
        : {}),
    }
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof LinuxPreparationConfinementError
        ? cause
        : new LinuxPreparationConfinementError({
            message: `Linux preparation confinement is unavailable: ${cause.message}`,
          }),
    ),
  )
