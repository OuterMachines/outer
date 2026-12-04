import {
  makeCreationGatewayCommand,
  type CreationCommand,
  type CreationResult,
} from "#creation-data"
import type { ClientGatewayFetch } from "#internal/gateway-request"
import { Effect } from "effect"

export const makeDesktopCreationCommand = (input: {
  readonly request: ClientGatewayFetch
  readonly folderPicker: boolean
  readonly chooseFolder: () => Promise<CreationResult>
  readonly readExecutionSettings?: Parameters<
    typeof makeCreationGatewayCommand
  >[0]["readExecutionSettings"]
}) => {
  const gateway = makeCreationGatewayCommand({
    request: input.request,
    ...(input.readExecutionSettings === undefined
      ? {}
      : { readExecutionSettings: input.readExecutionSettings }),
  })
  return (command: CreationCommand): Promise<CreationResult> =>
    command.kind === "choose-folder"
      ? input.chooseFolder()
      : Effect.runPromise(
          gateway(command).pipe(
            Effect.map(
              (result): CreationResult =>
                result.kind === "catalog"
                  ? {
                      ...result,
                      catalog: {
                        ...result.catalog,
                        folderPicker: input.folderPicker,
                      },
                    }
                  : result.kind === "account-folders" && !input.folderPicker
                    ? {
                        ...result,
                        list: {
                          ...result.list,
                          folders: result.list.folders.map(
                            ({ localFolder: _elsewhere, ...folder }) => folder,
                          ),
                        },
                      }
                    : result.kind === "space-folder" && !input.folderPicker
                      ? { ...result, path: null }
                      : result,
            ),
          ),
        )
}
