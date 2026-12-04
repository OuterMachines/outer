import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { ExecutionCredentialRefSchema } from "@outer/gate/contracts/execution-credentials"
import { FleetSpaceCredentialRefSchema } from "@outer/gate/contracts/fleet-space-credential"
import {
  FolderCredentialBindingIdSchema,
  SpaceFolderGenerationSchema,
  SpaceFolderIdSchema,
} from "@outer/gate/contracts/space-folders"
import { Schema } from "effect"

export const FolderHostCredentialTargetSchema = Schema.Struct({
  ref: ExecutionCredentialRefSchema,
  username: GatewayNonEmptyStringSchema,
  schemes: Schema.Array(Schema.Literals(["basic", "token", "bearer"])).check(
    Schema.isMinLength(1),
  ),
}).annotate({ identifier: "FolderHostCredentialTarget" })

export const FolderCredentialTargetSchema = Schema.Struct({
  ref: Schema.Union([
    ExecutionCredentialRefSchema,
    FleetSpaceCredentialRefSchema,
  ]),
  username: GatewayNonEmptyStringSchema,
  schemes: Schema.Array(Schema.Literals(["basic", "token", "bearer"])).check(
    Schema.isMinLength(1),
  ),
}).annotate({ identifier: "FolderCredentialTarget" })

export const ConfigureFolderCredentialBindingInputSchema = Schema.Struct({
  folderId: SpaceFolderIdSchema,
  expectedGeneration: SpaceFolderGenerationSchema,
  bindingId: FolderCredentialBindingIdSchema,
  target: FolderCredentialTargetSchema,
}).annotate({ identifier: "ConfigureFolderCredentialBindingInput" })

export type ConfigureFolderCredentialBindingInput = Schema.Schema.Type<
  typeof ConfigureFolderCredentialBindingInputSchema
>
