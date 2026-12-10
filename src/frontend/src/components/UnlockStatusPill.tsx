import { Tooltip } from 'antd'
import { Icon } from '@/components/Brand'
import { useUnlockRemaining } from '@/hooks/useUnlockRemaining'

export function UnlockStatusPill({ variant = 'header' }: { variant?: 'header' | 'drawer' }) {
  const remaining = useUnlockRemaining()
  if (!remaining) return null

  const pill = (
    <span className="unlock-pill" aria-label={`凭据库已解锁，剩余 ${remaining}`}>
      <Icon name="unlock" />
      <span className="unlock-pill-label">已解锁</span>
      {remaining}
    </span>
  )

  if (variant === 'drawer') {
    return <div className="drawer-unlock-bar">{pill}</div>
  }

  return <Tooltip title="当前会话凭据库已解锁，过期前可直接查看与复制凭据">{pill}</Tooltip>
}
