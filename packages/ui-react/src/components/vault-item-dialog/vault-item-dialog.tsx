import { styles as s } from "#components/form-dialog/form-dialog.stylex"
import * as stylex from "@stylexjs/stylex"
import { useId, useState } from "react"
import {
  FormDialog,
  FormDialogField,
  FormDialogSelect,
} from "#components/form-dialog/form-dialog"
import { SecretInput } from "#components/secret-input/secret-input"

export type VaultItemKind = "login" | "token" | "secret"

export interface VaultItemPlace {
  readonly id: string
  readonly label: string
  readonly note: string
  readonly kinds: ReadonlyArray<VaultItemKind>
}

export type VaultItemDraft =
  | {
      readonly kind: "login" | "token"
      readonly placeId: string
      readonly site: string
      readonly username: string
      readonly secret: string
    }
  | {
      readonly kind: "secret"
      readonly placeId: string
      readonly name: string
      readonly site: string
      readonly secret: string
    }

const KIND_LABEL = {
  login: "Login",
  token: "Token",
  secret: "Named secret",
} satisfies Record<VaultItemKind, string>

const SECRET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u

export function VaultItemDialog({
  places,
  initialPlaceId,
  busy,
  error,
  onClose,
  onSubmit,
}: {
  readonly places: ReadonlyArray<VaultItemPlace>
  readonly initialPlaceId?: string
  readonly busy: boolean
  readonly error?: string
  readonly onClose: () => void
  readonly onSubmit: (draft: VaultItemDraft) => void
}) {
  const id = useId()
  const [placeId, setPlaceId] = useState(initialPlaceId ?? places[0]?.id ?? "")
  const place = places.find((candidate) => candidate.id === placeId)
  const kinds = place?.kinds ?? []
  const [chosenKind, setKind] = useState<VaultItemKind>("login")
  const kind = kinds.includes(chosenKind) ? chosenKind : (kinds[0] ?? "login")
  const [site, setSite] = useState("")
  const [username, setUsername] = useState("")
  const [name, setName] = useState("")
  const [secret, setSecret] = useState("")
  const ready =
    place !== undefined &&
    secret !== "" &&
    site.trim() !== "" &&
    (kind === "secret" ? SECRET_NAME.test(name.trim()) : username.trim() !== "")
  return (
    <FormDialog
      title="New item"
      description="Agents use what you save here without ever reading it."
      busy={busy}
      pending={busy}
      pendingLabel="Saving"
      ready={ready}
      submitLabel="Save"
      error={error}
      onClose={onClose}
      onSubmit={() =>
        onSubmit(
          kind === "secret"
            ? {
                kind,
                placeId,
                name: name.trim(),
                site: site.trim().toLowerCase(),
                secret,
              }
            : {
                kind,
                placeId,
                site: site.trim().toLowerCase(),
                username: username.trim(),
                secret,
              },
        )
      }
    >
      <FormDialogField label="Save in" description={place?.note}>
        <FormDialogSelect
          label="Save in"
          value={placeId}
          choices={places.map((option) => ({
            value: option.id,
            label: option.label,
          }))}
          onValueChange={setPlaceId}
        />
      </FormDialogField>
      {kinds.length > 1 ? (
        <FormDialogField label="Kind">
          <FormDialogSelect
            label="Kind"
            value={kind}
            choices={kinds.map((value) => ({
              value,
              label: KIND_LABEL[value],
            }))}
            onValueChange={(value) => {
              const next = kinds.find((option) => option === value)
              if (next) setKind(next)
            }}
          />
        </FormDialogField>
      ) : null}
      {kind === "secret" ? (
        <>
          <FormDialogField
            label="Name"
            htmlFor={`${id}-name`}
            description="Settings files refer to it by this name. Letters, digits, dots, dashes and underscores."
          >
            <input
              id={`${id}-name`}
              {...stylex.props(s.input)}
              value={name}
              autoComplete="off"
              spellCheck={false}
              placeholder="GITHUB_TOKEN"
              data-autofocus
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </FormDialogField>
          <FormDialogField
            label="Site"
            htmlFor={`${id}-site`}
            description="The site this secret is for, such as api.openai.com. MCP servers send it only to this site."
          >
            <input
              id={`${id}-site`}
              {...stylex.props(s.input)}
              value={site}
              autoComplete="off"
              spellCheck={false}
              placeholder="api.openai.com"
              onChange={(event) => setSite(event.currentTarget.value)}
            />
          </FormDialogField>
        </>
      ) : (
        <>
          <FormDialogField
            label="Site"
            htmlFor={`${id}-site`}
            description="The site's own address, such as github.com or router.local."
          >
            <input
              id={`${id}-site`}
              {...stylex.props(s.input)}
              value={site}
              autoComplete="off"
              spellCheck={false}
              placeholder="github.com"
              data-autofocus
              onChange={(event) => setSite(event.currentTarget.value)}
            />
          </FormDialogField>
          <FormDialogField
            label={kind === "token" ? "Account" : "Username"}
            htmlFor={`${id}-username`}
          >
            <input
              id={`${id}-username`}
              {...stylex.props(s.input)}
              value={username}
              autoComplete="off"
              spellCheck={false}
              placeholder={kind === "token" ? "deploy-bot" : "you@example.com"}
              onChange={(event) => setUsername(event.currentTarget.value)}
            />
          </FormDialogField>
        </>
      )}
      <FormDialogField
        label={
          kind === "login" ? "Password" : kind === "token" ? "Token" : "Value"
        }
        htmlFor={`${id}-secret`}
      >
        <SecretInput
          id={`${id}-secret`}
          label={
            kind === "login" ? "password" : kind === "token" ? "token" : "value"
          }
          xstyle={s.input}
          value={secret}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setSecret(event.currentTarget.value)}
        />
      </FormDialogField>
    </FormDialog>
  )
}
