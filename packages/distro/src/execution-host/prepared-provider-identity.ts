import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { Effect, Schema } from "effect"

export function preparedProviderArtifactContentAddress(
  fingerprint: string | undefined,
) {
  return Schema.decodeUnknownEffect(Schema.String)(fingerprint).pipe(
    Effect.flatMap((value) =>
      Schema.decodeUnknownEffect(GatewayContentAddressSchema)(
        value.startsWith("sha256:") ? value : `sha256:${value}`,
      ),
    ),
  )
}
