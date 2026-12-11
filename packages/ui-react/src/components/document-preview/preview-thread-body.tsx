import { styles as s } from "#components/document-preview/document-preview.stylex"
import { ConversationScrollerContext } from "#components/space-thread-pane/conversation-scroller-context"
import {
  holdsWindowedTranscript,
  transcriptFindEngine,
} from "#components/transcript/transcript"
import { offerFindRegion } from "#internal/find-in-page"
import * as stylex from "@stylexjs/stylex"
import { useState, type ReactNode } from "react"

const PREVIEW_THREAD_FIND_INSET_TOP = 8

const ignoreMove = () => undefined

export function PreviewThreadBody({
  title,
  children,
}: {
  readonly title: string
  readonly children: ReactNode
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const offerFind = (marker: HTMLSpanElement | null) => {
    const thread = scroller?.parentElement ?? null
    return marker === null || scroller === null || thread === null
      ? undefined
      : offerFindRegion(thread, {
          anchor: scroller,
          kind: "conversation",
          label: `Find in ${title}`,
          insetTop: PREVIEW_THREAD_FIND_INSET_TOP,
          more: false,
          engine: transcriptFindEngine(scroller),
          available: () => holdsWindowedTranscript(scroller),
          onMove: ignoreMove,
        })
  }
  return (
    <div ref={setScroller} {...stylex.props(s.threadBody)}>
      <span ref={offerFind} hidden />
      <div {...stylex.props(s.threadReading)}>
        <ConversationScrollerContext value={scroller}>
          {children}
        </ConversationScrollerContext>
      </div>
    </div>
  )
}
