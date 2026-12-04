import { Effect, FileSystem, Option, Path } from "effect"

export type HostDesktopSession = {
  readonly variables: Readonly<Record<string, string>>
}

type OwnedSocket = {
  readonly name: string
  readonly path: string
  readonly modifiedAt: number
}

const X11_SOCKET_FOLDER = "/tmp/.X11-unix"
const HYPRLAND_SOCKET = ".socket.sock"

const ownedSockets = (input: {
  readonly folder: string
  readonly uid: number
  readonly matches: (name: string) => boolean
  readonly socketInside?: string
}) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fileSystem
      .readDirectory(input.folder)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const found: Array<OwnedSocket> = []
    for (const name of names.filter(input.matches)) {
      const socketPath =
        input.socketInside === undefined
          ? path.join(input.folder, name)
          : path.join(input.folder, name, input.socketInside)
      const info = yield* fileSystem.stat(socketPath).pipe(Effect.option)
      if (
        Option.isSome(info) &&
        info.value.type === "Socket" &&
        Option.contains(info.value.uid, input.uid)
      )
        found.push({
          name,
          path: socketPath,
          modifiedAt: Option.match(info.value.mtime, {
            onNone: () => 0,
            onSome: (modified) => modified.getTime(),
          }),
        })
    }
    return found.sort(
      (left, right) =>
        right.modifiedAt - left.modifiedAt ||
        left.name.localeCompare(right.name),
    )
  })

const named = (pattern: RegExp) => (name: string) => pattern.test(name)

export const hostDesktopSession = (uid: number) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const runtimeFolder = path.join("/run/user", String(uid))
    const [wayland] = yield* ownedSockets({
      folder: runtimeFolder,
      uid,
      matches: named(/^wayland-\d+$/u),
    })
    const [x11] = yield* ownedSockets({
      folder: X11_SOCKET_FOLDER,
      uid,
      matches: named(/^X\d+$/u),
    })
    if (wayland === undefined && x11 === undefined)
      return Option.none<HostDesktopSession>()
    const [bus] = yield* ownedSockets({
      folder: runtimeFolder,
      uid,
      matches: (name) => name === "bus",
    })
    const [hyprland] = yield* ownedSockets({
      folder: path.join(runtimeFolder, "hypr"),
      uid,
      matches: () => true,
      socketInside: HYPRLAND_SOCKET,
    })
    const [sway] = yield* ownedSockets({
      folder: runtimeFolder,
      uid,
      matches: named(/^sway-ipc\..+\.sock$/u),
    })
    const [niri] = yield* ownedSockets({
      folder: runtimeFolder,
      uid,
      matches: named(/^niri\..+\.sock$/u),
    })
    const found: ReadonlyArray<readonly [string, string | undefined]> = [
      ["XDG_RUNTIME_DIR", runtimeFolder],
      ["XDG_SESSION_TYPE", wayland === undefined ? "x11" : "wayland"],
      ["WAYLAND_DISPLAY", wayland?.name],
      ["DISPLAY", x11 === undefined ? undefined : `:${x11.name.slice(1)}`],
      [
        "DBUS_SESSION_BUS_ADDRESS",
        bus === undefined ? undefined : `unix:path=${bus.path}`,
      ],
      ["HYPRLAND_INSTANCE_SIGNATURE", hyprland?.name],
      ["SWAYSOCK", sway?.path],
      ["NIRI_SOCKET", niri?.path],
    ]
    return Option.some({
      variables: Object.fromEntries(
        found.flatMap(([name, value]) =>
          value === undefined ? [] : [[name, value] as const],
        ),
      ),
    })
  })
