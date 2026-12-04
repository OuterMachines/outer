import { Schema } from "effect"
import { OuterNameSchema } from "@outer/gate/contracts/addresses"
import { ReactDomCommandKeymapV1Schema } from "@outer/constellation/react-dom"

export const clientSpaceBootstrapChannel = "outer:client-space:bootstrap"
export const ClientSpaceBootstrapSchema = Schema.Struct({
  commandKeymap: ReactDomCommandKeymapV1Schema,
  defaultSpace: Schema.NullOr(OuterNameSchema),
  folderPicker: Schema.Boolean,
  gatewayOrigin: Schema.String,
  spaces: Schema.Array(
    Schema.Struct({
      id: OuterNameSchema,
      label: Schema.String,
      description: Schema.String,
    }),
  ),
})
