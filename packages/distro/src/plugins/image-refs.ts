import {
  type GatewayRecord,
  GatewayRecordSchema,
  type GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { Option, Schema } from "effect"

const decodeRecord = Schema.decodeUnknownOption(GatewayRecordSchema)
const decodeText = Schema.decodeUnknownOption(
  Schema.Trim.check(Schema.isMinLength(1)),
)

function recordOf(value: GatewayUnknownValue): GatewayRecord {
  return Option.getOrElse(decodeRecord(value), () => ({}))
}

function textOf(value: GatewayUnknownValue): string | null {
  return Option.getOrNull(decodeText(value))
}

function pluginImageRef(input: {
  readonly image: string | null
  readonly sourceMetadata: GatewayRecord
}): string | null {
  return (
    textOf(input.sourceMetadata.image) ??
    textOf(input.sourceMetadata.marketplaceImage) ??
    input.image
  )
}

export function pluginModuleImageRef(input: {
  readonly image?: GatewayUnknownValue
  readonly icon?: GatewayUnknownValue
  readonly pluginJson?: GatewayUnknownValue
  readonly sourceMetadata?: GatewayUnknownValue
}): string | null {
  const pluginJson = recordOf(input.pluginJson)
  const assets = recordOf(pluginJson.assets)
  return pluginImageRef({
    image:
      textOf(input.image) ??
      textOf(input.icon) ??
      textOf(pluginJson.image) ??
      textOf(pluginJson.icon) ??
      textOf(assets.image) ??
      textOf(assets.icon),
    sourceMetadata: recordOf(input.sourceMetadata),
  })
}
