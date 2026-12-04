import { installedDesktopShellBridge } from "#internal/desktop-shell-bridge"
import { Effect, Option } from "effect"

const mediaUnder = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return Option.none()
  const element = target.closest<HTMLElement>("[data-outer-media-kind]")
  const kind = element?.dataset.outerMediaKind
  const src = element?.dataset.outerMediaSrc
  if ((kind !== "image" && kind !== "video") || !src) return Option.none()
  return Option.some({
    kind,
    src,
    name: element?.dataset.outerMediaName?.trim() || kind,
  } as const)
}

const openMenu = (media: {
  readonly kind: "image" | "video"
  readonly src: string
  readonly name: string
}) =>
  Effect.tryPromise(async () => {
    const response = await fetch(media.src)
    const blob = await response.blob()
    await installedDesktopShellBridge()?.openMediaMenu({
      kind: media.kind,
      name: media.name,
      mediaType: blob.type,
      bytes: new Uint8Array(await blob.arrayBuffer()),
    })
  }).pipe(Effect.ignore)

export const installDesktopMediaMenu = Effect.acquireRelease(
  Effect.sync(() => {
    const listener = (event: MouseEvent) => {
      const media = mediaUnder(event.target)
      if (Option.isNone(media) || installedDesktopShellBridge() === undefined)
        return
      event.preventDefault()
      Effect.runFork(openMenu(media.value))
    }
    document.addEventListener("contextmenu", listener)
    return listener
  }),
  (listener) =>
    Effect.sync(() => document.removeEventListener("contextmenu", listener)),
)
