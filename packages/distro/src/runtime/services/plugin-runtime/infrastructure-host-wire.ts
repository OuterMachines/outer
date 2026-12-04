import {
  type InfrastructureHostConnection,
  type InfrastructureHostGatewayUpdate,
  InfrastructureHostGatewayUpdateStep,
  InfrastructureHostId,
  type InfrastructureHostNetworkRead,
  type InfrastructureHostNetworkSetup,
  InfrastructureHostSize,
  InfrastructureHostSpec,
} from "@outer/fleet-computer-provider"
import { Redacted, Schema } from "effect"

const ExecKeyWireSchema = Schema.Struct({
  privateKey: Schema.String,
  publicKey: Schema.String,
})

const NetworkSetupWireSchema = Schema.Struct({
  optionId: Schema.String,
  credential: Schema.NullOr(Schema.String),
  execKey: ExecKeyWireSchema,
})

const NetworkReadWireSchema = Schema.Struct({
  optionId: Schema.String,
  execKey: ExecKeyWireSchema,
})

const GatewayUpdateWireSchema = Schema.Struct({
  requestId: Schema.String,
  execKey: ExecKeyWireSchema,
  step: InfrastructureHostGatewayUpdateStep,
})

const HostRequestFields = {
  hostId: InfrastructureHostId,
  requestId: Schema.String,
}

export const InfrastructureHostCallSchema = Schema.Union([
  Schema.Struct({ method: Schema.Literal("capabilities") }),
  Schema.Struct({
    method: Schema.Literal("connect"),
    credential: Schema.NullOr(Schema.String),
    stateRoot: Schema.String,
  }),
  Schema.Struct({
    method: Schema.Literal("provisionHost"),
    spec: InfrastructureHostSpec,
    network: NetworkSetupWireSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("networkStatus"),
    hostId: InfrastructureHostId,
    network: NetworkReadWireSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("getHost"),
    hostId: InfrastructureHostId,
  }),
  Schema.Struct({
    method: Schema.Literal("listHosts"),
    labels: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  }),
  Schema.Struct({ method: Schema.Literal("startHost"), ...HostRequestFields }),
  Schema.Struct({ method: Schema.Literal("stopHost"), ...HostRequestFields }),
  Schema.Struct({
    method: Schema.Literal("destroyHost"),
    ...HostRequestFields,
  }),
  Schema.Struct({
    method: Schema.Literal("reimageHost"),
    ...HostRequestFields,
    patch: Schema.Struct({
      imageRef: Schema.optional(Schema.String),
      size: Schema.optional(InfrastructureHostSize),
    }),
  }),
  Schema.Struct({
    method: Schema.Literal("updateHost"),
    hostId: InfrastructureHostId,
    update: GatewayUpdateWireSchema,
  }),
  Schema.Struct({
    method: Schema.Literal("configureWebhooks"),
    ...HostRequestFields,
    enabled: Schema.Boolean,
  }),
])
export type InfrastructureHostCall = Schema.Schema.Type<
  typeof InfrastructureHostCallSchema
>
export type InfrastructureHostCallWire = Schema.Codec.Encoded<
  typeof InfrastructureHostCallSchema
>

export function networkSetupWire(network: InfrastructureHostNetworkSetup) {
  return {
    optionId: network.optionId,
    credential:
      network.credential === undefined
        ? null
        : Redacted.value(network.credential),
    execKey: {
      privateKey: Redacted.value(network.execKey.privateKey),
      publicKey: network.execKey.publicKey,
    },
  }
}

export function networkReadWire(network: InfrastructureHostNetworkRead) {
  return {
    optionId: network.optionId,
    execKey: {
      privateKey: Redacted.value(network.execKey.privateKey),
      publicKey: network.execKey.publicKey,
    },
  }
}

export function connectionWire(connection: InfrastructureHostConnection) {
  return {
    credential:
      connection.credential === undefined
        ? null
        : Redacted.value(connection.credential),
    stateRoot: connection.stateRoot,
  }
}

export function gatewayUpdateWire(update: InfrastructureHostGatewayUpdate) {
  return {
    requestId: update.requestId,
    execKey: {
      privateKey: Redacted.value(update.execKey.privateKey),
      publicKey: update.execKey.publicKey,
    },
    step: update.step,
  }
}

export type InfrastructureHostSecretMaker = (value: string) => Redacted.Redacted

export function networkSetupOfWire(
  wire: Schema.Schema.Type<typeof NetworkSetupWireSchema>,
  secret: InfrastructureHostSecretMaker = Redacted.make,
): InfrastructureHostNetworkSetup {
  return {
    optionId: wire.optionId,
    credential: wire.credential === null ? undefined : secret(wire.credential),
    execKey: {
      privateKey: secret(wire.execKey.privateKey),
      publicKey: wire.execKey.publicKey,
    },
  }
}

export function networkReadOfWire(
  wire: Schema.Schema.Type<typeof NetworkReadWireSchema>,
  secret: InfrastructureHostSecretMaker = Redacted.make,
): InfrastructureHostNetworkRead {
  return {
    optionId: wire.optionId,
    execKey: {
      privateKey: secret(wire.execKey.privateKey),
      publicKey: wire.execKey.publicKey,
    },
  }
}

export function gatewayUpdateOfWire(
  wire: Schema.Schema.Type<typeof GatewayUpdateWireSchema>,
  secret: InfrastructureHostSecretMaker = Redacted.make,
): InfrastructureHostGatewayUpdate {
  return {
    requestId: wire.requestId,
    execKey: {
      privateKey: secret(wire.execKey.privateKey),
      publicKey: wire.execKey.publicKey,
    },
    step: wire.step,
  }
}
