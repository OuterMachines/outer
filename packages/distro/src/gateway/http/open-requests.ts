import { Effect } from "effect"

type OpenGatewayRequest = {
  readonly requestId: string
  readonly method: string
  readonly path: string
  readonly startedAt: number
}

const openRequests = new Set<OpenGatewayRequest>()

export const heldAsOpenGatewayRequest =
  (request: OpenGatewayRequest) =>
  <A, E, R>(answer: Effect.Effect<A, E, R>) =>
    Effect.suspend(() => {
      openRequests.add(request)
      return answer.pipe(
        Effect.ensuring(Effect.sync(() => openRequests.delete(request))),
      )
    })

export const openGatewayRequests = Effect.sync(() => {
  const now = Date.now()
  return [...openRequests].map((request) => ({
    requestId: request.requestId,
    method: request.method,
    path: request.path,
    openForMs: now - request.startedAt,
  }))
})
