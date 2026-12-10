import { styles as s } from "#components/form-dialog/form-dialog.stylex"
import * as stylex from "@stylexjs/stylex"
import { useId, useState } from "react"
import {
  FormDialog,
  FormDialogField,
  FormDialogSelect,
} from "#components/form-dialog/form-dialog"
import { SecretInput } from "#components/secret-input/secret-input"

export type VaultItemKind = "login" | "token" | "aws_sigv4" | "secret"

export interface VaultItemPlace {
  readonly id: string
  readonly label: string
  readonly note: string
  readonly kinds: ReadonlyArray<VaultItemKind>
  readonly supportsApproval?: boolean
}

export type VaultCredentialDraft = {
  readonly kind: "login" | "token" | "aws_sigv4"
  readonly placeId: string
  readonly site: string
  readonly username: string
  readonly secret: string
  readonly sessionToken?: string
  readonly requireApproval?: true
}

type MutableVaultCredentialDraft = {
  -readonly [K in keyof VaultCredentialDraft]: VaultCredentialDraft[K]
}

export type VaultItemDraft =
  | VaultCredentialDraft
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
  aws_sigv4: "AWS SigV4",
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
  const [sessionToken, setSessionToken] = useState("")
  const [requireApproval, setRequireApproval] = useState(false)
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
      onSubmit={() => {
        if (kind === "secret") {
          onSubmit({
            kind,
            placeId,
            name: name.trim(),
            site: site.trim().toLowerCase(),
            secret,
          })
          return
        }
        const draft: MutableVaultCredentialDraft = {
          kind,
          placeId,
          site: site.trim().toLowerCase(),
          username: username.trim(),
          secret,
        }
        if (kind === "aws_sigv4" && sessionToken.trim() !== "")
          draft.sessionToken = sessionToken.trim()
        if (requireApproval && place?.supportsApproval !== false)
          draft.requireApproval = true
        onSubmit(draft)
      }}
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
            description={
              kind === "aws_sigv4"
                ? "The AWS or S3-compatible host domain, such as amazonaws.com or r2.cloudflarestorage.com."
                : "The site's own address, such as github.com or router.local."
            }
          >
            <input
              id={`${id}-site`}
              {...stylex.props(s.input)}
              value={site}
              autoComplete="off"
              spellCheck={false}
              placeholder={
                kind === "aws_sigv4" ? "amazonaws.com" : "github.com"
              }
              data-autofocus
              onChange={(event) => setSite(event.currentTarget.value)}
            />
          </FormDialogField>
          <FormDialogField
            label={
              kind === "aws_sigv4"
                ? "Access key ID"
                : kind === "token"
                  ? "Account"
                  : "Username"
            }
            htmlFor={`${id}-username`}
          >
            <input
              id={`${id}-username`}
              {...stylex.props(s.input)}
              value={username}
              autoComplete="off"
              spellCheck={false}
              placeholder={
                kind === "aws_sigv4"
                  ? "AKIA..."
                  : kind === "token"
                    ? "deploy-bot"
                    : "you@example.com"
              }
              onChange={(event) => setUsername(event.currentTarget.value)}
            />
          </FormDialogField>
        </>
      )}
      <FormDialogField
        label={
          kind === "login"
            ? "Password"
            : kind === "token"
              ? "Token"
              : kind === "aws_sigv4"
                ? "Secret access key"
                : "Value"
        }
        htmlFor={`${id}-secret`}
      >
        <SecretInput
          id={`${id}-secret`}
          label={
            kind === "login"
              ? "password"
              : kind === "token"
                ? "token"
                : kind === "aws_sigv4"
                  ? "secret access key"
                  : "value"
          }
          xstyle={s.input}
          value={secret}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => setSecret(event.currentTarget.value)}
        />
      </FormDialogField>
      {kind === "aws_sigv4" ? (
        <FormDialogField
          label="Session token (optional)"
          htmlFor={`${id}-session-token`}
          description="Only needed for temporary STS credentials."
        >
          <SecretInput
            id={`${id}-session-token`}
            label="session token"
            xstyle={s.input}
            value={sessionToken}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setSessionToken(event.currentTarget.value)}
          />
        </FormDialogField>
      ) : null}
      {kind !== "secret" && place?.supportsApproval !== false ? (
        <FormDialogField
          label="Ask before each use"
          htmlFor={`${id}-require-approval`}
          description="Require your approval (and Touch ID on Mac Desktop) every time an agent uses or fills this item."
        >
          <label
            htmlFor={`${id}-require-approval`}
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "8px",
              cursor: "pointer",
            }}
          >
            <input
              id={`${id}-require-approval`}
              type="checkbox"
              checked={requireApproval}
              onChange={(event) =>
                setRequireApproval(event.currentTarget.checked)
              }
            />
            <span>Require approval before opening</span>
          </label>
        </FormDialogField>
      ) : null}
    </FormDialog>
  )
}
