import type { AppSettingsRecord } from "@outer/client/desktop-shell-contract"
import { execFileText } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Data, Effect, FileSystem, Option, Path } from "effect"

type CommandLineState = NonNullable<AppSettingsRecord["commandLine"]>

class DesktopCommandLineError extends Data.TaggedError(
  "DesktopCommandLineError",
)<{ readonly message: string }> {}

const COMMAND_LINE_LAUNCHER_MARKER =
  "Written by Outer: runs the desktop app's bundled outer command."

const COMMAND_NAME = "outer"
const LAUNCHER_SIZE_LIMIT = 16_384
const TERMINAL_PATH_TIMEOUT_MS = 5_000
const TERMINAL_PATH_START = "__OUTER_TERMINAL_PATH_START__"
const TERMINAL_PATH_END = "__OUTER_TERMINAL_PATH_END__"
const TERMINAL_PATH_PATTERN = new RegExp(
  `${TERMINAL_PATH_START}(.*)${TERMINAL_PATH_END}`,
  "u",
)
const MOVED_MESSAGE =
  "Outer has moved or been removed. Open the app once to update this command."
const UNMOUNTED_MESSAGE =
  "Outer could not open its AppImage to run this command."

const shellWord = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`

type LauncherTarget =
  | { readonly _tag: "Executable"; readonly executable: string }
  | {
      readonly _tag: "AppImage"
      readonly appImage: string
      readonly executableInImage: string
    }

const renderExecutableLauncher = (executable: string) =>
  [
    "#!/bin/sh",
    `# ${COMMAND_LINE_LAUNCHER_MARKER}`,
    `app=${shellWord(executable)}`,
    'if [ ! -x "$app" ]; then',
    `  echo "${MOVED_MESSAGE}" >&2`,
    "  exit 127",
    "fi",
    'exec "$app" "$@"',
    "",
  ].join("\n")

const renderAppImageLauncher = (appImage: string, executableInImage: string) =>
  [
    "#!/bin/sh",
    `# ${COMMAND_LINE_LAUNCHER_MARKER}`,
    `image=${shellWord(appImage)}`,
    `command=${shellWord(executableInImage)}`,
    'if [ ! -x "$image" ]; then',
    `  echo "${MOVED_MESSAGE}" >&2`,
    "  exit 127",
    "fi",
    "work=$(mktemp -d -t outer-command.XXXXXX) || exit 1",
    'if ! mkfifo "$work/mount"; then',
    '  rmdir "$work"',
    "  exit 1",
    "fi",
    '(trap \'\' HUP; exec "$image" --appimage-mount) >"$work/mount" 2>"$work/error" </dev/null &',
    "mounter=$!",
    'IFS= read -r mount <"$work/mount"',
    'if [ -z "$mount" ] || [ ! -x "$mount/$command" ]; then',
    '  kill "$mounter" 2>/dev/null',
    '  cat "$work/error" >&2',
    `  echo "${UNMOUNTED_MESSAGE}" >&2`,
    '  rm -f "$work/mount" "$work/error"',
    '  rmdir "$work"',
    "  exit 1",
    "fi",
    'rm -f "$work/mount" "$work/error"',
    'rmdir "$work"',
    "command_pid=$$",
    "(",
    "  trap '' HUP",
    '  while kill -0 "$command_pid" 2>/dev/null; do sleep 1; done',
    '  while ls -l /proc/[0-9]*/exe 2>/dev/null | grep -qF -- " -> $mount/"; do sleep 5; done',
    '  kill "$mounter"',
    ") </dev/null >/dev/null 2>&1 &",
    'exec "$mount/$command" "$@"',
    "",
  ].join("\n")

const renderCommandLineLauncher = (target: LauncherTarget) =>
  target._tag === "Executable"
    ? renderExecutableLauncher(target.executable)
    : renderAppImageLauncher(target.appImage, target.executableInImage)

const launcherTarget = (input: {
  readonly resourcesPath: string
  readonly appImage: string | undefined
  readonly appImageMount: string | undefined
  readonly platform: NodeJS.Platform
}) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const executable = path.join(
      input.resourcesPath,
      "gateway",
      "bin",
      COMMAND_NAME,
    )
    if (input.platform !== "darwin" && input.platform !== "linux")
      return Option.none<LauncherTarget>()
    if (input.appImage === undefined || input.appImage.length === 0)
      return Option.some<LauncherTarget>({ _tag: "Executable", executable })
    if (input.appImageMount === undefined) return Option.none<LauncherTarget>()
    const executableInImage = path.relative(input.appImageMount, executable)
    return executableInImage.startsWith("..") ||
      path.isAbsolute(executableInImage)
      ? Option.none<LauncherTarget>()
      : Option.some<LauncherTarget>({
          _tag: "AppImage",
          appImage: input.appImage,
          executableInImage,
        })
  })

const linkFolders = (home: string, platform: NodeJS.Platform) =>
  platform === "darwin"
    ? [
        "/opt/homebrew/bin",
        "/usr/local/bin",
        `${home}/.local/bin`,
        `${home}/bin`,
      ]
    : [`${home}/.local/bin`, `${home}/bin`]

const pathEntries = (value: string | undefined) =>
  (value ?? "").split(":").filter((entry) => entry.length > 0)

const readTerminalPath = (shell: string) =>
  Effect.tryPromise(() =>
    execFileText(
      shell,
      [
        "-ilc",
        `printf '\\n%s%s%s\\n' ${TERMINAL_PATH_START} "$PATH" ${TERMINAL_PATH_END}`,
      ],
      {
        env: Effect.runSync(
          makeHostProcessEnvironment({
            purpose: "desktop_opener",
            managedPlatform: process.env,
          }),
        ),
        timeout: TERMINAL_PATH_TIMEOUT_MS,
      },
    ),
  ).pipe(
    Effect.map(({ stdout }) => TERMINAL_PATH_PATTERN.exec(stdout)?.[1]),
    Effect.orElseSucceed(() => undefined),
  )

export const makeDesktopCommandLine = (input: {
  readonly resourcesPath: string
  readonly appImage: string | undefined
  readonly appImageMount: string | undefined
  readonly dataRoot: string
  readonly home: string
  readonly shell: string
  readonly platform: NodeJS.Platform
  readonly processPath: string | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const target = yield* launcherTarget(input)
    if (Option.isNone(target)) return Option.none()
    const launcherPath = path.join(input.dataRoot, "bin", COMMAND_NAME)
    const fail = (message: string) => new DesktopCommandLineError({ message })
    const terminalPath = yield* Effect.cached(
      readTerminalPath(input.shell).pipe(
        Effect.map((value) => pathEntries(value ?? input.processPath)),
      ),
    )
    const exists = (target: string) =>
      fs.exists(target).pipe(Effect.orElseSucceed(() => false))
    const writableFolder = (folder: string) =>
      fs.access(folder, { writable: true }).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )

    const isOurLink = (link: string) =>
      Effect.gen(function* () {
        yield* fs.readLink(link)
        const info = yield* fs.stat(link)
        if (info.type !== "File" || Number(info.size) > LAUNCHER_SIZE_LIMIT)
          return false
        const content = yield* fs.readFileString(link)
        return content.includes(COMMAND_LINE_LAUNCHER_MARKER)
      }).pipe(Effect.orElseSucceed(() => false))

    const firstOnPath = Effect.gen(function* () {
      for (const folder of yield* terminalPath) {
        const candidate = path.join(folder, COMMAND_NAME)
        if (yield* exists(candidate)) return Option.some(candidate)
      }
      return Option.none<string>()
    })

    const foreignFirstOnPath = Effect.gen(function* () {
      const first = yield* firstOnPath
      if (Option.isNone(first) || (yield* isOurLink(first.value)))
        return Option.none<string>()
      return first
    })

    const installedAt = Effect.gen(function* () {
      for (const folder of linkFolders(input.home, input.platform)) {
        const link = path.join(folder, COMMAND_NAME)
        if (yield* isOurLink(link)) return Option.some(link)
      }
      return Option.none<string>()
    })

    const state: Effect.Effect<CommandLineState> = Effect.gen(function* () {
      const installed = yield* installedAt
      const shadowedBy = yield* foreignFirstOnPath
      const shadow = Option.isSome(shadowedBy)
        ? { shadowedBy: shadowedBy.value }
        : {}
      if (Option.isNone(installed)) return { onPath: false, ...shadow }
      const first = yield* firstOnPath
      const onPath = Option.isSome(first) && (yield* isOurLink(first.value))
      return { installedPath: installed.value, onPath, ...shadow }
    })

    const ensureLauncher = Effect.gen(function* () {
      const content = renderCommandLineLauncher(target.value)
      const existing = yield* fs
        .readFileString(launcherPath)
        .pipe(Effect.option)
      if (
        Option.isSome(existing) &&
        !existing.value.includes(COMMAND_LINE_LAUNCHER_MARKER)
      )
        return yield* fail(
          `${launcherPath} was not written by Outer, so it was left alone.`,
        )
      if (Option.getOrUndefined(existing) === content) return launcherPath
      yield* fs.makeDirectory(path.dirname(launcherPath), {
        recursive: true,
      })
      const staging = `${launcherPath}.${process.pid}.tmp`
      yield* fs.writeFileString(staging, content, { mode: 0o755 })
      yield* fs.rename(staging, launcherPath)
      return launcherPath
    }).pipe(
      Effect.mapError((error) =>
        error instanceof DesktopCommandLineError
          ? error
          : fail(`Could not write the outer launcher at ${launcherPath}.`),
      ),
    )

    const install = Effect.gen(function* () {
      yield* ensureLauncher
      const existing = yield* installedAt
      if (Option.isSome(existing)) {
        const target = yield* fs.readLink(existing.value).pipe(Effect.option)
        if (Option.getOrUndefined(target) === launcherPath) return yield* state
        yield* fs
          .remove(existing.value)
          .pipe(
            Effect.mapError(() => fail(`Could not replace ${existing.value}.`)),
          )
      }
      const shadowedBy = yield* foreignFirstOnPath
      if (Option.isSome(shadowedBy))
        return yield* fail(
          `Another outer at ${shadowedBy.value} runs first in a new terminal. Remove it, or run the launcher directly at ${launcherPath}.`,
        )
      const onPath = yield* terminalPath
      const folders = linkFolders(input.home, input.platform)
      for (const folder of [
        ...folders.filter((folder) => onPath.includes(folder)),
        ...folders.filter((folder) => !onPath.includes(folder)),
      ]) {
        const usable = (yield* exists(folder))
          ? yield* writableFolder(folder)
          : yield* fs.makeDirectory(folder, { recursive: true }).pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            )
        if (!usable) continue
        const linked = yield* fs
          .symlink(launcherPath, path.join(folder, COMMAND_NAME))
          .pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          )
        if (linked) return yield* state
      }
      return yield* fail(
        `Another outer command is already installed, or no folder on your PATH can be written. Run the launcher directly at ${launcherPath}.`,
      )
    })

    const remove = Effect.gen(function* () {
      for (const folder of linkFolders(input.home, input.platform)) {
        const link = path.join(folder, COMMAND_NAME)
        if (yield* isOurLink(link))
          yield* fs
            .remove(link)
            .pipe(Effect.mapError(() => fail(`Could not remove ${link}.`)))
      }
      return yield* state
    })

    return Option.some({ state, ensureLauncher, install, remove })
  })
