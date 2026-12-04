import { prefersReducedMotion } from "#components/space-thread-pane/conversation-motion"
import { Duration, Effect, Fiber } from "effect"

const OPEN_MS = 200
const CLOSE_MS = 140
const FADE_MS = 120
const CLOSE_GRACE_MS = 100
const IMAGE_WAIT_MS = 150
const VIDEO_WAIT_MS = 300
const OPEN_EASING = "cubic-bezier(0.2, 0, 0, 1)"
const CLOSE_EASING = "cubic-bezier(0.4, 0, 0.2, 1)"
const RESTING_TRANSFORM = "translate(0px, 0px) scale(1, 1)"
const REDUCED_TRANSFORM = "translate(0px, 0px) scale(0.96, 0.96)"
const RESTING_CLIP = "inset(0px 0px 0px 0px round 8px 8px 8px 8px)"
const CORNER_TOLERANCE_PX = 2

const MEDIA_SELECTOR = "[data-outer-media-kind]"
const THUMBNAIL_SELECTOR = "[data-outer-media-src]"
const GROUP_SELECTOR = "[data-outer-media-group]"
const STAGE_SELECTOR = "[data-outer-lightbox-stage]"
const SURROUND_SELECTOR =
  "[data-outer-lightbox-backdrop], [data-outer-lightbox-chrome]"

interface Box {
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

interface Thumbnail {
  readonly frame: HTMLElement
  readonly content: HTMLElement
  readonly box: Box
  readonly cover: boolean
  readonly radii: ReadonlyArray<number>
}

export interface LightboxMotion {
  readonly isClosing: () => boolean
  readonly show: (src: string) => void
  readonly close: (src: string, done: () => void) => void
  readonly release: () => void
}

const stageMedia = (scrim: HTMLElement) =>
  scrim.querySelector<HTMLImageElement | HTMLVideoElement>(MEDIA_SELECTOR)

const centerX = (box: Box) => box.left + box.width / 2
const centerY = (box: Box) => box.top + box.height / 2

const fitted = (box: Box, ratio: number, mode: "contain" | "cover"): Box => {
  const heightLed = (mode === "contain") === box.width / box.height > ratio
  const width = heightLed ? box.height * ratio : box.width
  const height = width / ratio
  return {
    left: centerX(box) - width / 2,
    top: centerY(box) - height / 2,
    width,
    height,
  }
}

const contentBox = (element: HTMLElement): Box => {
  const rect = element.getBoundingClientRect()
  const style = getComputedStyle(element)
  const left = parseFloat(style.borderLeftWidth) || 0
  const right = parseFloat(style.borderRightWidth) || 0
  const top = parseFloat(style.borderTopWidth) || 0
  const bottom = parseFloat(style.borderBottomWidth) || 0
  return {
    left: rect.left + left,
    top: rect.top + top,
    width: rect.width - left - right,
    height: rect.height - top - bottom,
  }
}

const layoutBox = (media: HTMLElement): Box => {
  const rect = media.getBoundingClientRect()
  const zoom = parseFloat(getComputedStyle(media).scale) || 1
  const width = rect.width / zoom
  const height = rect.height / zoom
  return {
    left: rect.left + (rect.width - width) / 2,
    top: rect.top + (rect.height - height) / 2,
    width,
    height,
  }
}

const mediaRatio = (
  media: HTMLImageElement | HTMLVideoElement,
  box: Box,
): number | undefined => {
  if (media instanceof HTMLVideoElement)
    return media.videoWidth > 0 &&
      media.videoHeight > 0 &&
      media.hasAttribute("width")
      ? media.videoWidth / media.videoHeight
      : undefined
  if (media.naturalWidth > 0 && media.naturalHeight > 0)
    return media.naturalWidth / media.naturalHeight
  return media.complete && box.width > 0 && box.height > 0
    ? box.width / box.height
    : undefined
}

const cornerRadii = (
  content: HTMLElement,
  frame: HTMLElement,
): ReadonlyArray<number> => {
  const box = content.getBoundingClientRect()
  const near = (a: number, b: number) => Math.abs(a - b) <= CORNER_TOLERANCE_PX
  const group = frame.closest<HTMLElement>(GROUP_SELECTOR)
  const layers = group ? [content, frame, group] : [content, frame]
  const radiusOf = (corner: (rect: DOMRect) => boolean, value: string) =>
    Math.max(
      ...layers.map((layer) =>
        corner(layer.getBoundingClientRect())
          ? parseFloat(getComputedStyle(layer).getPropertyValue(value)) || 0
          : 0,
      ),
    )
  return [
    radiusOf(
      (rect) => near(rect.left, box.left) && near(rect.top, box.top),
      "border-top-left-radius",
    ),
    radiusOf(
      (rect) => near(rect.right, box.right) && near(rect.top, box.top),
      "border-top-right-radius",
    ),
    radiusOf(
      (rect) => near(rect.right, box.right) && near(rect.bottom, box.bottom),
      "border-bottom-right-radius",
    ),
    radiusOf(
      (rect) => near(rect.left, box.left) && near(rect.bottom, box.bottom),
      "border-bottom-left-radius",
    ),
  ]
}

const describeThumbnail = (found: HTMLElement): Thumbnail => {
  const frame = found.closest("button") ?? found
  const content = frame.querySelector<HTMLElement>("img, video") ?? found
  return {
    frame,
    content,
    box: contentBox(content),
    cover: getComputedStyle(content).objectFit === "cover",
    radii: cornerRadii(content, frame),
  }
}

const isOnScreen = (element: HTMLElement) => {
  const rect = element.getBoundingClientRect()
  const visible = {
    left: Math.max(rect.left, 0),
    top: Math.max(rect.top, 0),
    right: Math.min(rect.right, window.innerWidth),
    bottom: Math.min(rect.bottom, window.innerHeight),
  }
  for (
    let parent = element.parentElement;
    parent !== null;
    parent = parent.parentElement
  ) {
    const style = getComputedStyle(parent)
    if (style.overflowX === "visible" && style.overflowY === "visible") continue
    const clip = parent.getBoundingClientRect()
    visible.left = Math.max(visible.left, clip.left)
    visible.top = Math.max(visible.top, clip.top)
    visible.right = Math.min(visible.right, clip.right)
    visible.bottom = Math.min(visible.bottom, clip.bottom)
  }
  return visible.right - visible.left > 1 && visible.bottom - visible.top > 1
}

const canCollapse = (box: Box, thumbnail: Thumbnail) =>
  box.width > 0 &&
  box.height > 0 &&
  thumbnail.box.width > 1 &&
  thumbnail.box.height > 1

const collapsedFrame = (box: Box, ratio: number, thumbnail: Thumbnail) => {
  const painted = fitted(box, ratio, "contain")
  const target = thumbnail.cover
    ? fitted(thumbnail.box, ratio, "cover")
    : thumbnail.box
  const scaleX = target.width / painted.width
  const scaleY = target.height / painted.height
  const insetX = (box.width - thumbnail.box.width / scaleX) / 2
  const insetY = (box.height - thumbnail.box.height / scaleY) / 2
  const radii = thumbnail.radii
    .map((radius) => `${radius / scaleX}px`)
    .join(" ")
  return {
    transform: `translate(${centerX(target) - centerX(box)}px, ${centerY(target) - centerY(box)}px) scale(${scaleX}, ${scaleY})`,
    clipPath: `inset(${insetY}px ${insetX}px ${insetY}px ${insetX}px round ${radii})`,
  }
}

const videoSized = (video: HTMLVideoElement) =>
  Effect.callback<void>((resume) => {
    if (video.hasAttribute("width")) {
      resume(Effect.void)
      return undefined
    }
    const settle = () => resume(Effect.void)
    const observer = new MutationObserver(settle)
    observer.observe(video, { attributes: true, attributeFilter: ["width"] })
    video.addEventListener("error", settle)
    return Effect.sync(() => {
      observer.disconnect()
      video.removeEventListener("error", settle)
    })
  })

const mediaSettled = (media: HTMLImageElement | HTMLVideoElement) =>
  media instanceof HTMLVideoElement
    ? videoSized(media).pipe(
        Effect.raceFirst(Effect.sleep(Duration.millis(VIDEO_WAIT_MS))),
      )
    : Effect.tryPromise(() => media.decode()).pipe(
        Effect.ignore,
        Effect.raceFirst(Effect.sleep(Duration.millis(IMAGE_WAIT_MS))),
      )

export const startLightboxMotion = ({
  scrim,
  origin,
  src,
}: {
  readonly scrim: HTMLElement
  readonly origin: HTMLElement | undefined
  readonly src: string
}): LightboxMotion => {
  const reduced = prefersReducedMotion()
  const surroundElements = () =>
    Array.from(scrim.querySelectorAll<HTMLElement>(SURROUND_SELECTOR))
  const stage = () => scrim.querySelector<HTMLElement>(STAGE_SELECTOR)
  let surround: ReadonlyArray<Animation> = []
  let mediaAnimation: Animation | undefined
  let hidden: HTMLElement | undefined
  let shownSrc = src
  let started = false
  let closing = false
  let opening: Fiber.Fiber<void> | undefined
  let settling: Fiber.Fiber<void> | undefined

  const hide = (next: HTMLElement | undefined) => {
    if (hidden === next) return
    if (hidden) hidden.style.visibility = ""
    if (next) next.style.visibility = "hidden"
    hidden = next
  }

  const locate = (current: string): Thumbnail | undefined => {
    if (origin === undefined) return undefined
    if (current === src && origin.isConnected) return describeThumbnail(origin)
    const scope: ParentNode | null = origin.isConnected
      ? origin.closest(GROUP_SELECTOR)
      : document
    const found = Array.from(
      scope?.querySelectorAll<HTMLElement>(THUMBNAIL_SELECTOR) ?? [],
    ).find(
      (element) =>
        element.dataset.outerMediaSrc === current && !scrim.contains(element),
    )
    return found ? describeThumbnail(found) : undefined
  }

  const settleStage = () => {
    const element = stage()
    if (element) element.style.overflow = ""
  }

  const animateMedia = (
    media: HTMLElement,
    frames: ReadonlyArray<Keyframe>,
    options: KeyframeAnimationOptions,
  ) => {
    const element = stage()
    if (element) element.style.overflow = "hidden"
    const animation = media.animate([...frames], options)
    mediaAnimation = animation
    return animation
  }

  const begin = () => {
    started = true
    scrim.style.opacity = ""
    surround = surroundElements().map((element) =>
      element.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: OPEN_MS,
        easing: OPEN_EASING,
      }),
    )
    const media = stageMedia(scrim)
    if (!media) return
    const box = layoutBox(media)
    const ratio = mediaRatio(media, box)
    const thumbnail = locate(shownSrc)
    hide(thumbnail?.frame)
    const animation = animateMedia(
      media,
      thumbnail && ratio !== undefined && canCollapse(box, thumbnail)
        ? [
            collapsedFrame(box, ratio, thumbnail),
            { transform: RESTING_TRANSFORM, clipPath: RESTING_CLIP },
          ]
        : [
            { opacity: 0, transform: REDUCED_TRANSFORM },
            { opacity: 1, transform: RESTING_TRANSFORM },
          ],
      { duration: OPEN_MS, easing: OPEN_EASING },
    )
    animation.onfinish = settleStage
  }

  const fadeSurroundOut = (duration: number) => {
    const elements = reduced ? [scrim] : surroundElements()
    const frames = elements.map((element) => [
      { opacity: getComputedStyle(element).opacity },
      { opacity: 0 },
    ])
    surround.forEach((animation) => animation.cancel())
    surround = elements.map((element, index) =>
      element.animate(frames[index] ?? [], {
        duration,
        easing: CLOSE_EASING,
        fill: "both",
      }),
    )
    return surround
  }

  const shrinkMedia = (
    media: HTMLImageElement | HTMLVideoElement,
    current: string,
  ) => {
    const style = getComputedStyle(media)
    const from = {
      opacity: style.opacity,
      scale: style.scale === "none" ? "1" : style.scale,
      transform:
        style.transform === "none" ? RESTING_TRANSFORM : style.transform,
      clipPath: style.clipPath === "none" ? RESTING_CLIP : style.clipPath,
    }
    mediaAnimation?.cancel()
    const box = layoutBox(media)
    const ratio = mediaRatio(media, box)
    const thumbnail = locate(current)
    const target =
      thumbnail &&
      ratio !== undefined &&
      canCollapse(box, thumbnail) &&
      isOnScreen(thumbnail.content)
        ? thumbnail
        : undefined
    hide(target?.frame)
    return animateMedia(
      media,
      [
        from,
        target && ratio !== undefined
          ? { opacity: 1, scale: "1", ...collapsedFrame(box, ratio, target) }
          : {
              opacity: 0,
              scale: "1",
              transform: REDUCED_TRANSFORM,
              clipPath: RESTING_CLIP,
            },
      ],
      { duration: CLOSE_MS, easing: CLOSE_EASING, fill: "both" },
    )
  }

  const settleThen = (
    animations: ReadonlyArray<Animation>,
    duration: number,
    done: () => void,
  ) => {
    settling = Effect.runFork(
      Effect.all(
        animations.map((animation) =>
          Effect.tryPromise(() => animation.finished).pipe(Effect.ignore),
        ),
        { concurrency: "unbounded", discard: true },
      ).pipe(
        Effect.raceFirst(
          Effect.sleep(Duration.millis(duration + CLOSE_GRACE_MS)),
        ),
        Effect.andThen(Effect.sync(done)),
      ),
    )
  }

  if (reduced) {
    started = true
    surround = [
      scrim.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: FADE_MS,
        easing: "ease-out",
      }),
    ]
  } else {
    const media = stageMedia(scrim)
    if (media) {
      scrim.style.opacity = "0"
      opening = Effect.runFork(
        mediaSettled(media).pipe(Effect.andThen(Effect.sync(begin))),
      )
    } else {
      begin()
    }
  }

  return {
    isClosing: () => closing,
    show: (current) => {
      shownSrc = current
      if (reduced || !started) return
      mediaAnimation?.cancel()
      mediaAnimation = undefined
      settleStage()
      hide(locate(current)?.frame)
    },
    close: (current, done) => {
      if (closing) return
      closing = true
      if (opening) Effect.runFork(Fiber.interrupt(opening))
      if (!started) {
        done()
        return
      }
      if (reduced) {
        settleThen(fadeSurroundOut(FADE_MS), FADE_MS, done)
        return
      }
      const outgoing = fadeSurroundOut(CLOSE_MS)
      const media = stageMedia(scrim)
      settleThen(
        media ? [...outgoing, shrinkMedia(media, current)] : outgoing,
        CLOSE_MS,
        done,
      )
    },
    release: () => {
      if (opening) Effect.runFork(Fiber.interrupt(opening))
      if (settling) Effect.runFork(Fiber.interrupt(settling))
      surround.forEach((animation) => animation.cancel())
      mediaAnimation?.cancel()
      hide(undefined)
    },
  }
}
