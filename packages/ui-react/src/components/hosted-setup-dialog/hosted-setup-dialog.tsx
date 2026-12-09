import { styles as s } from "#components/form-dialog/form-dialog.stylex"
import { styles as h } from "#components/hosted-setup-dialog/hosted-setup-dialog.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { useId, useState } from "react"
import {
  FormDialog,
  FormDialogField,
  FormDialogSelect,
  FormDialogSwitch,
} from "#components/form-dialog/form-dialog"
import { Icon } from "#components/icon/icon"
import { Text } from "#components/text/text"
import {
  ToggleListCard,
  type ToggleListItem,
  type ToggleListItemStatus,
} from "#components/toggle-list/toggle-list"
import { RunningIcon } from "#icons/running/running"

export interface HostedSetupProvider {
  readonly id: string
  readonly label: string
  readonly regions: ReadonlyArray<{
    readonly value: string
    readonly label: string
  }>
  readonly currentRegions: ReadonlyArray<string>
  readonly sizes: ReadonlyArray<{
    readonly value: HostedSetupDraft["size"]
    readonly label: string
  }>
  readonly image: {
    readonly description: string
    readonly placeholder: string | null
  } | null
}

export interface HostedSetupChoice {
  readonly region: string
  readonly size: HostedSetupDraft["size"]
  readonly imageRef: string
}

export interface HostedSetupNetwork {
  readonly id: string
  readonly label: string
  readonly credentialLabel: string | null
}

export interface HostedSetupDraft {
  readonly name: string
  readonly providerId: string
  readonly region: string
  readonly size: "default" | "s" | "m" | "l"
  readonly imageRef: string
  readonly networkId: string
  readonly joinWith: "sign_in" | "credential"
  readonly credential: string
}

export type HostedSetupStepState = "working" | "needs_you" | "paired" | "failed"

export interface HostedSetupStep {
  readonly state: HostedSetupStepState
  readonly message: string
  readonly link: string | null
}

export interface HostedSetupProgress {
  readonly name: string
  readonly detail: string | null
  readonly steps: ReadonlyArray<HostedSetupStep>
}

const DEFAULT_SIZES = [
  { value: "default", label: "Default: the provider's own size" },
] as const

const STATUS = {
  working: { label: "Setting up", tone: "subtle" },
  needs_you: { label: "Waiting for you", tone: "attention" },
  paired: { label: "Ready", tone: "subtle" },
  failed: { label: "Did not finish", tone: "critical" },
} satisfies Record<HostedSetupStepState, ToggleListItemStatus>

const linkHost = (link: string) =>
  URL.canParse(link) ? new URL(link).host : link

function StepMark({
  state,
  current,
}: {
  readonly state: HostedSetupStepState
  readonly current: boolean
}) {
  if (!current) return <Icon name="check" size={12} tone="subtle" />
  switch (state) {
    case "working":
      return <RunningIcon size={12} tone="subtle" />
    case "needs_you":
      return <Icon name="alert" size={12} tone="attention" />
    case "paired":
      return <Icon name="check" size={12} tone="base" />
    case "failed":
      return <Icon name="alert" size={12} tone="critical" />
  }
  return state satisfies never
}

const stepTone = (state: HostedSetupStepState, current: boolean) =>
  !current ? "subtle" : state === "failed" ? "critical" : "base"

const progressItem = (
  progress: HostedSetupProgress,
  onOpenLink: (link: string) => void,
): ToggleListItem => {
  const current = progress.steps.at(-1)
  let item: ToggleListItem = {
    id: progress.name,
    title: progress.name,
    icon: "cloud",
    enabled: true,
  }
  if (progress.detail !== null) item = { ...item, detail: progress.detail }
  if (current === undefined) return item
  item = { ...item, status: STATUS[current.state] }
  const link = current.link
  if (link === null) return item
  return {
    ...item,
    action: { label: "Continue", onPress: () => onOpenLink(link) },
  }
}

function ProgressCard({
  progress,
  onOpenLink,
}: {
  readonly progress: HostedSetupProgress
  readonly onOpenLink: (link: string) => void
}) {
  const last = progress.steps.length - 1
  const link = progress.steps[last]?.link ?? null
  return (
    <ToggleListCard item={progressItem(progress, onOpenLink)} pending={false}>
      <ol {...stylex.props(h.steps)} aria-label={`Setting up ${progress.name}`}>
        {progress.steps.map((step, index) => (
          <li
            key={`${String(index)}-${step.message}`}
            {...stylex.props(h.step)}
          >
            <span {...stylex.props(h.stepMark)} aria-hidden="true">
              <StepMark state={step.state} current={index === last} />
            </span>
            <Text size="caption" tone={stepTone(step.state, index === last)}>
              {step.message}
            </Text>
          </li>
        ))}
      </ol>
      {link === null ? null : (
        <Text size="caption" tone="subtle">
          {`Continue opens ${linkHost(link)}. This step goes on by itself once you have signed in.`}
        </Text>
      )}
    </ToggleListCard>
  )
}

export function HostedSetupDialog({
  providers,
  networks,
  last,
  busy,
  error,
  progress,
  onSubmit,
  onOpenLink,
  onClose,
}: {
  readonly providers: ReadonlyArray<HostedSetupProvider>
  readonly networks: ReadonlyArray<HostedSetupNetwork>
  readonly last?: HostedSetupChoice | null
  readonly busy: boolean
  readonly error?: string | undefined
  readonly progress: HostedSetupProgress | null
  readonly onSubmit: (draft: HostedSetupDraft) => void
  readonly onOpenLink: (link: string) => void
  readonly onClose: () => void
}) {
  const id = useId()
  const [name, setName] = useState("")
  const [chosenProvider, setProviderId] = useState("")
  const providerId = chosenProvider || (providers[0]?.id ?? "")
  const provider = providers.find((candidate) => candidate.id === providerId)
  const [chosenRegion, setRegion] = useState("")
  const regions = provider?.regions ?? []
  const offered = (candidate: string | undefined) =>
    candidate !== undefined &&
    regions.some((choice) => choice.value === candidate)
  const region =
    chosenRegion ||
    (regions.length === 0
      ? (last?.region ?? "")
      : ([provider?.currentRegions[0], last?.region].find(offered) ??
        regions[0]?.value ??
        ""))
  const regionLabel = (value: string) =>
    regions.find((choice) => choice.value === value)?.label ?? value
  const currentRegion = provider?.currentRegions[0]
  const regionMove =
    provider === undefined ||
    currentRegion === undefined ||
    provider.currentRegions.includes(region)
      ? undefined
      : `${provider.label} makes your new computers in ${regionLabel(currentRegion)} now. Setting this one up in ${regionLabel(region)} moves your ${provider.label} account there, so its other new computers go there too.`
  const sizes = provider?.sizes.length ? provider.sizes : DEFAULT_SIZES
  const [chosenSize, setSize] = useState<HostedSetupDraft["size"] | null>(
    last?.size ?? null,
  )
  const size =
    sizes.find((candidate) => candidate.value === chosenSize)?.value ??
    sizes[0]?.value ??
    "default"
  const [imageRef, setImageRef] = useState(last?.imageRef ?? "")
  const [chosenNetwork, setNetworkId] = useState("")
  const networkId = chosenNetwork || (networks[0]?.id ?? "")
  const network = networks.find((candidate) => candidate.id === networkId)
  const [withKey, setWithKey] = useState(false)
  const [credential, setCredential] = useState("")
  if (progress !== null) {
    const last = progress.steps.at(-1)?.state
    const ended = last === "paired" || last === "failed"
    return (
      <FormDialog
        title={`Setting up ${progress.name}`}
        description="Outer makes the computer, starts it and pairs it with this one. Each step shows here as it happens."
        busy={false}
        ready
        submitLabel={ended ? "Done" : "Close"}
        cancelButton={false}
        onClose={onClose}
        onSubmit={onClose}
      >
        <ProgressCard progress={progress} onOpenLink={onOpenLink} />
        {ended ? null : (
          <Text size="caption" tone="subtle">
            {`Closing this window does not stop setting up ${progress.name}.`}
          </Text>
        )}
      </FormDialog>
    )
  }
  const keyLabel = network?.credentialLabel ?? null
  const ready =
    name.trim() !== "" &&
    provider !== undefined &&
    region.trim() !== "" &&
    network !== undefined &&
    (!withKey || credential.trim() !== "")
  return (
    <FormDialog
      title={
        providers.length === 1 && provider !== undefined
          ? `Set up a computer on ${provider.label}`
          : "Set up a hosted computer"
      }
      description="A computer in the cloud that runs your Tasks while this one is closed. Only your devices reach it."
      busy={busy}
      pending={busy}
      pendingLabel="Starting"
      ready={ready}
      submitLabel="Set up"
      error={error}
      onClose={onClose}
      onSubmit={() =>
        onSubmit({
          name: name.trim(),
          providerId,
          region: region.trim(),
          size,
          imageRef: imageRef.trim(),
          networkId,
          joinWith: withKey ? "credential" : "sign_in",
          credential: withKey ? credential.trim() : "",
        })
      }
    >
      <FormDialogField label="Name" htmlFor={`${id}-name`}>
        <input
          id={`${id}-name`}
          {...stylex.props(s.input, p0.glassField)}
          value={name}
          autoComplete="off"
          spellCheck={false}
          placeholder="Cloud computer"
          data-autofocus
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </FormDialogField>
      {providers.length > 1 ? (
        <FormDialogField label="Provider">
          <FormDialogSelect
            label="Provider"
            value={providerId}
            choices={providers.map((candidate) => ({
              value: candidate.id,
              label: candidate.label,
            }))}
            onValueChange={(next) => {
              setProviderId(next)
              setRegion("")
              setSize(null)
            }}
          />
        </FormDialogField>
      ) : null}
      {regions.length === 0 ? (
        <FormDialogField label="Region" htmlFor={`${id}-region`}>
          <input
            id={`${id}-region`}
            {...stylex.props(s.input, p0.glassField)}
            value={region}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setRegion(event.currentTarget.value)}
          />
        </FormDialogField>
      ) : (
        <FormDialogField label="Region" description={regionMove}>
          <FormDialogSelect
            label="Region"
            value={region}
            choices={regions.map((candidate) => ({
              value: candidate.value,
              label: candidate.label,
            }))}
            onValueChange={setRegion}
          />
        </FormDialogField>
      )}
      <FormDialogField label="Size">
        <FormDialogSelect
          label="Size"
          value={size}
          choices={sizes}
          onValueChange={(next) =>
            setSize(
              sizes.find((candidate) => candidate.value === next)?.value ??
                null,
            )
          }
        />
      </FormDialogField>
      {provider?.image === null || provider?.image === undefined ? null : (
        <FormDialogField
          label="Image"
          htmlFor={`${id}-image`}
          description={provider.image.description}
        >
          <input
            id={`${id}-image`}
            {...stylex.props(s.input, p0.glassField, h.secret)}
            value={imageRef}
            autoComplete="off"
            spellCheck={false}
            placeholder={provider.image.placeholder ?? undefined}
            onChange={(event) => setImageRef(event.currentTarget.value)}
          />
        </FormDialogField>
      )}
      {networks.length > 1 ? (
        <FormDialogField label="Reached through">
          <FormDialogSelect
            label="Reached through"
            value={networkId}
            choices={networks.map((candidate) => ({
              value: candidate.id,
              label: candidate.label,
            }))}
            onValueChange={(next) => {
              setNetworkId(next)
              setWithKey(false)
            }}
          />
        </FormDialogField>
      ) : null}
      <Text size="caption" tone="subtle">
        {network === undefined
          ? "This Outer has no way to reach a hosted computer."
          : withKey
            ? `The computer joins ${network.label} with your ${keyLabel ?? "credential"} the first time it starts, and keeps no copy of it.`
            : `The computer joins ${network.label} when you sign in: once it starts, this window shows the sign-in link.`}
      </Text>
      {keyLabel === null ? null : (
        <FormDialogSwitch
          label={`Use ${/^[aeiou]/iu.test(keyLabel) ? "an" : "a"} ${keyLabel} instead`}
          description={`For a computer set up without you, or one your tailnet tags. Outer keeps the ${keyLabel} on this computer for your next hosted computer.`}
          checked={withKey}
          onChange={setWithKey}
        />
      )}
      {withKey && keyLabel !== null ? (
        <FormDialogField label={keyLabel} htmlFor={`${id}-credential`}>
          <input
            id={`${id}-credential`}
            type="password"
            {...stylex.props(s.input, p0.glassField, h.secret)}
            value={credential}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setCredential(event.currentTarget.value)}
          />
        </FormDialogField>
      ) : null}
    </FormDialog>
  )
}
