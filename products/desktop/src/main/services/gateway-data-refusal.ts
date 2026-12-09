import { Data, Option, Predicate, Schema } from "effect"

const GATEWAY_DATA_REFUSED_CODE = "public_gateway_data_refused"

const GatewayStartFailureOutput = Schema.fromJsonString(
  Schema.Struct({
    status: Schema.Literal("failed"),
    code: Schema.String,
    message: Schema.String,
    gatewayMessage: Schema.optional(Schema.String),
  }),
)

export class DesktopGatewayDataRefused extends Data.TaggedError(
  "DesktopGatewayDataRefused",
)<{ readonly message: string }> {}

export const gatewayDataRefusalFromOutput = (
  stdout: string,
): Option.Option<DesktopGatewayDataRefused> =>
  Schema.decodeUnknownOption(GatewayStartFailureOutput)(stdout.trim()).pipe(
    Option.filter((failure) => failure.code === GATEWAY_DATA_REFUSED_CODE),
    Option.map(
      (failure) =>
        new DesktopGatewayDataRefused({
          message: failure.gatewayMessage ?? failure.message,
        }),
    ),
  )

export const findGatewayDataRefusal = (
  error: unknown,
): Option.Option<DesktopGatewayDataRefused> =>
  error instanceof DesktopGatewayDataRefused
    ? Option.some(error)
    : Predicate.hasProperty(error, "cause")
      ? findGatewayDataRefusal(error.cause)
      : Option.none()
