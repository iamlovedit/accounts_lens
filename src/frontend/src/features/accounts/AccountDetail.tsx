import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Alert, App, Button, Empty, Pagination, Segmented, Skeleton, Space, Tabs } from 'antd'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Icon } from '@/components/Brand'
import { QueryError } from '@/components/QueryError'
import { getAccount, history, type Account } from '@/lib/api/accounts'
import { CredentialKind, VaultAccountKind } from '@/generated/enums.generated'
import { AccountDrawer } from '@/features/accounts/AccountDrawer'
import { Logo } from '@/features/accounts/AccountControls'
import { CurrentCredentials, HistoryRows } from '@/features/accounts/AccountVersions'
import { platformName } from '@/features/accounts/platforms'
import { CredentialDialog, type CredentialAction } from '@/features/accounts/CredentialDialog'
import { kindLabel } from '@/features/accounts/versions'
import { useUnlockRemaining } from '@/hooks/useUnlockRemaining'

const filters = [
  { label: '全部', value: 'all' as const },
  ...[CredentialKind.LoginName, CredentialKind.Password, CredentialKind.Totp].map((value) => ({
    label: kindLabel[value],
    value,
  })),
]
type Filter = (typeof filters)[number]['value']

export function AccountDetail({
  id,
  historyOpen,
  providers,
  saved,
  close,
  star,
  starPending,
}: {
  id: string
  historyOpen: boolean
  providers: string[]
  saved: () => void
  close: () => void
  star: (account: Account) => ReactNode
  starPending: boolean
}) {
  const [editing, setEditing] = useState<Account | null>(null)
  const [current, setCurrent] = useState(!historyOpen)
  const [page, setPage] = useState(1)
  const [filter, setFilter] = useState<Filter>('all')
  const [expanded, setExpanded] = useState(false)
  const [action, setAction] = useState<CredentialAction | null>(null)
  const [copied, setCopied] = useState<{ key: string; label: string }>()
  const timer = useRef<number | undefined>(undefined)
  const unlockRemaining = useUnlockRemaining()
  useEffect(() => () => window.clearTimeout(timer.current), [])
  function copiedVersion(key: string, label: string) {
    setCopied({ key, label })
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setCopied(undefined), 1800)
  }
  const client = useQueryClient()
  const { message } = App.useApp()
  const query = useQuery({
    queryKey: ['account', id],
    queryFn: ({ signal }) => getAccount(id, signal),
    meta: { errorPresentation: 'local' },
  })
  const a = query.data
  const ssh = a?.kind === VaultAccountKind.SshKey
  const kind = current || ssh || filter === 'all' ? undefined : filter
  const number = current ? 1 : page
  const versions = useQuery({
    queryKey: ['account', id, 'versions', current, number, kind ?? 'all'],
    queryFn: ({ signal }) => history(id, number, current, signal, kind),
    placeholderData: (previousData, previousQuery) =>
      !current && previousQuery?.queryKey[3] === false ? previousData : undefined,
    meta: { errorPresentation: 'local' },
  })
  const outdated = versions.data?.items.some(
    (v) => typeof v.isCurrent !== 'boolean' || (kind && v.kind !== kind),
  )
  const data = outdated ? undefined : versions.data
  const positions = useRef({ current: 0, history: 0 })
  const tab = current ? 'current' : 'history'
  const panel = useRef<HTMLDivElement | null>(null)
  const restore = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return
      panel.current = node
      const offset = positions.current[tab]
      node.scrollTop = offset
      // Segmented and pagination finish measuring after the tab mounts.
      const frame = requestAnimationFrame(() => {
        node.scrollTop = offset
      })
      return () => {
        cancelAnimationFrame(frame)
        panel.current = null
      }
    },
    [tab],
  )
  function goTo(next: number) {
    if (panel.current) panel.current.scrollTop = 0
    positions.current.history = 0
    setPage(next)
  }
  function purged() {
    setAction(null)
    if (data?.items.length === 1 && page > 1) goTo(page - 1)
    void client.invalidateQueries({ queryKey: ['account', id, 'versions'] })
    void message.success('已清除该历史版本')
  }
  const title = ssh ? 'SSH 密钥详情' : '账号详情'
  const heading = a ? (
    <div className="account-heading">
      <Logo platform={a.provider} />
      <div>
        <span className="account-name">{a.displayName}</span>
        <small>{ssh ? 'SSH 密钥' : platformName(a.provider ?? '')}</small>
      </div>
      {star(a)}
    </div>
  ) : (
    title
  )
  const copyingKey =
    action?.type === 'copy'
      ? action.version.id
      : action?.type === 'copyPublic'
        ? action.version.id + ':public'
        : undefined
  const body = (
    <div
      className="account-scroll"
      ref={restore}
      onScroll={(event) => {
        positions.current[tab] = event.currentTarget.scrollTop
      }}
    >
      <span className="sr" role="status" aria-live="polite">
        {copied ? '已复制' + copied.label : ''}
      </span>
      {query.isError && <QueryError error={query.error} onRetry={() => void query.refetch()} />}
      {!current && a && !ssh && (
        <Segmented<Filter>
          block
          aria-label="凭据类型"
          options={filters}
          value={filter}
          onChange={(value) => {
            setFilter(value)
            goTo(1)
          }}
        />
      )}
      {versions.isError && (
        <QueryError error={versions.error} onRetry={() => void versions.refetch()} />
      )}
      {outdated && <Alert type="warning" title="请更新后端后查看凭据版本。" />}
      {(query.isPending || (versions.isPending && !data)) && <Skeleton active />}
      {current && a && !query.isPending && !versions.isPending && (
        <CurrentCredentials
          account={a}
          items={data?.items ?? []}
          open={(next) => {
            if (next.type === 'copy' || next.type === 'copyPublic') setCopied(undefined)
            setAction(next)
          }}
          copied={copied?.key}
          copying={copyingKey}
          expanded={expanded}
          toggleNote={() => setExpanded((v) => !v)}
        />
      )}
      {!current && data && (
        <div className={versions.isPlaceholderData ? 'history-fetching' : undefined}>
          <div className="version-count">共 {data.totalCount} 条记录</div>
          {data.items.length ? (
            <HistoryRows
              items={data.items}
              open={(next) => {
                if (next.type === 'copy' || next.type === 'copyPublic') setCopied(undefined)
                setAction(next)
              }}
              copied={copied?.key}
              copying={copyingKey}
            />
          ) : (
            <Empty description={page > 1 ? '此页没有版本' : '暂无匹配的版本'}>
              {page > 1 ? (
                <Button onClick={() => goTo(1)}>返回第一页</Button>
              ) : filter !== 'all' ? (
                <Button onClick={() => setFilter('all')}>查看全部</Button>
              ) : null}
            </Empty>
          )}
          <Pagination
            responsive
            hideOnSinglePage
            showSizeChanger={false}
            current={page}
            pageSize={data.pageSize}
            total={data.totalCount}
            onChange={goTo}
          />
        </div>
      )}
    </div>
  )
  const content = (
    <div className="account-browse">
      {unlockRemaining && (
        <div className="drawer-unlock-bar">
          <span className="unlock-pill" role="status">
            <Icon name="unlock" />
            已解锁 {unlockRemaining}
          </span>
        </div>
      )}
      <Tabs
        activeKey={tab}
        destroyOnHidden
        onChange={(key) => {
          setAction(null)
          if (panel.current) positions.current[tab] = panel.current.scrollTop
          setCurrent(key === 'current')
        }}
        items={[
          { key: 'current', label: title, children: current ? body : null },
          { key: 'history', label: '历史版本', children: current ? null : body },
        ]}
      />
      {action && (
        <CredentialDialog
          key={action.type + ('version' in action ? action.version.id : '')}
          id={id}
          action={action}
          close={() => setAction(null)}
          purged={purged}
          copied={copiedVersion}
        />
      )}
    </div>
  )
  const footer = (
    <Space>
      <Button onClick={close}>关闭</Button>
      {a && (
        <Button
          type="primary"
          disabled={starPending}
          onClick={() => {
            setAction(null)
            if (panel.current) positions.current[tab] = panel.current.scrollTop
            setEditing(a)
          }}
        >
          {ssh ? '编辑 SSH 密钥' : '编辑账号'}
        </Button>
      )}
    </Space>
  )
  return (
    <AccountDrawer
      account={editing ?? a}
      providers={providers}
      browse={
        editing
          ? undefined
          : {
              title: heading,
              content,
              footer,
              close,
              modalOpen: !!action,
            }
      }
      close={() => setEditing(null)}
      saved={saved}
    />
  )
}
