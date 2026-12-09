import { theme } from 'antd'
import type { ThemeConfig } from 'antd'

export type ColorScheme = 'light' | 'dark'

interface Palette {
  bg: string
  surface: string
  raised: string
  field: string
  line: string
  lineStrong: string
  text: string
  muted: string
  dim: string
  placeholder: string
  accent: string
  accentHover: string
  accentActive: string
  accentInk: string
  accentSoft: string
  accentSoftHover: string
  accentLine: string
  warn: string
  error: string
  info: string
}

/**
 * Quiet neutral surfaces, one pine-green accent and three status colours.
 * Keep both schemes in sync with the custom properties at the top of App.css.
 */
export const palettes: Record<ColorScheme, Palette> = {
  light: {
    bg: '#f6f5f1',
    surface: '#ffffff',
    raised: '#f0efea',
    field: '#ffffff',
    line: '#e4e2da',
    lineStrong: '#cfccc2',
    text: '#1b1d1a',
    muted: '#5a5e57',
    dim: '#6a6e66',
    placeholder: '#71756d',
    accent: '#0b6e4f',
    accentHover: '#0e8560',
    accentActive: '#095a41',
    accentInk: '#ffffff',
    accentSoft: '#e6f2ec',
    accentSoftHover: '#d8ebe1',
    accentLine: '#b9dccb',
    warn: '#a16207',
    error: '#c0362c',
    info: '#1d6fb8',
  },
  dark: {
    bg: '#0f1110',
    surface: '#171a18',
    raised: '#1f2321',
    field: '#121514',
    line: '#272c29',
    lineStrong: '#3a403c',
    text: '#e8ebe6',
    muted: '#a3aaa2',
    dim: '#858c84',
    placeholder: '#6f766e',
    accent: '#4cc38a',
    accentHover: '#6bd3a0',
    accentActive: '#3aa873',
    accentInk: '#06231a',
    accentSoft: '#15291f',
    accentSoftHover: '#1a3427',
    accentLine: '#23493a',
    warn: '#e0b252',
    error: '#ff7b72',
    info: '#79c0ff',
  },
}

/** Interface text. System faces only, so a self-hosted install never fetches a font. */
export const sans =
  "Inter, system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

/** Credentials, fingerprints, codes and timestamps: data that is compared character by character. */
export const mono =
  "ui-monospace, SFMono-Regular, 'SF Mono', 'Cascadia Mono', Menlo, Consolas, 'Liberation Mono', 'PingFang SC', 'Microsoft YaHei', monospace"

export function createTheme(scheme: ColorScheme): ThemeConfig {
  const palette = palettes[scheme]
  const dark = scheme === 'dark'
  const elevated = dark ? palette.raised : palette.surface
  return {
    algorithm: dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    token: {
      colorPrimary: palette.accent,
      colorPrimaryHover: palette.accentHover,
      colorPrimaryActive: palette.accentActive,
      colorPrimaryBg: palette.accentSoft,
      colorPrimaryBgHover: palette.accentSoftHover,
      colorPrimaryBorder: palette.accentLine,
      colorPrimaryBorderHover: palette.accent,
      colorPrimaryText: palette.accent,
      colorPrimaryTextHover: palette.accentHover,
      colorSuccess: palette.accent,
      colorSuccessBg: palette.accentSoft,
      colorSuccessBorder: palette.accentLine,
      colorInfo: palette.info,
      colorWarning: palette.warn,
      colorError: palette.error,
      colorLink: palette.accent,
      colorLinkHover: palette.accentHover,
      colorLinkActive: palette.accentActive,
      colorTextBase: palette.text,
      colorTextPlaceholder: palette.placeholder,
      colorBgBase: palette.bg,
      colorBgLayout: palette.bg,
      colorBgContainer: palette.surface,
      colorBgElevated: elevated,
      colorBorder: palette.lineStrong,
      colorBorderSecondary: palette.line,
      colorFillSecondary: palette.raised,
      colorFillQuaternary: palette.raised,
      borderRadius: 8,
      controlHeight: 36,
      lineWidth: 1,
      fontFamily: sans,
      fontFamilyCode: mono,
      fontSize: 14,
    },
    components: {
      Button: {
        primaryColor: palette.accentInk,
        primaryShadow: 'none',
        defaultShadow: 'none',
        dangerShadow: 'none',
        defaultBg: palette.surface,
        defaultColor: palette.text,
        defaultBorderColor: palette.lineStrong,
        defaultHoverBg: palette.raised,
        defaultHoverBorderColor: palette.lineStrong,
        defaultHoverColor: palette.text,
        defaultActiveBg: palette.raised,
        defaultActiveBorderColor: palette.dim,
        defaultActiveColor: palette.text,
        textTextColor: palette.muted,
        textTextHoverColor: palette.text,
        textHoverBg: palette.raised,
        fontWeight: 500,
      },
      Input: {
        colorBgContainer: palette.field,
        activeBg: palette.field,
        hoverBg: palette.field,
        addonBg: palette.raised,
        activeBorderColor: palette.accent,
        hoverBorderColor: palette.dim,
        activeShadow: '0 0 0 3px ' + palette.accentSoft,
      },
      Select: {
        colorBgContainer: palette.field,
        colorBgElevated: elevated,
        optionSelectedBg: palette.accentSoft,
        activeBorderColor: palette.accent,
        hoverBorderColor: palette.dim,
        activeOutlineColor: palette.accentSoft,
      },
      Segmented: {
        trackBg: palette.raised,
        trackPadding: 3,
        itemColor: palette.muted,
        itemHoverColor: palette.text,
        itemHoverBg: 'transparent',
        itemSelectedBg: dark ? palette.lineStrong : palette.surface,
        itemSelectedColor: palette.text,
      },
      Table: {
        headerBg: palette.surface,
        headerColor: palette.dim,
        headerSplitColor: 'transparent',
        borderColor: palette.line,
        rowHoverBg: palette.raised,
      },
      Modal: {
        contentBg: palette.surface,
        headerBg: palette.surface,
        footerBg: palette.surface,
        titleColor: palette.text,
        titleFontSize: 17,
      },
      Drawer: { colorBgElevated: palette.surface },
      Tabs: {
        inkBarColor: palette.accent,
        itemColor: palette.muted,
        itemHoverColor: palette.text,
        itemActiveColor: palette.text,
        itemSelectedColor: palette.text,
      },
      Pagination: { itemBg: 'transparent', itemActiveBg: palette.accentSoft },
      Descriptions: {
        labelColor: palette.dim,
        contentColor: palette.text,
        titleColor: palette.dim,
      },
      Tag: { defaultBg: palette.raised, defaultColor: palette.muted },
      Skeleton: {
        gradientFromColor: palette.raised,
        gradientToColor: palette.line,
      },
      Dropdown: { colorBgElevated: elevated },
      Tooltip: dark
        ? { colorBgSpotlight: palette.lineStrong, colorTextLightSolid: palette.text }
        : {},
    },
  }
}
