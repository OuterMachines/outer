import { Schema } from "effect"
import {
  ComputerNetworkAnswerSchema,
  InfrastructureHostOpReceipt,
  InfrastructureHostProviderKind,
  InfrastructureHostRecord,
  InfrastructureHostSize,
  InfrastructureHostProviderCapabilities,
} from "@outer/fleet-computer-provider"
import { ComputerIdentitySchema } from "@outer/gate/contracts/computer-identity"
import { GatewayJsonObjectSchema } from "@outer/gate/contracts/common"
import { NetworkOptionIdSchema } from "@outer/gate/contracts/network-option"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const StringRecord = Schema.Record(Schema.String, Schema.String)

export const FleetProvisioningOperationState = Schema.Literals([
  "credential_stored",
  "provisioning",
  "joining",
  "needs_you",
  "first_image_bootstrap",
  "snapshotting",
  "booting",
  "enrolling",
  "paired",
  "installing",
  "failed",
  "timed_out",
  "cancelled",
])
export type FleetProvisioningOperationState = Schema.Schema.Type<
  typeof FleetProvisioningOperationState
>

export const FleetNetworkCredentialInputSchema = Schema.Struct({
  secretValue: NonEmptyTrimmedString,
}).annotate({
  description:
    "The secret a network option can join a hosted computer with in place of the person's sign-in, such as an auth key. It is held in this computer's secret store for the person and that option, and reaches a hosted computer only when the person sets one up to join with it, which hands it to the option at its first start only.",
})
export type FleetNetworkCredentialInput = Schema.Schema.Type<
  typeof FleetNetworkCredentialInputSchema
>

export const FleetNetworkCredentialStatusSchema = Schema.Struct({
  pluginId: NonEmptyTrimmedString,
  stored: Schema.Boolean,
})
export type FleetNetworkCredentialStatus = Schema.Schema.Type<
  typeof FleetNetworkCredentialStatusSchema
>

export const FleetAddComputerInputSchema = Schema.Struct({
  providerId: NonEmptyTrimmedString,
  computerId: Schema.optional(ComputerIdentitySchema.fields.computerId),
  region: NonEmptyTrimmedString,
  size: InfrastructureHostSize,
  imageRef: Schema.optional(NonEmptyTrimmedString),
  network: Schema.optional(
    Schema.Struct({
      publicIpv4: Schema.Boolean,
      firewallProfile: Schema.Literals(["gateway-default", "public-ingress"]),
    }),
  ),
  displayName: Schema.optional(NonEmptyTrimmedString),
  labels: Schema.optional(StringRecord),
  networkOption: Schema.optional(NetworkOptionIdSchema).annotate({
    description:
      "The network option the hosted computer is reached through. Left out, the one this Outer offers for hosted computers.",
  }),
  joinWith: Schema.optional(
    Schema.Literals(["sign_in", "credential"]),
  ).annotate({
    description:
      "sign_in, the default: the hosted computer waits with the option's sign-in link, shown in this setup's progress. credential: it joins with the credential the person stored for the option on this computer.",
  }),
})
export type FleetAddComputerInput = Schema.Schema.Type<
  typeof FleetAddComputerInputSchema
>

export const FleetDestroyComputerInputSchema = Schema.Struct({
  computerId: ComputerIdentitySchema.fields.computerId,
  retainArchive: Schema.optional(Schema.Boolean),
  confirmation: Schema.optional(
    Schema.Literals(["retain_archive", "destroy_substrate"]),
  ),
})
export type FleetDestroyComputerInput = Schema.Schema.Type<
  typeof FleetDestroyComputerInputSchema
>

export const FleetProvisioningProviderSchema = Schema.Struct({
  providerId: NonEmptyTrimmedString,
  providerKind: InfrastructureHostProviderKind,
  displayName: Schema.String,
  source: Schema.Literals(["plugin", "runtime"]),
  module: Schema.optional(Schema.String),
  exportName: Schema.optional(Schema.String),
  pluginKey: Schema.optional(Schema.String),
  artifactKey: Schema.optional(Schema.String),
  capabilities: Schema.optional(InfrastructureHostProviderCapabilities),
  pluginId: Schema.optional(NonEmptyTrimmedString).annotate({
    description:
      "The plugin that offers the provider; its page shows the provider's computers and sets one up.",
  }),
  setup: Schema.optional(
    Schema.Struct({
      regions: Schema.optional(
        Schema.Array(
          Schema.Struct({
            value: NonEmptyTrimmedString,
            label: NonEmptyTrimmedString,
          }),
        ),
      ),
      sizes: Schema.optional(
        Schema.Array(
          Schema.Struct({
            value: InfrastructureHostSize,
            label: NonEmptyTrimmedString,
          }),
        ),
      ),
      image: Schema.optional(
        Schema.Struct({
          description: NonEmptyTrimmedString,
          placeholder: Schema.optional(NonEmptyTrimmedString),
        }),
      ),
    }),
  ).annotate({
    description:
      "What the setup form offers for this provider, as its plugin declares: its regions (a free field when none), its sizes, and whether a computer can be made from an image.",
  }),
  credential: Schema.optional(
    Schema.Struct({
      providerId: NonEmptyTrimmedString,
      label: NonEmptyTrimmedString,
      held: Schema.Boolean,
    }).annotate({
      description:
        "The account this provider makes hosted computers with: the plugin whose account it is, what it is called, and whether the person asking has one.",
    }),
  ),
  runnable: Schema.Boolean,
})
export const FleetProvisioningOperationSchema = Schema.Struct({
  operationId: NonEmptyTrimmedString,
  personId: NonEmptyTrimmedString,
  providerId: NonEmptyTrimmedString,
  computerId: NonEmptyTrimmedString,
  displayName: Schema.optional(NonEmptyTrimmedString).annotate({
    description:
      "The name the person gave the computer this setup makes, shown in place of its id.",
  }),
  state: FleetProvisioningOperationState,
  progress: Schema.Array(
    Schema.Struct({
      state: FleetProvisioningOperationState,
      at: Schema.String,
      message: Schema.optional(Schema.String),
      link: Schema.optional(Schema.String).annotate({
        description:
          "A page the person opens to finish this step, such as the network option's sign-in link while the step needs them.",
      }),
    }),
  ),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  error: Schema.optional(GatewayJsonObjectSchema),
})
export const FleetComputerViewSchema = Schema.Struct({
  providerId: NonEmptyTrimmedString,
  computerId: ComputerIdentitySchema.fields.computerId,
  host: InfrastructureHostRecord,
  gatewayUrl: Schema.NullOr(Schema.String),
  receipts: Schema.Array(InfrastructureHostOpReceipt),
})
export const FleetHostedNetworkSchema = Schema.Struct({
  optionId: NetworkOptionIdSchema,
  label: NonEmptyTrimmedString,
  credential: Schema.NullOr(Schema.Struct({ label: NonEmptyTrimmedString })),
}).annotate({
  description:
    "A network option a hosted computer can be reached through, and the credential it can join with in place of the person's sign-in, if it takes one.",
})

export const FleetComputerNetworkSchema = Schema.Struct({
  computerId: ComputerIdentitySchema.fields.computerId,
  optionId: NetworkOptionIdSchema,
  network: ComputerNetworkAnswerSchema,
}).annotate({
  description:
    "Where the hosted computer's network option stands, read from the hosted computer over the channel its provider sets it up through, so it answers while the computer cannot be reached over the option itself, with a fresh sign-in link when its sign-in has lapsed.",
})
export const FleetDestroyComputerBodySchema = Schema.Struct({
  retainArchive: FleetDestroyComputerInputSchema.fields.retainArchive,
  confirmation: FleetDestroyComputerInputSchema.fields.confirmation,
})
