import { NotFoundPage } from "@outer/ui-react"

import { OuterClientRoutePresentationOutlet } from "#internal/route-presentation"

export function ClientRouteCatalogShell(props: {
  readonly backgroundSpace?: string
  readonly hidden?: boolean
  readonly home?: { readonly name: string; readonly onOpen: () => void }
}) {
  const home = props.home
  return (
    <OuterClientRoutePresentationOutlet
      backgroundSpace={props.backgroundSpace}
      hidden={props.hidden}
      shell={
        <NotFoundPage
          title="Page not found"
          action={
            home === undefined
              ? undefined
              : { label: `Back to ${home.name}`, onPress: home.onOpen }
          }
        />
      }
    />
  )
}
