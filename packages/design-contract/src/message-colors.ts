export const hasDarkMessageForeground = (color: string | undefined): boolean =>
  color === "#f9a341" ||
  color === "#ffd63d" ||
  color === "#a8dc4a" ||
  color === "#35c7b5" ||
  color === "#55c2fb" ||
  color === "#a594f5" ||
  color === "#9aadc2" ||
  color === "#f0eee9"

export const messageForegroundColor = (color: string | undefined): string =>
  hasDarkMessageForeground(color) ? "#2b1b0b" : "#ebebeb"
