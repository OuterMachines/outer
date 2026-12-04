import { Effect, Context as EffectContext, Layer, Schema } from "effect"

export type { RuntimeToolContext } from "@outer/processor"
export type { ToolResult } from "@outer/tools/shared"
export { toolText } from "@outer/tools/shared"

import type { RuntimeToolIpcFileStoreDependencies } from "@outer/processor"
import { stageIpcAttachment } from "@outer/tools/shared"

import { RunnerHostBridgeService } from "./host-bridge.js"

const RuntimeToolPayloadSchema = Schema.Record(Schema.String, Schema.Unknown)
type RuntimeToolPayload = Schema.Schema.Type<typeof RuntimeToolPayloadSchema>

type WriteJsonFile = NonNullable<
  RuntimeToolIpcFileStoreDependencies["writeJsonFile"]
>

type StageAttachment = NonNullable<
  RuntimeToolIpcFileStoreDependencies["stageAttachment"]
>

function createSyntheticFilename(prefix: string): string {
  return `${Date.now()}-${prefix}-${Math.random().toString(36).slice(2, 8)}.json`
}

function optionalString(value: RuntimeToolPayload[string]): string | undefined {
  return Schema.is(Schema.String)(value) ? value : undefined
}

function resolveSourceSpace(payload: RuntimeToolPayload): string {
  const explicitSourceSpace = optionalString(payload.sourceSpace)?.trim()
  const compatibilitySpaceSlug = optionalString(payload.spaceSlug)?.trim()
  const sourceSpace = explicitSourceSpace || compatibilitySpaceSlug || ""

  if (!sourceSpace) {
    throw new Error("Runner host bridge payload is missing sourceSpace.")
  }

  return sourceSpace
}

async function stageExchangeAttachment(input: {
  ipcDir: string
  sourcePath: string
}): Promise<{
  relativePath: string
  fileName: string
}> {
  return await stageIpcAttachment(input)
}

interface RunnerIpcFileStoreApi {
  readonly writeJsonFile: WriteJsonFile
  readonly stageAttachment: StageAttachment
}

export class RunnerIpcFileStoreService extends EffectContext.Service<
  RunnerIpcFileStoreService,
  RunnerIpcFileStoreApi
>()("@outer/invocation-runtime/RunnerIpcFileStoreService") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const hostBridge = yield* RunnerHostBridgeService

      const writeJsonFile: WriteJsonFile = async (_dir, data) => {
        const payload = Schema.decodeUnknownSync(RuntimeToolPayloadSchema)(data)
        const payloadType = optionalString(payload.type)

        if (!payloadType) {
          throw new Error("Runner host bridge payload is missing type.")
        }

        const sourceSpace = resolveSourceSpace(payload)
        await hostBridge.invokeServiceOperation({
          ...payload,
          sourceSpace,
          operationId: optionalString(payload.operationId) ?? payloadType,
        })
        return createSyntheticFilename(payloadType)
      }

      return RunnerIpcFileStoreService.of({
        writeJsonFile,
        stageAttachment: stageExchangeAttachment,
      })
    }),
  )
}
