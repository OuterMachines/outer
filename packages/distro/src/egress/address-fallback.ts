import type { ClientRequest } from "node:http"
import type { ExecutionDestinationDecision } from "@outer/gate/contracts/execution-egress"
import { Schema } from "effect"

const maximumAttempts = 4

export function connectionAddresses(decision: ExecutionDestinationDecision) {
  const addresses = decision.destination.resolvedAddresses
  const first = addresses[0]
  if (decision.decision !== "allow" || !first) return []
  const preferred = new Set<string>()
  const alternate = new Set<string>()
  for (const entry of addresses) {
    const group = entry.family === first.family ? preferred : alternate
    if (group.size < maximumAttempts) group.add(entry.address)
  }
  const result: string[] = []
  const other = alternate.values()
  for (const address of preferred) {
    result.push(address)
    const next = other.next()
    if (!next.done) result.push(next.value)
  }
  return [...result, ...other].slice(0, maximumAttempts)
}

const connectionFailed = Schema.is(
  Schema.Struct({
    code: Schema.Literals([
      "ECONNREFUSED",
      "EADDRNOTAVAIL",
      "EAFNOSUPPORT",
      "EHOSTDOWN",
      "EHOSTUNREACH",
      "ENETDOWN",
      "ENETUNREACH",
      "ETIMEDOUT",
    ]),
  }),
)

type Attempt = {
  readonly address: string
  readonly timeoutMilliseconds: number
  readonly watch: (
    request: ClientRequest,
    onError: (cause: Error) => void,
  ) => void
}

export function requestAddresses<A>(
  input: {
    readonly decision: ExecutionDestinationDecision
    readonly timeoutMilliseconds: number
    readonly signal?: AbortSignal | null | undefined
  },
  start: (
    attempt: Attempt,
    resolve: (response: A) => void,
    reject: (cause: unknown) => void,
  ) => void,
) {
  const addresses = connectionAddresses(input.decision)
  const expiresAt = Date.now() + input.timeoutMilliseconds
  const dial = (index: number): Promise<A> =>
    new Promise<A>((resolve, reject) => {
      const address = addresses[index]
      if (!address)
        throw new Error("Authorized destination resolved no address.")
      const timeoutMilliseconds = expiresAt - Date.now()
      const watch: Attempt["watch"] = (request, onError) => {
        let connecting = true
        let abandoned = false
        const retry = () => {
          if (
            !connecting ||
            index + 1 >= addresses.length ||
            input.signal?.aborted ||
            Date.now() >= expiresAt
          )
            return false
          abandoned = true
          stop()
          request.destroy()
          resolve(dial(index + 1))
          return true
        }
        const timer =
          index + 1 < addresses.length
            ? setTimeout(retry, Math.min(1500, timeoutMilliseconds / 2))
            : undefined
        function stop() {
          connecting = false
          clearTimeout(timer)
        }
        request.once("close", stop)
        request.once("socket", (socket) => {
          if (!socket.connecting && socket.remoteAddress) stop()
          else socket.once("connect", stop)
        })
        request.on("error", (cause) => {
          if (abandoned || (connectionFailed(cause) && retry())) return
          stop()
          onError(cause)
        })
      }
      start({ address, timeoutMilliseconds, watch }, resolve, reject)
    })
  return dial(0)
}
