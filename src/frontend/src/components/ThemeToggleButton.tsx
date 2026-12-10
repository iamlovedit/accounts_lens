import { Button, Tooltip } from 'antd'
import { Icon } from '@/components/Brand'
import { themeModeLabel, useThemeStore, type ThemeMode } from '@/stores/theme'

const themeIcon: Record<ThemeMode, string> = {
  system: 'monitor',
  light: 'sun',
  dark: 'moon',
}

export function ThemeToggleButton({ className }: { className?: string }) {
  const mode = useThemeStore((state) => state.mode)
  const cycle = useThemeStore((state) => state.cycleMode)
  const label = `主题：${themeModeLabel[mode]}（点击切换）`
  return (
    <Tooltip title={label}>
      <Button
        type="text"
        className={className}
        aria-label={label}
        icon={<Icon name={themeIcon[mode]} />}
        onClick={cycle}
      />
    </Tooltip>
  )
}
