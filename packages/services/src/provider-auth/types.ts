import { Schema } from "effect"

export const ProviderAuthBillingSchema = Schema.Literals([
  "metered",
  "subscription",
])

export type ProviderAuthBilling = Schema.Schema.Type<
  typeof ProviderAuthBillingSchema
>

export const ProviderAuthMethodDescriptorSchema = Schema.Struct({
  type: Schema.Union([
    Schema.Literal("api_key"),
    Schema.Literal("oauth"),
    Schema.Literal("token"),
    Schema.Literal("device_code"),
  ]),
  label: Schema.optional(Schema.String),
  instructions: Schema.optional(Schema.String),
  billing: Schema.optional(ProviderAuthBillingSchema),
})

export type ProviderAuthMethodDescriptor = Schema.Schema.Type<
  typeof ProviderAuthMethodDescriptorSchema
>

export const ProviderAuthOAuthDescriptorSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  usesCallbackServer: Schema.optional(Schema.Boolean),
})

export type ProviderAuthOAuthDescriptor = Schema.Schema.Type<
  typeof ProviderAuthOAuthDescriptorSchema
>

export const CredentialProviderDescriptorSchema = Schema.Struct({
  id: Schema.String,
  accountProviderId: Schema.optional(Schema.String),
  providerId: Schema.optional(Schema.String),
  listPriceProviderId: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  displayName: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  methods: Schema.optional(Schema.Array(ProviderAuthMethodDescriptorSchema)),
  credentialHeaders: Schema.optional(
    Schema.Record(Schema.String, Schema.String),
  ),
  oauth: Schema.optional(ProviderAuthOAuthDescriptorSchema),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
})

export type CredentialProviderDescriptor = Schema.Schema.Type<
  typeof CredentialProviderDescriptorSchema
>
