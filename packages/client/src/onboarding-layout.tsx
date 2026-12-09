import {
  OnboardingContinuationContent,
  type OnboardingContinuation,
} from "#onboarding-continuation"
import { updateStatusLine } from "#app-settings"
import type { AppSettingsUpdates } from "#internal/app-settings-contract"
import {
  AppSettingsGeneralUpdateAction,
  AppSettingsUpdatesRunAction,
  OuterAppSettingsResource,
} from "#internal/app-settings"
import { useAction, useResource } from "@outer/constellation/react-dom"
import { useState, type ReactNode } from "react"
import ottoAvatar from "@outer/client/otto-avatar.png"
import {
  Composer,
  Button,
  FormDialog,
  FormDialogRow,
  IconButton,
  OnboardingAccentTheme,
  OnboardingTransition,
  ProgressBar,
  SpaceThreadPane,
  TextInput,
  TitleTrigger,
  Transcript,
  WindowBackground,
  WorkspaceLayout,
} from "@outer/ui-react"

function OnboardingUpdatesRow({
  updates,
}: {
  readonly updates: AppSettingsUpdates
}) {
  const run = useAction(AppSettingsUpdatesRunAction)
  const updateReady =
    updates.status === "available" ||
    updates.status === "downloaded" ||
    updates.status === "download-failed" ||
    updates.status === "install-failed"
  const restartReady =
    updates.status === "downloaded" || updates.status === "install-failed"
  const downloadPercent =
    updates.status === "downloading" &&
    updates.downloadPercent !== undefined &&
    updates.downloadPercent > 0 &&
    updates.downloadPercent < 100
      ? updates.downloadPercent
      : undefined
  const pending =
    run.state.active.length > 0 ||
    run.state.queued.length > 0 ||
    updates.restarting === true ||
    updates.status === "checking" ||
    updates.status === "downloading"
  return (
    <FormDialogRow
      label={`Version ${updates.currentVersion}`}
      description={
        run.state.latest._tag === "expected-failure"
          ? "The update could not be started. Please try again."
          : updateStatusLine(updates)
      }
    >
      {updates.status === "unavailable" ? null : (
        <>
          {updateReady && !pending ? (
            <IconButton
              icon="refresh"
              label="Check for updates"
              native
              round
              size="compact"
              onPress={() => run.execute({ version: 1, step: "check" })}
            />
          ) : null}
          {downloadPercent === undefined ? (
            <Button
              variant="native"
              size="settings"
              disabled={pending}
              loading={pending}
              onPress={() =>
                run.execute({
                  version: 1,
                  step: updateReady ? "install" : "check",
                })
              }
            >
              {restartReady
                ? "Restart"
                : updateReady
                  ? "Update"
                  : "Check for updates"}
            </Button>
          ) : (
            <ProgressBar
              value={downloadPercent}
              label="Downloading the update"
            />
          )}
        </>
      )}
    </FormDialogRow>
  )
}

function ReleaseServerDialog({
  address,
  updates,
  pending,
  refused,
  onClose,
  onSave,
}: {
  readonly address: string
  readonly updates: AppSettingsUpdates | undefined
  readonly pending: boolean
  readonly refused: boolean
  readonly onClose: () => void
  readonly onSave: (address: string) => void
}) {
  const [draft, setDraft] = useState(address)
  const next = draft.trim()
  return (
    <FormDialog
      title="Release server"
      description="Where this Local build gets its plugins and updates. Outer restarts to use a new one."
      busy={pending}
      pending={pending}
      ready={next !== ""}
      submitLabel="Save"
      pendingLabel="Saving"
      error={
        refused
          ? "Use https://, or http:// to this computer or a Tailscale address."
          : undefined
      }
      onClose={onClose}
      onSubmit={() => (next === address ? onClose() : onSave(next))}
    >
      <TextInput
        label="Release server"
        placeholder="http://127.0.0.1:47100/"
        value={draft}
        disabled={pending}
        onValueChange={setDraft}
      />
      {updates === undefined ? null : (
        <OnboardingUpdatesRow updates={updates} />
      )}
    </FormDialog>
  )
}

function OnboardingTitle({
  name,
  avatar,
}: {
  readonly name: string
  readonly avatar: string
}) {
  const settings = useResource(OuterAppSettingsResource, { version: 1 })
  const update = useAction(AppSettingsGeneralUpdateAction)
  const latest = update.state.latest
  const latestExecution = latest._tag === "none" ? null : latest.executionId
  const [sentAfter, setSentAfter] = useState<typeof latestExecution>()
  const [open, setOpen] = useState(false)
  const record =
    settings.status === "ready" || settings.status === "refreshing"
      ? settings.value
      : undefined
  const releaseServer =
    record?.managed?.releaseServer === undefined &&
    record?.general.updateChannel === "local"
      ? record.releaseServer
      : undefined
  const answered = sentAfter !== undefined && latestExecution !== sentAfter
  const pending =
    update.state.active.length > 0 || update.state.queued.length > 0
  if (answered && latest._tag === "succeeded") {
    setSentAfter(undefined)
    setOpen(false)
  }
  return (
    <>
      <TitleTrigger
        label={name}
        avatar={avatar}
        onPress={releaseServer === undefined ? undefined : () => setOpen(true)}
      />
      {open && releaseServer !== undefined ? (
        <ReleaseServerDialog
          address={releaseServer.address}
          updates={record?.updates}
          pending={pending}
          refused={answered && latest._tag === "expected-failure"}
          onClose={() => {
            setSentAfter(undefined)
            setOpen(false)
          }}
          onSave={(address) => {
            setSentAfter(latestExecution)
            update.execute({
              version: 1,
              patch: { releaseServerAddress: address },
            })
          }}
        />
      ) : null}
    </>
  )
}

export function OnboardingLayout({
  children,
  continuation,
  name = "Otto",
  avatar = ottoAvatar,
  accent = "#55c2fb",
  step,
  leaving = false,
}: {
  readonly continuation?: OnboardingContinuation
  readonly children: ReactNode
  readonly name?: string
  readonly avatar?: string
  readonly accent?: string
  readonly step: number
  readonly leaving?: boolean
}) {
  if (continuation)
    return (
      <OnboardingContinuationContent
        continuation={continuation}
        step={step}
        name={name}
        avatar={avatar}
        accent={accent}
        leaving={leaving}
      >
        {children}
      </OnboardingContinuationContent>
    )
  const desktop =
    document.documentElement.getAttribute("data-outer-platform") === "desktop"
  return (
    <OnboardingAccentTheme color={accent}>
      <OnboardingTransition leaving={leaving}>
        <WindowBackground label="Outer onboarding">
          <WorkspaceLayout
            surface={desktop ? "material" : "canvas"}
            titlebarInset={desktop}
          >
            <SpaceThreadPane
              label={name}
              followSignal={step}
              repeatArrivals
              header={<OnboardingTitle name={name} avatar={avatar} />}
              composer={
                <Composer
                  label={`Message ${name}`}
                  senderColor={accent}
                  value=""
                  onValueChange={() => undefined}
                  onSubmit={() => undefined}
                  onAttach={() => undefined}
                  onVoice={() => undefined}
                  disabled
                />
              }
            >
              <Transcript label="Onboarding conversation" gap={0}>
                {children}
              </Transcript>
            </SpaceThreadPane>
          </WorkspaceLayout>
        </WindowBackground>
      </OnboardingTransition>
    </OnboardingAccentTheme>
  )
}
