import { styles as modalSurface } from "#internal/presentation/modal.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import { Dialog } from "@astryxdesign/core/Dialog"
import * as stylex from "@stylexjs/stylex"
import { type ReactNode, useId, useState } from "react"
import { Button } from "#components/button/button"
import { Icon } from "#components/icon/icon"
import { IconButton } from "#components/icon-button/icon-button"
import { styles as s } from "#components/computer-pairing-dialog/computer-pairing-dialog.stylex"
import { QrCode } from "#components/qr-code/qr-code"
import { SegmentedControl } from "#components/segmented-control/segmented-control"

export type DevicePairingKind = "client" | "computer"

export type DevicePairingRoute = {
  readonly id: string
  readonly label: string
  readonly code: string
  readonly address: string
  readonly link: string
  readonly appLink?: string | null
}

const KIND_SEGMENTS = [
  { id: "client", label: "Client" },
  { id: "computer", label: "Computer" },
] as const

const UNREACHABLE =
  "Outer only accepts connections from this computer right now, so there’s no address another device could use. Turn on a network option for this computer under Computers, or from the Outer icon in your menu bar, to let a phone, a browser or a computer connect."

function PairingDialog({
  open,
  title,
  description,
  busy,
  error,
  onClose,
  children,
}: {
  readonly open: boolean
  readonly title: string
  readonly description: string
  readonly busy: boolean
  readonly error?: string
  readonly onClose: () => void
  readonly children: ReactNode
}) {
  const id = useId()
  return (
    <Dialog
      isOpen={open}
      onOpenChange={(value: boolean) => {
        if (!value) onClose()
      }}
      purpose="info"
      padding={0}
      width={480}
      maxHeight="calc(100dvh - 32px)"
      aria-labelledby={id}
      aria-describedby={`${id}-description`}
      xstyle={[modalSurface.surface, p0.floatingCard, s.dialog]}
    >
      <div {...stylex.props(s.content)} aria-busy={busy || undefined}>
        <header {...stylex.props(s.header)}>
          <div {...stylex.props(s.heading)}>
            <h2 id={id} {...stylex.props(s.title)}>
              {title}
            </h2>
            <p id={`${id}-description`} {...stylex.props(s.description)}>
              {description}
            </p>
          </div>
          <IconButton
            icon="close"
            label={`Close ${title.toLowerCase()}`}
            native
            size="compact"
            onPress={onClose}
          />
        </header>
        {children}
        {error ? (
          <p role="alert" {...stylex.props(s.alert)}>
            {error}
          </p>
        ) : null}
        <footer {...stylex.props(s.footer)}>
          <Button size="settings" variant="native" onPress={onClose}>
            Done
          </Button>
        </footer>
      </div>
    </Dialog>
  )
}

function CopyableValue({
  label,
  value,
}: {
  readonly label: string
  readonly value: string
}) {
  const [copiedValue, setCopiedValue] = useState<string>()
  const copied = copiedValue === value
  return (
    <div {...stylex.props(s.well)} role="group" aria-label={label}>
      <span {...stylex.props(s.wellLabel)}>{label}</span>
      <span {...stylex.props(s.wellText)}>{value}</span>
      <Button
        size="settings"
        variant="ghost"
        onPress={() => {
          void navigator.clipboard
            ?.writeText(value)
            .then(() => setCopiedValue(value))
            .catch(() => undefined)
        }}
      >
        {copied ? "Copied" : "Copy"}
      </Button>
    </div>
  )
}

function AddressPicker({
  routes,
  route,
  panelId,
  onChoose,
}: {
  readonly routes: ReadonlyArray<DevicePairingRoute>
  readonly route: DevicePairingRoute
  readonly panelId: string
  readonly onChoose: (id: string) => void
}) {
  const [copied, setCopied] = useState<string>()
  return (
    <div {...stylex.props(s.well)} role="group" aria-label="Address">
      <span {...stylex.props(s.wellLabel)}>Address</span>
      <span {...stylex.props(s.wellPicker)}>
        <select
          {...stylex.props(s.wellSelect)}
          aria-label="Connect over"
          aria-controls={panelId}
          value={route.id}
          onChange={(event) => onChoose(event.currentTarget.value)}
        >
          {routes.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {`${candidate.address} · ${candidate.label}`}
            </option>
          ))}
        </select>
        <span aria-hidden="true" {...stylex.props(s.wellChevron)}>
          <Icon name="chevron-down" size={12} tone="inherit" />
        </span>
      </span>
      <Button
        size="settings"
        variant="ghost"
        label={`Copy ${route.address}`}
        onPress={() => {
          void navigator.clipboard
            ?.writeText(route.address)
            .then(() => setCopied(route.address))
            .catch(() => undefined)
        }}
      >
        {copied === route.address ? "Copied" : "Copy"}
      </Button>
    </div>
  )
}

function RoutePicker({
  routes,
  route,
  panelId,
  onChoose,
}: {
  readonly routes: ReadonlyArray<DevicePairingRoute>
  readonly route: DevicePairingRoute
  readonly panelId: string
  readonly onChoose: (id: string) => void
}) {
  if (routes.length < 2) return null
  return (
    <div {...stylex.props(s.picker)}>
      <select
        {...stylex.props(s.select)}
        aria-label="Connect over"
        aria-controls={panelId}
        value={route.id}
        onChange={(event) => onChoose(event.currentTarget.value)}
      >
        {routes.map((candidate) => (
          <option key={candidate.id} value={candidate.id}>
            {candidate.label}
          </option>
        ))}
      </select>
      <span aria-hidden="true" {...stylex.props(s.chevron)}>
        <Icon name="chevron-down" size={14} tone="inherit" />
      </span>
    </div>
  )
}

function PairingCode({ code }: { readonly code: string }) {
  return (
    <div {...stylex.props(s.section)}>
      <p {...stylex.props(s.sectionLabel)}>Code</p>
      <p {...stylex.props(s.code)} aria-label="Pairing code">
        {code}
      </p>
    </div>
  )
}

function PairingSteps({ kind }: { readonly kind: DevicePairingKind }) {
  return kind === "client" ? (
    <ol {...stylex.props(s.steps)}>
      <li>On a phone, scan this with the camera and open Outer.</li>
      <li>In a browser, open the link.</li>
      <li>In another app, paste the App link.</li>
    </ol>
  ) : (
    <ol {...stylex.props(s.steps)}>
      <li>
        On the new computer, open the Outer app and choose Add this computer to
        my Outer.
      </li>
      <li>Paste the link, or enter the address and code.</li>
    </ol>
  )
}

export function DevicePairingPanel({
  kind,
  routes,
  code,
  added,
  addedDetail,
}: {
  readonly kind: DevicePairingKind
  readonly routes: ReadonlyArray<DevicePairingRoute>
  readonly code: string | null
  readonly added: string | null
  readonly addedDetail?: ReactNode
}) {
  const panelId = useId()
  const [chosen, setChosen] = useState<string>()
  const route = routes.find((candidate) => candidate.id === chosen) ?? routes[0]
  if (added !== null)
    return (
      <>
        <p role="status" {...stylex.props(s.added)}>
          Added: {added}
        </p>
        {addedDetail}
      </>
    )
  if (route === undefined)
    return <p {...stylex.props(s.description)}>{UNREACHABLE}</p>
  if (code === null)
    return (
      <p role="status" {...stylex.props(s.description)}>
        Making a code…
      </p>
    )
  return (
    <>
      <div
        id={panelId}
        aria-label={routes.length > 1 ? route.label : undefined}
        {...stylex.props(s.panel)}
      >
        <div {...stylex.props(s.scan)}>
          {kind === "client" ? (
            <QrCode
              value={route.code}
              label="Code to connect a client"
              size={140}
            />
          ) : null}
          <div {...stylex.props(s.codeColumn)}>
            <PairingCode code={code} />
            <PairingSteps kind={kind} />
          </div>
        </div>
        <div {...stylex.props(s.values)}>
          {routes.length < 2 ? (
            <CopyableValue
              key={`address-${route.address}`}
              label="Address"
              value={route.address}
            />
          ) : (
            <AddressPicker
              routes={routes}
              route={route}
              panelId={panelId}
              onChoose={setChosen}
            />
          )}
          <CopyableValue
            key={`link-${route.link}`}
            label="Link"
            value={route.link}
          />
          {route.appLink === undefined ||
          route.appLink === null ||
          route.appLink === route.link ? null : (
            <CopyableValue
              key={`app-${route.appLink}`}
              label="App link"
              value={route.appLink}
            />
          )}
        </div>
        <p {...stylex.props(s.description)}>
          The code works once, for 10 minutes. Anyone who has it can{" "}
          {kind === "client"
            ? "connect a device to your account"
            : "add a computer to your account"}{" "}
          until then.
        </p>
      </div>
    </>
  )
}

export function ConnectDeviceDialog({
  open,
  kind,
  routes,
  code,
  added,
  addedDetail,
  busy,
  error,
  onKindChange,
  onClose,
}: {
  readonly open: boolean
  readonly kind: DevicePairingKind
  readonly routes: ReadonlyArray<DevicePairingRoute>
  readonly code: string | null
  readonly added: string | null
  readonly addedDetail?: ReactNode
  readonly busy: boolean
  readonly error?: string
  readonly onKindChange: (kind: DevicePairingKind) => void
  readonly onClose: () => void
}) {
  const kindPanelId = useId()
  return (
    <PairingDialog
      open={open}
      title="Connect a device"
      description="Connect a client, such as a phone or a browser, or add another computer."
      busy={busy}
      error={error}
      onClose={onClose}
    >
      <SegmentedControl
        label="Device"
        segments={KIND_SEGMENTS}
        selected={kind}
        onSelect={(id) =>
          onKindChange(id === "computer" ? "computer" : "client")
        }
        panelId={kindPanelId}
      />
      <div
        id={kindPanelId}
        role="tabpanel"
        aria-label={kind === "client" ? "Client" : "Computer"}
        {...stylex.props(s.panel)}
      >
        <DevicePairingPanel
          key={`${kind}-${code ?? ""}`}
          kind={kind}
          routes={routes}
          code={code}
          added={added}
          addedDetail={addedDetail}
        />
      </div>
    </PairingDialog>
  )
}

const INVITE_UNREACHABLE =
  "Outer only accepts connections from this computer right now, so there’s no address someone else could open. Turn on one of the Network Options in the Outer icon in your menu bar to invite someone."

export function AccountInviteDialog({
  open,
  routes,
  code,
  notice,
  busy,
  error,
  onClose,
}: {
  readonly open: boolean
  readonly routes: ReadonlyArray<DevicePairingRoute>
  readonly code: string | null
  readonly notice?: string
  readonly busy: boolean
  readonly error?: string
  readonly onClose: () => void
}) {
  const panelId = useId()
  const [chosen, setChosen] = useState<string>()
  const route = routes.find((candidate) => candidate.id === chosen) ?? routes[0]
  return (
    <PairingDialog
      open={open}
      title="Invite someone"
      description="Make a link that creates one account on this Outer. New accounts are members, not admins."
      busy={busy}
      error={error}
      onClose={onClose}
    >
      {notice === undefined ? null : (
        <p role="status" {...stylex.props(s.description)}>
          {notice}
        </p>
      )}
      {route === undefined ? (
        <p {...stylex.props(s.description)}>{INVITE_UNREACHABLE}</p>
      ) : code === null ? (
        <p role="status" {...stylex.props(s.description)}>
          Making an invite…
        </p>
      ) : (
        <>
          <RoutePicker
            routes={routes}
            route={route}
            panelId={panelId}
            onChoose={setChosen}
          />
          <div
            id={panelId}
            aria-label={routes.length > 1 ? route.label : undefined}
            {...stylex.props(s.panel)}
          >
            <div {...stylex.props(s.codeColumn)}>
              <PairingCode code={code} />
              <ol {...stylex.props(s.steps)}>
                <li>
                  Send them the link. They open it in a browser and choose a
                  username and password.
                </li>
                <li>
                  Or they open the address, choose Create an account and enter
                  the code.
                </li>
              </ol>
            </div>
            <div {...stylex.props(s.values)}>
              <CopyableValue
                key={`link-${route.link}`}
                label="Link"
                value={route.link}
              />
              <CopyableValue
                key={`address-${route.address}`}
                label="Address"
                value={route.address}
              />
            </div>
            <p {...stylex.props(s.description)}>
              The invite works once, for 24 hours. Anyone who has it can create
              an account on this Outer until then.
            </p>
          </div>
        </>
      )}
    </PairingDialog>
  )
}
