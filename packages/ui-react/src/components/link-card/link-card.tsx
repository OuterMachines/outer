import { styles as s0 } from "#components/link-card/link-card.stylex"
import { Button } from "#components/button/button"
import { IconButton } from "#components/icon-button/icon-button"
import {
  type PointerMenuItem,
  PointerMenu,
} from "#components/popup-menu/popup-menu"
import { rememberDecodedMediaImage } from "#internal/media-preload-cache"
import * as stylex from "@stylexjs/stylex"
import {
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useRef,
  useState,
} from "react"

export type LinkCardAction =
  | {
      readonly kind: "open"
      readonly onOpen: (origin?: HTMLElement) => void
      readonly opening?: boolean | undefined
      readonly onOpenExternal?: (() => void) | undefined
      readonly externalLabel?: string | undefined
      readonly openingExternal?: boolean | undefined
    }
  | {
      readonly kind: "copy"
      readonly onCopy: () => void
      readonly copied?: boolean | undefined
    }

export interface LinkCardProps {
  readonly title: string
  readonly address: string
  readonly image?: string | undefined
  readonly icon?: string | undefined
  readonly closed?: boolean | undefined
  readonly note?: string | undefined
  readonly action?: LinkCardAction | undefined
  readonly menu?: ReadonlyArray<PointerMenuItem> | undefined
}

function LinkGlobe() {
  return (
    <svg
      {...stylex.props(s0.globe)}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18" />
      <path d="M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
    </svg>
  )
}

function LinkSiteIcon({ icon }: { readonly icon: string | undefined }) {
  const [failed, setFailed] = useState<string | undefined>(undefined)
  if (icon === undefined || failed === icon) return <LinkGlobe />
  return (
    <img
      {...stylex.props(s0.siteIcon)}
      src={icon}
      alt=""
      decoding="async"
      onError={() => setFailed(icon)}
    />
  )
}

function LinkCardButton({
  action,
  cardRef,
}: {
  readonly action: LinkCardAction
  readonly cardRef: RefObject<HTMLDivElement | null>
}) {
  return action.kind === "open" ? (
    <>
      <Button
        variant="outline"
        onPress={() => action.onOpen(cardRef.current ?? undefined)}
        loading={action.opening === true}
        loadingLabel="Opening"
      >
        Open
      </Button>
      {action.onOpenExternal === undefined ? null : (
        <IconButton
          icon="external"
          label={action.externalLabel ?? "Open in external browser"}
          native
          size="compact"
          disabled={action.openingExternal === true}
          onPress={action.onOpenExternal}
        />
      )}
    </>
  ) : (
    <Button variant="outline" onPress={action.onCopy}>
      {action.copied === true ? "Copied" : "Copy"}
    </Button>
  )
}

const DOUBLE_CLICK_WAIT_MS = 300

const CONTROLS = "button, a, input, textarea, select"

const selectedText = () => window.getSelection()?.toString() ?? ""

const stopWaiting = (
  timer: RefObject<ReturnType<typeof setTimeout> | undefined>,
) => {
  clearTimeout(timer.current)
  timer.current = undefined
}

function useCardOpening(
  onOpen: ((origin?: HTMLElement) => void) | undefined,
  cardRef: RefObject<HTMLDivElement | null>,
) {
  const textElement = useRef<HTMLDivElement | null>(null)
  const selectionAtPress = useRef("")
  const waitingForDoubleClick = useRef<ReturnType<typeof setTimeout>>(undefined)
  const text = useCallback((element: HTMLDivElement | null) => {
    textElement.current = element
    return () => {
      textElement.current = null
      stopWaiting(waitingForDoubleClick)
    }
  }, [])
  if (onOpen === undefined)
    return { text, pointerDown: undefined, click: undefined }
  const pressSelectedText = (selectedBefore: string) => {
    const selected = selectedText()
    return selected !== "" && selected !== selectedBefore
  }
  return {
    text,
    pointerDown: (event: PointerEvent<HTMLDivElement>) => {
      if (event.isPrimary) selectionAtPress.current = selectedText()
    },
    click: (event: MouseEvent<HTMLDivElement>) => {
      stopWaiting(waitingForDoubleClick)
      if (event.defaultPrevented || event.button !== 0 || event.detail > 1)
        return
      const target = event.target
      if (!(target instanceof Node)) return
      if (target instanceof Element && target.closest(CONTROLS) !== null) return
      const selectedBefore = selectionAtPress.current
      if (pressSelectedText(selectedBefore)) return
      const origin = cardRef.current ?? undefined
      if (textElement.current?.contains(target) !== true) {
        onOpen(origin)
        return
      }
      waitingForDoubleClick.current = setTimeout(() => {
        waitingForDoubleClick.current = undefined
        if (!pressSelectedText(selectedBefore)) onOpen(origin)
      }, DOUBLE_CLICK_WAIT_MS)
    },
  }
}

function LinkCardBody({
  title,
  address,
  image,
  icon,
  closed = false,
  note,
  action,
}: Omit<LinkCardProps, "menu">) {
  const cardRef = useRef<HTMLDivElement | null>(null)
  const open = action?.kind === "open" && !closed ? action : undefined
  const busy = open?.opening === true
  const opening = useCardOpening(busy ? undefined : open?.onOpen, cardRef)
  return (
    <div
      ref={cardRef}
      {...stylex.props(
        s0.card,
        open !== undefined && (busy ? s0.cardOpening : s0.cardOpenable),
      )}
      data-link-card={title}
      aria-busy={busy || undefined}
      onPointerDown={opening.pointerDown}
      onClick={opening.click}
    >
      {image === undefined ? null : (
        <div {...stylex.props(s0.picture, closed && s0.pictureClosed)}>
          <img
            {...stylex.props(s0.image)}
            src={image}
            alt=""
            decoding="async"
            onLoad={(event) => {
              const element = event.currentTarget
              rememberDecodedMediaImage(
                image,
                element.naturalWidth || undefined,
                element.naturalHeight || undefined,
              )
            }}
          />
        </div>
      )}
      <div {...stylex.props(s0.footer)}>
        {image === undefined ? (
          <div {...stylex.props(s0.iconBadge, closed && s0.pictureClosed)}>
            <LinkSiteIcon icon={icon} />
          </div>
        ) : null}
        <div {...stylex.props(s0.text)} ref={opening.text}>
          <span {...stylex.props(s0.title)}>{title}</span>
          <span {...stylex.props(s0.address)}>{address}</span>
          {note === undefined ? null : (
            <span {...stylex.props(s0.note)}>{note}</span>
          )}
        </div>
        {action === undefined || closed ? null : (
          <div {...stylex.props(s0.action)}>
            <LinkCardButton action={action} cardRef={cardRef} />
          </div>
        )}
      </div>
    </div>
  )
}

export function LinkCard({ menu: items, ...card }: LinkCardProps) {
  return (
    <PointerMenu
      label="Link actions"
      items={items}
      triggerXstyle={s0.menuTrigger}
    >
      <LinkCardBody {...card} />
    </PointerMenu>
  )
}

export function LinkCards({ children }: { readonly children: ReactNode }) {
  return <div {...stylex.props(s0.list)}>{children}</div>
}
