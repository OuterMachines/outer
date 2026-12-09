import * as stylex from "@stylexjs/stylex"
import {
  AsYouType,
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js"
import { useId, useState } from "react"
import { styles as fd } from "#components/form-dialog/form-dialog.stylex"
import { styles as s } from "#components/phone-number-field/phone-number-field.stylex"

const PHONE_DIGITS_MAX = 15
const NANP_CALLING_CODE = "1"
const NANP_REGION: CountryCode = "US"
const INVALID_HINT =
  "That isn’t a whole phone number. Check its digits and country code, such as +1 for the US or +44 for the UK."

function localeRegion(): CountryCode | undefined {
  if (typeof navigator === "undefined") return undefined
  const tags =
    navigator.languages.length > 0 ? navigator.languages : [navigator.language]
  for (const tag of tags) {
    const region = new Intl.Locale(tag).maximize().region
    if (region !== undefined && isSupportedCountry(region)) return region
  }
  return undefined
}

const defaultRegion = localeRegion()

const digitsOf = (text: string) => text.replace(/\D/gu, "")

const isInternational = (text: string) => text.trimStart().startsWith("+")

function digitsBefore(text: string, position: number): number {
  return digitsOf(text.slice(0, position)).length
}

function positionAfterDigits(text: string, count: number): number {
  if (count === 0) return isInternational(text) ? text.indexOf("+") + 1 : 0
  let seen = 0
  for (let index = 0; index < text.length; index += 1) {
    if (/\d/u.test(text.charAt(index))) seen += 1
    if (seen === count) return index + 1
  }
  return text.length
}

function withoutDigitAt(text: string, count: number): string {
  const position = positionAfterDigits(text, count)
  return `${text.slice(0, position - 1)}${text.slice(position)}`
}

export function formatPhoneNumber(text: string): string {
  const digits = digitsOf(text).slice(0, PHONE_DIGITS_MAX)
  if (!isInternational(text))
    return digits === "" ? "" : new AsYouType(defaultRegion).input(digits)
  if (!digits.startsWith(NANP_CALLING_CODE))
    return new AsYouType().input(`+${digits}`)
  const national = digits.slice(NANP_CALLING_CODE.length)
  return national === ""
    ? `+${NANP_CALLING_CODE}`
    : `+${NANP_CALLING_CODE} ${new AsYouType(NANP_REGION).input(national)}`
}

export function phoneNumberE164(text: string): string | null {
  const parsed = parsePhoneNumberFromString(text, defaultRegion)
  return parsed !== undefined && parsed.isValid() ? parsed.number : null
}

export function PhoneNumberField({
  label,
  description,
  placeholder,
  value,
  disabled,
  onValueChange,
}: {
  readonly label: string
  readonly description?: string
  readonly placeholder?: string
  readonly value: string
  readonly disabled?: boolean
  readonly onValueChange: (value: string) => void
}) {
  const id = useId()
  const hintId = useId()
  const [left, setLeft] = useState(false)
  const invalid =
    left && digitsOf(value) !== "" && phoneNumberE164(value) === null
  const hint = invalid ? INVALID_HINT : description
  return (
    <label {...stylex.props(fd.field)} htmlFor={id}>
      <span {...stylex.props(fd.label)}>{label}</span>
      <input
        id={id}
        type="tel"
        inputMode="tel"
        autoComplete="tel"
        spellCheck={false}
        placeholder={placeholder}
        value={value}
        disabled={disabled}
        aria-invalid={invalid}
        aria-describedby={hint === undefined ? undefined : hintId}
        {...stylex.props(fd.input, invalid && s.invalidInput)}
        onBlur={() => setLeft(true)}
        onChange={(event) => {
          const input = event.currentTarget
          const typed = input.value
          const position = input.selectionStart ?? typed.length
          const onlyFormattingRemoved =
            typed.length < value.length &&
            digitsOf(typed) === digitsOf(value) &&
            isInternational(typed) === isInternational(value)
          const before = digitsBefore(typed, position)
          const next =
            onlyFormattingRemoved && before > 0
              ? withoutDigitAt(typed, before)
              : typed
          const digits =
            onlyFormattingRemoved && before > 0 ? before - 1 : before
          const formatted = formatPhoneNumber(next)
          const caret =
            position === typed.length && !onlyFormattingRemoved
              ? formatted.length
              : positionAfterDigits(formatted, digits)
          input.value = formatted
          input.setSelectionRange(caret, caret)
          onValueChange(formatted)
        }}
      />
      {hint === undefined ? null : (
        <span id={hintId} {...stylex.props(fd.hint, invalid && s.invalidHint)}>
          {hint}
        </span>
      )}
    </label>
  )
}
