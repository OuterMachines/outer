import { prefersReducedMotion } from "#components/space-thread-pane/conversation-motion"

export const SECTION_MOTION = "data-settings-panel-motion"
export const SECTION_LABEL = "data-settings-panel-section"
export const SECTION_HOLDS = "data-settings-panel-holds"

const EASING = "cubic-bezier(0.16, 1, 0.3, 1)"
const DURATION = 360
const FADE_INTO_HEADING = "cubic-bezier(0.4, 0, 1, 1)"

type Placed = {
  readonly element: HTMLElement
  readonly top: number
  readonly left: number
  readonly width: number
  readonly height: number
  readonly shiftX: number
  readonly shiftY: number
}

const itemKey = (id: string) => `item:${id}`

export const sectionMotionKeys = {
  heading: (label: string) => `heading:${label}`,
  hint: (label: string) => `hint:${label}`,
  item: itemKey,
}

const place = (list: HTMLElement) => {
  const origin = list.getBoundingClientRect()
  return new Map(
    Array.from(
      list.querySelectorAll<HTMLElement>(`[${SECTION_MOTION}]`),
      (element) => {
        const bounds = element.getBoundingClientRect()
        const shift = new DOMMatrixReadOnly(getComputedStyle(element).transform)
        const placed: Placed = {
          element,
          top: bounds.top - origin.top - shift.m42,
          left: bounds.left - origin.left - shift.m41,
          width: bounds.width,
          height: bounds.height,
          shiftX: shift.m41,
          shiftY: shift.m42,
        }
        return [element.getAttribute(SECTION_MOTION) ?? "", placed] as const
      },
    ),
  )
}

const membership = (list: HTMLElement) => {
  const sections = Array.from(
    list.querySelectorAll<HTMLElement>(`[${SECTION_LABEL}]`),
    (section) => ({
      label: section.getAttribute(SECTION_LABEL) ?? "",
      items: (section.getAttribute(SECTION_HOLDS) ?? "")
        .split(" ")
        .filter((id) => id !== ""),
    }),
  )
  return {
    signature: JSON.stringify(sections),
    sectionOf: new Map(
      sections.flatMap((section) =>
        section.items.map((id) => [itemKey(id), section.label] as const),
      ),
    ),
  }
}

const ghostOf = (list: HTMLElement, placed: Placed, above: boolean) => {
  const ghost = placed.element.cloneNode(true)
  if (!(ghost instanceof HTMLElement)) return undefined
  ghost.removeAttribute(SECTION_MOTION)
  ghost.inert = true
  ghost.setAttribute("aria-hidden", "true")
  Object.assign(ghost.style, {
    position: "absolute",
    top: `${placed.top}px`,
    left: `${placed.left}px`,
    width: `${placed.width}px`,
    height: `${placed.height}px`,
    margin: "0",
    pointerEvents: "none",
  })
  if (above) list.append(ghost)
  else list.prepend(ghost)
  return ghost
}

export const observeSectionMoves =
  (travelling: ReadonlyArray<string>) => (list: HTMLElement | null) => {
    if (list === null) return undefined
    let placed = place(list)
    let members = membership(list)
    const moving = new Map<string, Animation>()
    const leaving = new Set<Animation>()
    const lifted = new WeakMap<HTMLElement, ReadonlyArray<string>>()
    const land = (element: HTMLElement) => {
      element.classList.remove(...(lifted.get(element) ?? []))
      lifted.delete(element)
    }
    const lift = (element: HTMLElement) => {
      const added = travelling.filter(
        (name) => !element.classList.contains(name),
      )
      element.classList.add(...added)
      lifted.set(element, added)
    }
    const animate = (
      key: string,
      placed: Placed,
      keyframes: Keyframe[],
      across: boolean,
    ) => {
      const animation = placed.element.animate(keyframes, {
        duration: DURATION,
        easing: EASING,
      })
      moving.set(key, animation)
      land(placed.element)
      if (across) lift(placed.element)
      const finish = () => {
        if (moving.get(key) !== animation) return
        moving.delete(key)
        land(placed.element)
      }
      animation.onfinish = finish
      animation.oncancel = finish
    }
    const settle = () => {
      const before = placed
      const beforeMembers = members
      placed = place(list)
      members = membership(list)
      if (
        members.signature === beforeMembers.signature ||
        prefersReducedMotion() ||
        list.closest("[inert]") !== null
      )
        return
      const headingOf = (
        positions: ReadonlyMap<string, Placed>,
        section: string | undefined,
      ) =>
        section === undefined
          ? undefined
          : positions.get(sectionMotionKeys.heading(section))
      for (const [key, after] of placed) {
        const previous = before.get(key)
        const section = members.sectionOf.get(key)
        const origin =
          previous === undefined
            ? headingOf(before, beforeMembers.sectionOf.get(key))
            : undefined
        if (previous !== undefined) {
          const same = previous.element === after.element
          const x = previous.left + (same ? after.shiftX : 0) - after.left
          const y = previous.top + (same ? after.shiftY : 0) - after.top
          moving.get(key)?.cancel()
          if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) continue
          animate(
            key,
            after,
            [{ transform: `translate(${x}px, ${y}px)` }, { transform: "none" }],
            section !== beforeMembers.sectionOf.get(key),
          )
        } else if (
          origin !== undefined &&
          section !== beforeMembers.sectionOf.get(key)
        ) {
          animate(
            key,
            after,
            [
              {
                transform: `translateY(${origin.top - after.top}px) scale(0.96)`,
                opacity: 0,
              },
              { transform: "none", opacity: 1 },
            ],
            true,
          )
        } else {
          animate(
            key,
            after,
            [
              { transform: "translateY(-4px)", opacity: 0 },
              { transform: "none", opacity: 1 },
            ],
            false,
          )
        }
      }
      for (const [key, previous] of before) {
        if (placed.has(key)) continue
        moving.get(key)?.cancel()
        moving.delete(key)
        const target = headingOf(placed, members.sectionOf.get(key))
        const ghost = ghostOf(list, previous, target !== undefined)
        if (ghost === undefined) continue
        if (target !== undefined) ghost.classList.add(...travelling)
        const duration = target === undefined ? 160 : DURATION
        const travel = ghost.animate(
          [
            { transform: "none" },
            {
              transform:
                target === undefined
                  ? "scale(0.98)"
                  : `translateY(${target.top - previous.top}px) scale(0.92)`,
            },
          ],
          { duration, easing: EASING },
        )
        const fade = ghost.animate([{ opacity: 1 }, { opacity: 0 }], {
          duration,
          easing: target === undefined ? "ease-out" : FADE_INTO_HEADING,
        })
        leaving.add(travel)
        leaving.add(fade)
        const finish = () => {
          leaving.delete(travel)
          leaving.delete(fade)
          ghost.remove()
        }
        travel.onfinish = finish
        travel.oncancel = finish
      }
    }
    const mutations = new MutationObserver(settle)
    mutations.observe(list, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [SECTION_HOLDS],
    })
    const resizes = new ResizeObserver(() => {
      placed = place(list)
    })
    resizes.observe(list)
    return () => {
      mutations.disconnect()
      resizes.disconnect()
      for (const animation of moving.values()) animation.cancel()
      for (const animation of leaving) animation.cancel()
    }
  }
