import * as stylex from "@stylexjs/stylex"

import { themeVars } from "#theme-vars.stylex"

export const themeProfileEditorStyles = stylex.create({
  root: {
    minWidth: 0,
  },
  fieldset: {
    borderColor: themeVars.borderBase,
    borderRadius: 8,
    borderStyle: "solid",
    borderWidth: 1,
    margin: 0,
    minWidth: 0,
    padding: 16,
  },
  colorFieldset: {
    borderColor: themeVars.borderBase,
    borderRadius: 8,
    borderStyle: "solid",
    borderWidth: 1,
    margin: 0,
    minWidth: 0,
    padding: 12,
  },
  legend: {
    paddingInline: 4,
  },
  diagnosticList: {
    listStylePosition: "inside",
    marginBlock: 4,
    padding: 0,
  },
  diagnosticError: {
    color: themeVars.criticalForeground,
  },
  diagnosticWarning: {
    color: themeVars.attentionForeground,
  },
  disabledMessage: {
    color: themeVars.foregroundMuted,
  },
  diffRoot: {
    maxWidth: "100%",
    overflowX: "auto",
  },
  diffTable: {
    borderCollapse: "collapse",
    color: themeVars.foregroundBase,
    width: "100%",
  },
  diffCaption: {
    captionSide: "top",
    fontWeight: 600,
    paddingBlock: 8,
    textAlign: "start",
  },
  diffColumnHeader: {
    borderBottomColor: themeVars.borderBase,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    paddingBlock: 8,
    paddingInline: 12,
    textAlign: "start",
  },
  diffRowHeader: {
    borderBottomColor: themeVars.borderBase,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    fontWeight: 500,
    paddingBlock: 8,
    paddingInline: 12,
    textAlign: "start",
  },
  diffCell: {
    borderBottomColor: themeVars.borderBase,
    borderBottomStyle: "solid",
    borderBottomWidth: 1,
    paddingBlock: 8,
    paddingInline: 12,
    textAlign: "start",
  },
  diffEmpty: {
    color: themeVars.foregroundMuted,
  },
})
