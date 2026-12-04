import * as stylex from "@stylexjs/stylex"
import { Button } from "#components/button/button"
import { styles as s } from "#components/not-found-page/not-found-page.stylex"
import { OuterLogo } from "#icons/outer-logo/outer-logo"

export function NotFoundPage({
  title,
  action,
}: {
  readonly title: string
  readonly action?: { readonly label: string; readonly onPress: () => void }
}) {
  return (
    <div {...stylex.props(s.page)} data-outer-not-found="">
      <OuterLogo size={72} />
      <h1 {...stylex.props(s.title)}>{title}</h1>
      {action === undefined ? null : (
        <Button variant="solid" size="startup" onPress={action.onPress}>
          {action.label}
        </Button>
      )}
    </div>
  )
}
