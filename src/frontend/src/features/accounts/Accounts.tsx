import { useEffect, useRef, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Drawer,
  Empty,
  Input,
  Pagination,
  Segmented,
  Select,
  Skeleton,
  Space,
  Table,
  Tooltip,
  type InputRef,
  type MenuProps,
} from 'antd'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  generatePath,
  Link,
  useLocation,
  useMatch,
  useNavigate,
  useOutletContext,
  useParams,
} from 'react-router'
import { ProfileDialog } from '@/features/auth/ProfileDialog'
import { Logo, AccountActions } from '@/features/accounts/AccountControls'
import { Brand, Icon, SectionLabel } from '@/components/Brand'
import { QueryError } from '@/components/QueryError'
import type { User } from '@/lib/api/auth'
import { listAccounts, type Account } from '@/lib/api/accounts'
import { formatDate } from '@/lib/format/datetime'
import { platformName, presets } from '@/features/accounts/platforms'
import { AccountDrawer } from '@/features/accounts/AccountDrawer'
import { useStars } from '@/features/accounts/useStars'
import { AccountDetail } from '@/features/accounts/AccountDetail'
import { DeleteAccountDialog } from '@/features/accounts/DeleteAccountDialog'
import { CredentialDialog } from '@/features/accounts/CredentialDialog'
import { accountPaths } from '@/features/accounts/paths'
import { VaultAccountKind } from '@/generated/enums.generated'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { useUnlockRemaining } from '@/hooks/useUnlockRemaining'
import { usePreferencesStore, type AccountSort, type AccountView } from '@/stores/preferences'
import { themeModeLabel, useThemeStore, type ThemeMode } from '@/stores/theme'

const themeIcon: Record<ThemeMode, string> = {
  system: 'monitor',
  light: 'sun',
  dark: 'moon',
}

function Status({ on }: { on: boolean }) {
  return (
    <span className={'status ' + (on ? 'on' : '')}>
      <Icon name={on ? 'shield-check' : 'shield-off'} />
      {on ? '已启用双重验证' : '未启用双重验证'}
    </span>
  )
}

function CardsSkeleton() {
  return (
    <section className="cards" aria-label="正在加载账号列表">
      {Array.from({ length: 6 }, (_, index) => (
        <div key={index} className="account-card account-card-skeleton">
          <Skeleton active avatar={{ shape: 'square', size: 40 }} title paragraph={{ rows: 1 }} />
        </div>
      ))}
    </section>
  )
}

export type AccountsSession = {
  user: User
  exit: () => void
  leaving: boolean
}

export function Accounts() {
  const [profileDialog, setProfileDialog] = useState<'waitingForDrawer' | 'open' | null>(null)
  const { user, exit, leaving } = useOutletContext<AccountsSession>()
  const { provider } = useParams<'provider'>()
  const isStarred = useMatch({ path: accountPaths.starred, caseSensitive: true }) !== null
  const isSsh = useMatch({ path: accountPaths.ssh, caseSensitive: true }) !== null
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const client = useQueryClient()
  const { message } = App.useApp()
  const searchInput = useRef<InputRef>(null)
  const themeMode = useThemeStore((state) => state.mode)
  const cycleTheme = useThemeStore((state) => state.cycleMode)
  const view = usePreferencesStore((state) => state.view)
  const setView = usePreferencesStore((state) => state.setView)
  const sort = usePreferencesStore((state) => state.sort)
  const setSort = usePreferencesStore((state) => state.setSort)
  const unlockRemaining = useUnlockRemaining()

  const listKey = ['accounts', user.id]
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => listAccounts(signal),
    meta: { errorPresentation: 'local' },
  })
  const rows = list.data ?? []
  const outdated = rows.some((row) => typeof row.isStarred !== 'boolean')
  const { toggle, migration } = useStars(user.id, outdated ? undefined : list.data)
  const [editing, setEditing] = useState<Account | null>(null)
  const [deleting, setDeleting] = useState<Account | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  function openDetail(id: string, history = false) {
    setHistoryOpen(history)
    setDetail(id)
  }
  const counts = new Map<string, number>(presets.map((p) => [p, 0]))
  const customProviders = new Set<string>()
  let starred = 0
  let ssh = 0
  for (const row of rows) {
    if (row.provider) {
      counts.set(row.provider, (counts.get(row.provider) ?? 0) + 1)
      if (!presets.includes(row.provider)) customProviders.add(row.provider)
    }
    if (row.kind === VaultAccountKind.SshKey) ssh++
    if (row.isStarred) starred++
  }
  const providers = [
    ...presets,
    ...[...customProviders].sort((a, b) => a.localeCompare(b, 'zh-CN')),
  ]
  const [filterPath, setFilterPath] = useState(pathname)
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState(false)
  const [detail, setDetail] = useState<string | null>(null)
  const [codeAccount, setCodeAccount] = useState<string | null>(null)
  const [adding, setAdding] = useState<'open' | 'closing' | null>(null)

  const overlayOpen =
    menu ||
    profileDialog !== null ||
    detail !== null ||
    editing !== null ||
    deleting !== null ||
    codeAccount !== null ||
    adding !== null

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (overlayOpen) return
      const isCmdK = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k'
      const target = event.target as HTMLElement | null
      const typing =
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        target?.isContentEditable
      const isSlash =
        event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey && !typing
      if (isCmdK || isSlash) {
        event.preventDefault()
        searchInput.current?.focus({ cursor: 'all' })
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [overlayOpen])

  function updated(id: string) {
    setEditing(null)
    setDetail(null)
    void message.success('账号已更新')
    void client.invalidateQueries({ queryKey: ['account', id] })
    void client.invalidateQueries({ queryKey: listKey })
  }
  function resetFilters() {
    setPage(1)
    setQuery('')
    setMenu(false)
  }
  if (pathname !== filterPath) {
    setFilterPath(pathname)
    setCodeAccount(null)
    resetFilters()
  }
  const titleLabel = isSsh
    ? 'SSH 密钥'
    : provider
      ? platformName(provider)
      : isStarred
        ? '星标账号'
        : '全部账号'
  useDocumentTitle(titleLabel)
  const addLabel = isSsh ? '添加 SSH 密钥' : '添加账号'
  const term = query.trim().toLowerCase()
  const visible = rows.filter(
    (a) =>
      (isSsh
        ? a.kind === VaultAccountKind.SshKey
        : isStarred
          ? a.isStarred
          : !provider || a.provider === provider) &&
      [
        a.displayName,
        a.provider,
        a.provider ? platformName(a.provider) : undefined,
        a.kind === VaultAccountKind.SshKey ? 'ssh 密钥' : undefined,
        a.maskedLoginName,
        a.sshFingerprint,
        a.note,
      ].some((v) => v?.toLowerCase().includes(term)),
  )
  if (sort === 'name') visible.sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-CN'))
  const pageSize = 18
  const current = Math.max(1, Math.min(page, Math.ceil(visible.length / pageSize)))
  const shown = visible.slice((current - 1) * pageSize, current * pageSize)
  function showAll() {
    if (pathname === accountPaths.all) resetFilters()
    else void navigate(accountPaths.all)
  }
  const nav = (
    to: string,
    label: string,
    count: number,
    active: boolean,
    icon: React.ReactNode,
    dimWhenEmpty = false,
  ) => (
    <Link
      key={to}
      to={to}
      className={dimWhenEmpty && count === 0 ? 'nav-empty' : undefined}
      aria-current={active ? 'page' : undefined}
      onClick={(event) => {
        if (
          active &&
          event.button === 0 &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          resetFilters()
        }
      }}
    >
      {icon}
      <span className="truncate">{label}</span>
      <small>{count}</small>
    </Link>
  )
  const themeLabel = `主题：${themeModeLabel[themeMode]}（点击切换）`
  const renderSide = (includeBrand: boolean) => (
    <>
      {includeBrand && <Brand />}
      <nav className="side-nav" aria-label="账号分类">
        {nav(
          accountPaths.all,
          '全部账号',
          rows.length,
          !provider && !isStarred && !isSsh,
          <Icon name="grid-2x2" />,
        )}
        {nav(accountPaths.starred, '星标账号', starred, isStarred, <Icon name="star" />)}
        {nav(accountPaths.ssh, 'SSH 密钥', ssh, isSsh, <Icon name="lock-keyhole" />)}
        <SectionLabel>所属平台</SectionLabel>
        {providers.map((p) =>
          nav(
            generatePath(accountPaths.platform, { provider: p }),
            platformName(p),
            counts.get(p) ?? 0,
            provider === p,
            <Logo platform={p} />,
            true,
          ),
        )}
      </nav>
      <footer className="side-user">
        <button
          type="button"
          className="profile-trigger"
          aria-haspopup="dialog"
          onClick={() => {
            setProfileDialog(menu ? 'waitingForDrawer' : 'open')
            setMenu(false)
          }}
        >
          <b aria-hidden>{user.displayName.slice(0, 1).toUpperCase()}</b>
          <span>
            <span className="truncate" title={user.email}>
              {user.displayName}
            </span>
            <small>个人主页</small>
          </span>
        </button>
        <div className="side-user-actions">
          <Tooltip title={themeLabel}>
            <Button
              type="text"
              aria-label={themeLabel}
              icon={<Icon name={themeIcon[themeMode]} />}
              onClick={cycleTheme}
            />
          </Tooltip>
          <Tooltip title="退出登录">
            <Button
              type="text"
              aria-label="退出登录"
              icon={<Icon name="log-out" />}
              loading={leaving}
              onClick={exit}
            />
          </Tooltip>
        </div>
      </footer>
    </>
  )
  const starSaving = (a: Account) => toggle.isPending && toggle.variables?.id === a.id
  const starDisabled = (a: Account) => outdated || migration.isPending || starSaving(a)
  const star = (a: Account) => {
    const tooltip = a.isStarred ? '取消星标' : '添加星标'
    return (
      <Tooltip title={tooltip}>
        <Button
          type="text"
          aria-label={a.displayName + ' 星标'}
          aria-pressed={a.isStarred}
          className={a.isStarred ? 'gold' : 'muted'}
          icon={<Icon name={a.isStarred ? 'star-filled' : 'star'} />}
          disabled={starDisabled(a)}
          loading={starSaving(a)}
          onClick={() => toggle.mutate(a)}
        />
      </Tooltip>
    )
  }
  const title = (a: Account, { showStar = false } = {}) => (
    <button type="button" className="identity" onClick={() => openDetail(a.id)}>
      <Logo platform={a.provider} />
      <span>
        <span className="identity-title-row">
          <strong title={a.displayName}>{a.displayName}</strong>
          {showStar && a.isStarred && (
            <span className="table-star-icon" title="已加星标" aria-label="已加星标">
              <Icon name="star-filled" />
            </span>
          )}
        </span>
        <small>{a.provider ? platformName(a.provider) : 'SSH 密钥'}</small>
      </span>
    </button>
  )
  const more = (a: Account, { includeStar = false } = {}) => {
    const items: NonNullable<MenuProps['items']> = [
      { key: 'detail', label: '查看详情', onClick: () => openDetail(a.id) },
      ...(a.hasTotp
        ? [{ key: 'code', label: '查看验证码', onClick: () => setCodeAccount(a.id) }]
        : []),
      {
        key: 'edit',
        label: a.kind === VaultAccountKind.SshKey ? '编辑 SSH 密钥' : '编辑账号',
        onClick: () => setEditing(a),
      },
      { key: 'history', label: '历史版本', onClick: () => openDetail(a.id, true) },
    ]
    if (includeStar) {
      const starLabel = a.isStarred ? '取消星标' : '添加星标'
      items.push({
        key: 'star',
        label: starSaving(a) ? '正在更新星标…' : starLabel,
        disabled: starDisabled(a),
        onClick: () => toggle.mutate(a),
      })
    }
    items.push(
      { type: 'divider' },
      {
        key: 'delete',
        danger: true,
        label: a.kind === VaultAccountKind.SshKey ? '删除 SSH 密钥' : '删除账号',
        onClick: () => setDeleting(a),
      },
    )
    return <AccountActions name={a.displayName} items={items} />
  }
  function renderEmptyFiltered() {
    if (term) {
      return (
        <Empty
          description={
            <>
              <div>未找到与「{query.trim()}」匹配的条目</div>
              <p className="empty-hint">可尝试其他关键词，或查看全部账号</p>
            </>
          }
        >
          <Space wrap>
            <Button
              type="primary"
              onClick={() => {
                setQuery('')
                setPage(1)
              }}
            >
              清空搜索
            </Button>
            <Button onClick={showAll}>查看全部账号</Button>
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
          <Button onClick={showAll}>查看全部账号</Button>
        </Empty>
      )
    }
    if (isSsh) {
      return (
        <Empty description="还没有 SSH 密钥">
          <Space wrap>
            <Button type="primary" onClick={() => setAdding('open')}>
              添加 SSH 密钥
            </Button>
            <Button onClick={showAll}>查看全部账号</Button>
          </Space>
        </Empty>
      )
    }
    if (provider) {
      const name = platformName(provider)
      return (
        <Empty description={`还没有 ${name} 账号`}>
          <Space wrap>
            <Button type="primary" onClick={() => setAdding('open')}>
              添加 {name} 账号
            </Button>
            <Button onClick={showAll}>查看全部账号</Button>
          </Space>
        </Empty>
      )
    }
    return (
      <Empty description="没有匹配的账号">
        <Button onClick={showAll}>查看全部账号</Button>
      </Empty>
    )
  }
  return (
    <div className="shell">
      <aside className="sidebar">{renderSide(true)}</aside>
      <Drawer
        placement="left"
        size={280}
        title={<Brand />}
        rootClassName="side-drawer"
        open={menu}
        onClose={() => setMenu(false)}
        afterOpenChange={(open) => {
          if (!open && profileDialog === 'waitingForDrawer') setProfileDialog('open')
        }}
        styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column' } }}
      >
        {renderSide(false)}
      </Drawer>
      <ProfileDialog
        open={profileDialog === 'open'}
        userId={user.id}
        close={() => setProfileDialog(null)}
      />
      <main className="content">
        <header className="page-header">
          <Button
            className="mobile"
            aria-label="打开导航菜单"
            icon={<Icon name="menu" />}
            onClick={() => setMenu(true)}
          />
          <h1 className="page-title truncate">{titleLabel}</h1>
          {!list.isPending && !!list.data && !!visible.length && (
            <span className="page-count">{visible.length + (isSsh ? ' 个密钥' : ' 个账号')}</span>
          )}
          {unlockRemaining && (
            <Tooltip title="当前会话凭据库已解锁，过期前可直接查看与复制凭据">
              <span className="unlock-pill" role="status">
                <Icon name="unlock" />
                已解锁 {unlockRemaining}
              </span>
            </Tooltip>
          )}
          <Button
            type="primary"
            className="add-account"
            aria-label={addLabel}
            icon={<Icon name="plus" />}
            onClick={() => setAdding('open')}
          >
            <span className="add-account-text">{addLabel}</span>
          </Button>
        </header>
        <div className="tools">
          <Input
            ref={searchInput}
            aria-label="搜索账号"
            allowClear
            prefix={<Icon name="search" />}
            suffix={
              !query ? (
                <kbd className="search-shortcut-key" aria-hidden>
                  /
                </kbd>
              ) : undefined
            }
            placeholder="搜索名称、平台、登录名、指纹或备注"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
          />
          <Select<AccountSort>
            aria-label="排序"
            prefix={<Icon name="arrow-down-wide-narrow" />}
            value={sort}
            onChange={(v) => {
              setSort(v)
              setPage(1)
            }}
            options={[
              { value: 'recent', label: '最近更新' },
              { value: 'name', label: '名称排序' },
            ]}
          />
          <Segmented<AccountView>
            aria-label="显示方式"
            value={view}
            onChange={(v) => setView(v)}
            options={(['卡片', '表格'] as const).map((v, i) => ({
              value: v,
              label: (
                <span title={v} aria-label={v}>
                  <Icon name={i ? 'table-2' : 'grid-2x2'} />
                  <span className="sr">{v}</span>
                </span>
              ),
            }))}
          />
        </div>
        {outdated && (
          <Alert
            type="warning"
            showIcon
            title="后端尚未更新。请重启新版后端并应用数据库迁移后使用星标和版本管理。"
          />
        )}
        {migration.isError && (
          <Alert
            type="warning"
            title="旧星标未全部同步"
            action={<Button onClick={() => migration.mutate()}>重试</Button>}
          />
        )}
        {list.isError && (
          <QueryError
            error={list.error}
            retrying={list.isFetching}
            onRetry={() => void list.refetch()}
          />
        )}
        {list.isPending ? (
          view === '卡片' ? (
            <CardsSkeleton />
          ) : (
            <div className="table-skeleton" aria-label="正在加载账号列表">
              <Skeleton active paragraph={{ rows: 5 }} />
            </div>
          )
        ) : !list.data ? null : !rows.length ? (
          <Empty description="还没有账号">
            <Button type="primary" onClick={() => setAdding('open')}>
              添加第一个账号
            </Button>
          </Empty>
        ) : !visible.length ? (
          renderEmptyFiltered()
        ) : view === '卡片' ? (
          <section className="cards">
            {shown.map((a) => {
              const summaryText = a.sshFingerprint ?? a.maskedLoginName
              return (
                <article
                  key={a.id}
                  className="account-card"
                  onClick={(event) => {
                    if ((event.target as HTMLElement).closest('button, a, [role="menu"]')) return
                    openDetail(a.id)
                  }}
                >
                  <div className="card-head">
                    {title(a)}
                    {star(a)}
                  </div>
                  <p className="card-login">
                    <Icon name={a.sshFingerprint ? 'lock-keyhole' : 'user'} />
                    <span className="truncate" title={summaryText}>
                      {summaryText}
                    </span>
                  </p>
                  <div className="card-foot">
                    <div className="card-foot-meta">
                      {a.kind === VaultAccountKind.SshKey ? (
                        <span className="card-meta-item">更新于 {formatDate(a.updatedAt)}</span>
                      ) : a.hasTotp ? (
                        <Tooltip title="点击查看动态验证码">
                          <button
                            type="button"
                            className="status on"
                            aria-label={a.displayName + ' 查看验证码'}
                            onClick={() => setCodeAccount(a.id)}
                          >
                            <Icon name="shield-check" />
                            已启用双重验证
                          </button>
                        </Tooltip>
                      ) : (
                        <Status on={false} />
                      )}
                      {a.note && (
                        <Tooltip title="包含备注">
                          <span className="card-meta-item" aria-label="包含备注">
                            <Icon name="sticky-note" />
                          </span>
                        </Tooltip>
                      )}
                    </div>
                    {more(a)}
                  </div>
                </article>
              )
            })}
          </section>
        ) : (
          <Table
            rowKey="id"
            dataSource={shown}
            pagination={false}
            scroll={{ x: 760 }}
            columns={[
              { title: '账号', render: (_, a) => title(a, { showStar: true }) },
              {
                title: '登录名 / SSH 指纹',
                render: (_, a) => (
                  <span className="data">{a.sshFingerprint ?? a.maskedLoginName}</span>
                ),
              },
              {
                title: '双重验证',
                render: (_, a) =>
                  a.kind === VaultAccountKind.SshKey ? '—' : <Status on={a.hasTotp} />,
              },
              {
                title: '更新日期',
                render: (_, a) => <span className="data">{formatDate(a.updatedAt)}</span>,
              },
              {
                title: '操作',
                width: 80,
                align: 'center',
                render: (_, a) => more(a, { includeStar: true }),
              },
            ]}
          />
        )}
        <Pagination
          hideOnSinglePage
          showSizeChanger={false}
          current={current}
          pageSize={pageSize}
          total={visible.length}
          onChange={(next) => {
            setPage(next)
            window.scrollTo?.({ top: 0, behavior: 'smooth' })
          }}
        />
      </main>

      {codeAccount && (
        <CredentialDialog
          id={codeAccount}
          action={{ type: 'code' }}
          close={() => setCodeAccount(null)}
        />
      )}
      {detail && (
        <AccountDetail
          id={detail}
          historyOpen={historyOpen}
          star={star}
          starPending={toggle.isPending && toggle.variables?.id === detail}
          key={detail}
          providers={providers}
          saved={() => updated(detail)}
          close={() => setDetail(null)}
        />
      )}
      {editing && (
        <AccountDrawer
          providers={providers}
          account={editing}
          close={() => setEditing(null)}
          saved={() => updated(editing.id)}
        />
      )}
      {deleting && (
        <DeleteAccountDialog
          account={deleting}
          close={() => setDeleting(null)}
          refresh={() => {
            setDeleting(null)
            void client.invalidateQueries({ queryKey: ['account', deleting.id] })
            void client.invalidateQueries({ queryKey: listKey })
          }}
          deleted={() => {
            setDeleting(null)
            client.removeQueries({ queryKey: ['account', deleting.id] })
            client.setQueryData<Account[]>(listKey, (accounts) =>
              accounts?.filter((account) => account.id !== deleting.id),
            )
            void client.invalidateQueries({ queryKey: listKey })
            void message.success(
              deleting.kind === VaultAccountKind.SshKey ? 'SSH 密钥已删除' : '账号已删除',
            )
          }}
        />
      )}
      {adding && (
        <AccountDrawer
          open={adding === 'open'}
          providers={providers}
          initialKind={isSsh ? VaultAccountKind.SshKey : undefined}
          initial={provider && counts.has(provider) ? provider : undefined}
          close={() => setAdding('closing')}
          afterClose={() => setAdding(null)}
          saved={(createdKind) => {
            setAdding('closing')
            if (isSsh) resetFilters()
            else showAll()
            setSort('recent')
            void message.success(
              createdKind === VaultAccountKind.SshKey ? 'SSH 密钥已添加' : '账号已添加',
            )
            void client.invalidateQueries({ queryKey: listKey })
          }}
        />
      )}
    </div>
  )
}
