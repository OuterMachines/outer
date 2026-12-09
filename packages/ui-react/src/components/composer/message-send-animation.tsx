import {
  createContext,
  useContext,
  useMemo,
  useRef,
  type ReactNode,
} from "react"

type SendOrigin = { readonly x: number; readonly y: number }
type SendAnimation = {
  readonly capture: (body: string, bounds: DOMRect) => void
  readonly take: (body: string) => SendOrigin | undefined
}

const sharedTakeMillis = 250

const SendAnimationContext = createContext<SendAnimation | undefined>(undefined)

export function MessageSendAnimationProvider({
  children,
}: {
  readonly children: ReactNode
}) {
  const requests = useRef<
    Array<{
      readonly body: string
      readonly origin: SendOrigin
      readonly expiresAt: number
    }>
  >([])
  const animation = useMemo<SendAnimation>(
    () => ({
      capture: (body, bounds) => {
        requests.current = [
          ...requests.current
            .filter((request) => request.expiresAt > performance.now())
            .slice(-7),
          {
            body: body.trim(),
            origin: {
              x: bounds.x + bounds.width / 2,
              y: bounds.y + bounds.height / 2,
            },
            expiresAt: performance.now() + 5000,
          },
        ]
      },
      take: (body) => {
        const now = performance.now()
        requests.current = requests.current.filter(
          (request) => request.expiresAt > now,
        )
        const index = requests.current.findIndex(
          (request) => request.body === body.trim(),
        )
        const request = requests.current[index]
        if (request === undefined) return undefined
        requests.current[index] = {
          ...request,
          expiresAt: Math.min(request.expiresAt, now + sharedTakeMillis),
        }
        return request.origin
      },
    }),
    [],
  )
  return (
    <SendAnimationContext value={animation}>{children}</SendAnimationContext>
  )
}

export const useMessageSendAnimation = () => useContext(SendAnimationContext)
