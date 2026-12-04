import { Effect } from "effect"
import type { DistributionRunnerRpcHandlerContext } from "#outer/task/invocation/runtime/runner-rpc-context"

type ProcessorHostCrossingContext = Pick<
  DistributionRunnerRpcHandlerContext,
  "live" | "invokedProcessorCallableRef"
>

export function assertProcessorHostBridgeIsStaged(input: {
  readonly context: ProcessorHostCrossingContext
  readonly route: "direct_tool" | "mcp" | "service_operation"
}) {
  if (!input.context.live) return Effect.void
  if (input.context.invokedProcessorCallableRef) return Effect.void
  return Effect.fail(
    new Error(
      `Processor ${input.route} dispatch is a direct-RPC bypass; invoke an admitted callable through host.callable.invoke first.`,
    ),
  )
}

export function contextWithInvokedProcessorCallable(input: {
  readonly context: DistributionRunnerRpcHandlerContext
  readonly callableRef: string
}): DistributionRunnerRpcHandlerContext {
  if (!input.context.live) return input.context
  return { ...input.context, invokedProcessorCallableRef: input.callableRef }
}
