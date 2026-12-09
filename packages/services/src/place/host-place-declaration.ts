import { PlaceDeclarationSchema } from "@outer/gate/contracts/place"
import { Schema } from "effect"

const { target: _target, ...hostPlaceDeclarationFields } =
  PlaceDeclarationSchema.fields

export const HostPlaceSchema = Schema.Struct({
  declaration: Schema.Struct(hostPlaceDeclarationFields),
  process: Schema.Literals(["login_shell", "sandbox"]),
  offeredWhen: Schema.optional(Schema.Literal("sandbox_available")),
  whenLoginShellRefused: Schema.optional(Schema.Literal("sandbox_only")),
  screen: Schema.optional(
    Schema.Struct({
      needs: Schema.Literal("desktop_running"),
      sentence: Schema.NonEmptyString,
    }),
  ),
}).check(
  Schema.makeFilter((place) =>
    place.process === "sandbox" && place.offeredWhen !== "sandbox_available"
      ? "A sandboxed host place is offered only when this computer has a sandbox."
      : place.process === "sandbox" && place.whenLoginShellRefused !== undefined
        ? "Only a place that runs in the login shell falls back to the sandbox."
        : undefined,
  ),
)
export type HostPlace = Schema.Schema.Type<typeof HostPlaceSchema>

export const HostPlacesDeclarationSchema = Schema.Struct({
  providerId: Schema.NonEmptyString,
  sandboxLaunch: Schema.Literals(["every_platform", "linux"]),
  readOnlyProcesses: Schema.Boolean,
  places: Schema.Array(HostPlaceSchema).check(Schema.isMinLength(1)),
})
export type HostPlacesDeclaration = Schema.Schema.Type<
  typeof HostPlacesDeclarationSchema
>
