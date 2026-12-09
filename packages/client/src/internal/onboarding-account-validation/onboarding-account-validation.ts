import {
  parseDeviceAppConnectLink,
  parseDevicePairingLink,
} from "@outer/gate/contracts/device-pairing"
import { Option, Schema } from "effect"

const AccountTextSchema = Schema.String.check(
  Schema.isPattern(/\S/),
  Schema.isMaxLength(2048),
)
const AccountPasswordSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(2048),
)
const MatchingPasswordsSchema = Schema.Struct({
  password: AccountPasswordSchema,
  confirmPassword: Schema.String,
}).check(Schema.makeFilter((value) => value.password === value.confirmPassword))

interface OnboardingAccountFields {
  readonly url: string
  readonly username: string
  readonly password: string
  readonly confirmPassword: string
  readonly setupCode?: string
  readonly inviteCode?: string
  readonly code?: string
}

export interface OnboardingAccountValidationError {
  readonly field: keyof OnboardingAccountFields
  readonly message: string
}

const enteredOuterAddress = (text: string) =>
  parseDeviceAppConnectLink(text) !== undefined ||
  parseDevicePairingLink(text) !== undefined ||
  (Schema.is(AccountTextSchema)(text) &&
    (Option.isSome(Schema.decodeUnknownOption(Schema.URLFromString)(text)) ||
      Option.isSome(
        Schema.decodeUnknownOption(Schema.URLFromString)(`http://${text}`),
      )))

export const validateOnboardingAccountFields = (
  creating: boolean,
  fields: OnboardingAccountFields,
  setupCodeRequired = false,
  inviteRequired = false,
): OnboardingAccountValidationError | undefined => {
  if (!creating && !enteredOuterAddress(fields.url.trim()))
    return {
      field: "url",
      message:
        "Enter your Outer’s address, or paste the App link from Connect a device on that computer.",
    }
  if (!Schema.is(AccountTextSchema)(fields.username))
    return {
      field: "username",
      message: "Enter a username of up to 2048 characters.",
    }
  if (!Schema.is(AccountPasswordSchema)(fields.password))
    return {
      field: "password",
      message: "Enter a password of up to 2048 characters.",
    }
  if (creating && !Schema.is(AccountPasswordSchema)(fields.confirmPassword))
    return { field: "confirmPassword", message: "Re-enter your password." }
  if (creating && !Schema.is(MatchingPasswordsSchema)(fields))
    return {
      field: "confirmPassword",
      message: "The passwords do not match.",
    }
  if (
    creating &&
    setupCodeRequired &&
    !Schema.is(AccountTextSchema)(fields.setupCode ?? "")
  )
    return {
      field: "setupCode",
      message: "Enter the setup code shown where Outer started.",
    }
  if (
    creating &&
    inviteRequired &&
    (fields.inviteCode ?? "").replace(/[\s-]/gu, "").length < 8
  )
    return {
      field: "inviteCode",
      message: "Enter the 8-character invite code this Outer’s admin gave you.",
    }
  return undefined
}

export const validateOnboardingJoinFields = (fields: {
  readonly url: string
  readonly code: string
}): OnboardingAccountValidationError | undefined => {
  const linked = parseDevicePairingLink(fields.url)
  if (
    parseDeviceAppConnectLink(fields.url) !== undefined ||
    (linked !== undefined && linked.kind !== "computer")
  )
    return {
      field: "url",
      message:
        "That link connects an app or a browser. On your other computer, choose Connect a device and then Computer, and paste the link it shows.",
    }
  if (linked !== undefined) return undefined
  if (!Schema.is(AccountTextSchema)(fields.url.trim()))
    return {
      field: "url",
      message: "Enter your other computer’s address, or paste its link.",
    }
  if (fields.code.replace(/[\s-]/gu, "").length < 8)
    return {
      field: "code",
      message: "Enter the 8-character code your other computer shows.",
    }
  return undefined
}
