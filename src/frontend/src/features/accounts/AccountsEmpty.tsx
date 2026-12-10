import { Button, Empty, Space } from 'antd'
import { platformName } from '@/features/accounts/platforms'

interface AccountsEmptyProps {
  query: string
  isStarred: boolean
  isSsh: boolean
  provider?: string
  onClearSearch: () => void
  onShowAll: () => void
  onAdd: () => void
}

export function AccountsEmpty({
  query,
  isStarred,
  isSsh,
  provider,
  onClearSearch,
  onShowAll,
  onAdd,
}: AccountsEmptyProps) {
  const trimmed = query.trim()
  if (trimmed) {
    return (
      <Empty
        description={
          <>
            <div>未找到与「{trimmed}」匹配的条目</div>
            <p className="empty-hint">可尝试其他关键词，或查看全部账号</p>
          </>
        }
      >
        <Space wrap>
          <Button type="primary" onClick={onClearSearch}>
            清空搜索
          </Button>
          <Button onClick={onShowAll}>查看全部账号</Button>
        </Space>
      </Empty>
    )
  }
  if (isStarred) {
    return (
      <Empty
        description={
          <>
            <div>还没有星标账号</div>
            <p className="empty-hint">点击任意条目的星标即可收藏常用凭据</p>
          </>
        }
      >
        <Button onClick={onShowAll}>查看全部账号</Button>
      </Empty>
    )
  }
  if (isSsh) {
    return (
      <Empty description="还没有 SSH 密钥">
        <Space wrap>
          <Button type="primary" onClick={onAdd}>
            添加 SSH 密钥
          </Button>
          <Button onClick={onShowAll}>查看全部账号</Button>
        </Space>
      </Empty>
    )
  }
  if (provider) {
    const name = platformName(provider)
    return (
      <Empty description={`还没有 ${name} 账号`}>
        <Space wrap>
          <Button type="primary" onClick={onAdd}>
            添加 {name} 账号
          </Button>
          <Button onClick={onShowAll}>查看全部账号</Button>
        </Space>
      </Empty>
    )
  }
  return (
    <Empty description="没有匹配的账号">
      <Button onClick={onShowAll}>查看全部账号</Button>
    </Empty>
  )
}
