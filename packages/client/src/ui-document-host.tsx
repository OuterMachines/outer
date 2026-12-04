import { OuterUiDocument } from "@outer/ui-react"
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"

import {
  type OuterClientUiDocumentHost,
  type OuterClientUiDocumentOccurrence,
  activateOuterClientUiDocumentBinding,
  makeOuterClientUiDocumentBinding,
  readOuterClientUiDocumentBinding,
  releaseOuterClientUiDocumentBinding,
  subscribeOuterClientUiDocumentBinding,
} from "#internal/ui-document-host"

const OuterClientUiDocumentHostContext = createContext<
  OuterClientUiDocumentHost | undefined
>(undefined)

export function OuterClientUiDocumentHostProvider({
  host,
  children,
}: {
  readonly host: OuterClientUiDocumentHost
  readonly children: ReactNode
}) {
  return (
    <OuterClientUiDocumentHostContext value={host}>
      {children}
    </OuterClientUiDocumentHostContext>
  )
}

export function UiDocumentHost({
  occurrence,
  label,
}: {
  readonly occurrence: OuterClientUiDocumentOccurrence
  readonly label: string
}) {
  const host = useContext(OuterClientUiDocumentHostContext)
  if (host === undefined) {
    throw new Error("UiDocumentHost requires its application-owned Host.")
  }
  const binding = useMemo(makeOuterClientUiDocumentBinding, [occurrence])
  const [snapshot, setSnapshot] = useState(() =>
    readOuterClientUiDocumentBinding(binding),
  )
  const releaseRef = useRef<(() => void) | undefined>(undefined)
  const attach = useCallback(
    (container: HTMLElement | null) => {
      releaseRef.current?.()
      releaseRef.current = undefined
      if (container === null) return
      let accepting = true
      const unsubscribe = subscribeOuterClientUiDocumentBinding(binding, () => {
        if (accepting) setSnapshot(readOuterClientUiDocumentBinding(binding))
      })
      setSnapshot(readOuterClientUiDocumentBinding(binding))
      activateOuterClientUiDocumentBinding(host, occurrence, binding)
      releaseRef.current = () => {
        accepting = false
        unsubscribe()
        releaseOuterClientUiDocumentBinding(host, binding)
      }
    },
    [binding, host, occurrence],
  )

  const content =
    snapshot._tag === "pending" ? (
      <p role="status">Loading presentation</p>
    ) : snapshot._tag === "failed" ? (
      <p role="alert">Presentation unavailable</p>
    ) : (
      <OuterUiDocument
        aria-label={label}
        document={snapshot.document}
        target={snapshot.target}
        interactionState={snapshot.interactionState}
        images={snapshot.images}
      />
    )
  return (
    <section
      ref={attach}
      aria-busy={snapshot._tag === "pending" ? "true" : undefined}
      aria-label={label}
      data-outer-ui-document-host={snapshot._tag}
    >
      {content}
    </section>
  )
}
