import { useAction, useResource } from "@outer/constellation/react-dom"
import {
  Button,
  ChoiceInput,
  ProgressBar,
  SettingsGroup,
  SettingsRow,
  Stack,
} from "@outer/ui-react"
import { type ReactNode, useState } from "react"
import {
  CreationCatalogResource,
  type AccountFolderEntry,
} from "#creation-data"
import { formatFileSize } from "#internal/folder-explorer-store"
import {
  VolumeMoveAction,
  VolumeMoveProgressResource,
  VolumePlacementResource,
  pauseVolumeMove,
  type VolumeMove,
  type VolumeMoveProgress,
} from "#internal/volume-move"

const isMoving = (
  move: VolumeMove,
  progress: VolumeMoveProgress | null | undefined,
) => progress?.operationId === move.operationId

function moveText(
  move: VolumeMove,
  name: string,
  progress: VolumeMoveProgress | null | undefined,
) {
  if (progress && isMoving(move, progress)) {
    if (progress.phase === "switching")
      return {
        title: "Making " + name + " the host",
        description: progress.reconnecting
          ? "Reconnecting…"
          : "Checking every file before the change.",
      }
    return {
      title: "Copying to " + name,
      description: progress.reconnecting
        ? "Reconnecting…"
        : (progress.copiedBytes > 0
            ? formatFileSize(progress.copiedBytes) + " checked. "
            : "") +
          "Keep Outer open to finish a host change. Copies can continue in the background.",
    }
  }
  if (move.state === "switching")
    return {
      title: "The move to " + name + " is unfinished",
      description: "This Volume accepts no changes until you finish or cancel.",
    }
  if (move.state === "ready")
    return {
      title: name + " has a complete copy",
      description: "Make it the host, or keep it as a verified replica.",
    }
  return {
    title: "The copy on " + name + " is incomplete",
    description:
      "This computer catches up automatically when it can reach the host.",
  }
}

export function VolumeMoveSettings({
  folder,
}: {
  readonly folder: AccountFolderEntry
}) {
  const { folderId } = folder
  const placed = useResource(VolumePlacementResource, { folderId })
  const watched = useResource(VolumeMoveProgressResource, { folderId })
  const catalog = useResource(CreationCatalogResource, {
    refreshKey: "volume-move",
  })
  const action = useAction(VolumeMoveAction)
  const [destination, setDestination] = useState("")
  const [before, setBefore] = useState<unknown>(action.state.latest)
  if (placed.status === "failed")
    return (
      <SettingsGroup label="Host and copies" variant="page">
        <SettingsRow
          variant="page"
          title="The host and copies could not be loaded"
          control={{ kind: "value", value: "" }}
        />
      </SettingsGroup>
    )
  if (placed.status !== "ready" && placed.status !== "refreshing") return null
  const { writer, moves, acceptsMoves } = placed.value
  const progress =
    watched.status === "ready" || watched.status === "refreshing"
      ? watched.value
      : undefined
  const computers =
    catalog.status === "ready" || catalog.status === "refreshing"
      ? catalog.value.computers
      : []
  const nameOf = (computerId: string) =>
    computers.find((item) => item.computerId === computerId)?.name ??
    folder.locations?.find((item) => item.computerId === computerId)
      ?.displayName ??
    "Unknown computer"
  const choices = computers
    .filter(
      (item) =>
        item.computerId !== writer &&
        !moves.some((move) => move.destination === item.computerId),
    )
    .map((item) => ({
      value: item.computerId,
      label: item.thisComputer ? item.name + " (This computer)" : item.name,
    }))
  const chosen = choices.some((item) => item.value === destination)
    ? destination
    : ""
  const switching = moves.some((move) => move.state === "switching")
  const offered = acceptsMoves && !switching && !progress && choices.length > 0
  const latest = action.state.latest
  const settled = latest !== before ? latest : undefined
  const busy =
    Boolean(progress) ||
    action.state.active.length > 0 ||
    action.state.queued.length > 0
  const failure =
    settled?._tag === "expected-failure"
      ? settled.presentation.label
      : undefined
  const result =
    !busy && settled?._tag === "succeeded" ? settled.value : undefined
  const run = (input: Parameters<typeof action.execute>[0]) => {
    setBefore(latest)
    setDestination("")
    action.execute(input)
  }
  if (!offered && moves.length === 0 && !progress && !failure && !result)
    return null
  const buttons = (nodes: ReactNode) => ({
    kind: "custom" as const,
    node: (
      <Stack direction="row" gap="tight" wrap>
        {nodes}
      </Stack>
    ),
  })
  return (
    <SettingsGroup label="Host and copies" variant="page">
      {progress &&
      !moves.some((move) => move.operationId === progress.operationId) ? (
        <SettingsRow
          variant="page"
          title={"Copying to " + nameOf(progress.destination)}
          description="Checking both computers."
          control={{ kind: "value", value: "" }}
          footer={
            <ProgressBar
              label={"Copying to " + nameOf(progress.destination)}
              indeterminate
              fullWidth
            />
          }
        />
      ) : null}
      {moves.map((move) => {
        const moving = isMoving(move, progress)
        const text = moveText(move, nameOf(move.destination), progress)
        const { operationId } = move
        const cancel = (label: string) => (
          <Button
            variant="ghost"
            disabled={busy && !moving}
            onPress={() => run({ folderId, step: "cancel", operationId })}
          >
            {label}
          </Button>
        )
        const proceed = (label: string, changeHost: boolean) => (
          <Button
            variant="native"
            disabled={busy}
            onPress={() =>
              run({
                folderId,
                step: "continue",
                operationId,
                destination: move.destination,
                changeHost,
              })
            }
          >
            {label}
          </Button>
        )
        return (
          <SettingsRow
            variant="page"
            key={operationId}
            title={text.title}
            description={text.description}
            wrapDescription
            control={buttons(
              moving ? (
                progress?.phase === "switching" ? null : (
                  <>
                    <Button
                      variant="native"
                      onPress={() => pauseVolumeMove(folderId)}
                    >
                      Copy in background
                    </Button>
                    {cancel("Cancel copy")}
                  </>
                )
              ) : move.state === "copying" ? (
                <>
                  {proceed("Check progress", false)}
                  {cancel("Cancel copy")}
                </>
              ) : move.state === "switching" ? (
                <>
                  {proceed("Finish move", true)}
                  {cancel("Cancel move")}
                </>
              ) : (
                <>
                  {acceptsMoves ? proceed("Make host", true) : null}
                  {cancel("Stop using this copy")}
                </>
              ),
            )}
            {...(moving
              ? {
                  footer: (
                    <ProgressBar label={text.title} indeterminate fullWidth />
                  ),
                }
              : {})}
          />
        )
      })}
      {offered ? (
        <ChoiceInput
          label="Move or copy to"
          presentation="settings-page"
          value={chosen}
          onValueChange={setDestination}
          disabled={busy}
          choices={choices}
        />
      ) : null}
      {offered && chosen !== "" ? (
        <SettingsRow
          variant="page"
          title={"Move " + folder.displayName + " to " + nameOf(chosen) + "?"}
          description={
            "Files are copied and checked first. Then " +
            nameOf(chosen) +
            " becomes the host and " +
            nameOf(writer) +
            " stops accepting changes. Spaces keep the same alias and access."
          }
          wrapDescription
          control={buttons(
            <>
              <Button
                variant="native"
                disabled={busy}
                onPress={() =>
                  run({
                    folderId,
                    step: "start",
                    destination: chosen,
                    changeHost: true,
                  })
                }
              >
                Move
              </Button>
              <Button
                variant="ghost"
                disabled={busy}
                onPress={() =>
                  run({
                    folderId,
                    step: "start",
                    destination: chosen,
                    changeHost: false,
                  })
                }
              >
                Copy only
              </Button>
              <Button variant="ghost" onPress={() => setDestination("")}>
                Cancel
              </Button>
            </>,
          )}
        />
      ) : null}
      {failure ? (
        <div role="alert">
          <SettingsRow
            variant="page"
            title="The last step did not finish"
            description={failure}
            wrapDescription
            control={{ kind: "value", value: "" }}
          />
        </div>
      ) : null}
      {result?.outcome === "moved" ? (
        <div role="status">
          <SettingsRow
            variant="page"
            title={nameOf(result.destination) + " is now the host"}
            control={{ kind: "value", value: "" }}
          />
        </div>
      ) : null}
    </SettingsGroup>
  )
}
