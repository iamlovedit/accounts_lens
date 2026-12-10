import { Alert } from 'antd'
import { useOnlineStatus } from '@/hooks/useOnlineStatus'

export function OfflineBanner() {
  const online = useOnlineStatus()
  if (online) return null
  return (
    <Alert
      type="warning"
      showIcon
      role="status"
      title="当前网络连接已断开，恢复连接后可继续读取与保存。"
    />
  )
}
