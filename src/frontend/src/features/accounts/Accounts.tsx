import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import {
  Alert,
  App,
  Button,
  Empty,
  Input,
  Pagination,
  Segmented,
  Select,
  Skeleton,
  Tooltip,
  type InputRef,
  type MenuProps,
} from 'antd'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useLocation, useMatch, useNavigate, useOutletContext, useParams } from 'react-router'
import { AccountActions } from '@/features/accounts/AccountControls'
import { AccountCards } from '@/features/accounts/AccountCards'
import { AccountSidebar } from '@/features/accounts/AccountSidebar'
import { AccountsEmpty } from '@/features/accounts/AccountsEmpty'
import { AccountsTable } from '@/features/accounts/AccountsTable'
import { Icon } from '@/components/Brand'
import { OfflineBanner } from '@/components/OfflineBanner'
import { QueryError } from '@/components/QueryError'
import { UnlockStatusPill } from '@/components/UnlockStatusPill'
import type { User } from '@/lib/api/auth'
import { listAccounts, type Account } from '@/lib/api/accounts'
import { platformName, presets } from '@/features/accounts/platforms'
import { AccountDrawer } from '@/features/accounts/AccountDrawer'
import { useStars } from '@/features/accounts/useStars'
import { AccountDetail } from '@/features/accounts/AccountDetail'
import { CredentialDialog } from '@/features/accounts/CredentialDialog'
import { accountPaths } from '@/features/accounts/paths'
import { VaultAccountKind } from '@/generated/enums.generated'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { usePreferencesStore, type AccountSort, type AccountView } from '@/stores/preferences'

const ProfileDialog = lazy(async () => ({
  default: (await import('@/features/auth/ProfileDialog')).ProfileDialog,
}))
const DeleteAccountDialog = lazy(async () => ({
  default: (await import('@/features/accounts/DeleteAccountDialog')).DeleteAccountDialog,
}))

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
  const view = usePreferencesStore((state) => state.view)
  const setView = usePreferencesStore((state) => state.setView)
  const sort = usePreferencesStore((state) => state.sort)
  const setSort = usePreferencesStore((state) => state.setSort)

  const listKey = ['accounts', user.id]
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => listAccounts(signal),
    meta: { errorPresentation: 'local' },
  })
  const rows = list.data
  const outdated = rows?.some((row) => typeof row.isStarred !== 'boolean') ?? false
  const { toggle, migration } = useStars(user.id, outdated ? undefined : rows)
  const [editing, setEditing] = useState<Account | null>(null)
  const [deleting, setDeleting] = useState<Account | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [filterPath, setFilterPath] = useState(pathname)
  const [page, setPage] = useState(1)
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState(false)
  const [detail, setDetail] = useState<string | null>(null)
  const [codeAccount, setCodeAccount] = useState<string | null>(null)
  const [adding, setAdding] = useState<'open' | 'closing' | null>(null)

  function openDetail(id: string, history = false) {
    setHistoryOpen(history)
    setDetail(id)
  }

  const { counts, providers, starred, ssh } = useMemo(() => {
    const nextCounts = new Map<string, number>(presets.map((p) => [p, 0]))
    const customProviders = new Set<string>()
    let nextStarred = 0
    let nextSsh = 0
    for (const row of rows ?? []) {
      if (row.provider) {
        nextCounts.set(row.provider, (nextCounts.get(row.provider) ?? 0) + 1)
        if (!presets.includes(row.provider)) customProviders.add(row.provider)
      }
      if (row.kind === VaultAccountKind.SshKey) nextSsh++
      if (row.isStarred) nextStarred++
    }
    return {
      counts: nextCounts,
      providers: [...presets, ...[...customProviders].sort((a, b) => a.localeCompare(b, 'zh-CN'))],
      starred: nextStarred,
      ssh: nextSsh,
    }
  }, [rows])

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
    setDetail(null)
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

  const { scopeTotal, visible } = useMemo(() => {
    const inScope = (rows ?? []).filter((a) =>
      isSsh
        ? a.kind === VaultAccountKind.SshKey
        : isStarred
          ? a.isStarred
          : !provider || a.provider === provider,
    )
    const term = query.trim().toLowerCase()
    const filtered = term
      ? inScope.filter((a) =>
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
      : [...inScope]
    if (sort === 'name') {
      filtered.sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-CN'))
    }
    return { scopeTotal: inScope.length, visible: filtered }
  }, [rows, isSsh, isStarred, provider, query, sort])

  const pageSize = 18
  const current = Math.max(1, Math.min(page, Math.ceil(visible.length / pageSize)))
  const shown = visible.slice((current - 1) * pageSize, current * pageSize)
  function showAll() {
    if (pathname === accountPaths.all) resetFilters()
    else void navigate(accountPaths.all)
  }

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

  return (
    <div className="shell">
      <a href="#main-content" className="skip-link">
        跳至主内容
      </a>
      <AccountSidebar
        user={user}
        total={rows?.length ?? 0}
        starred={starred}
        ssh={ssh}
        providers={providers}
        counts={counts}
        activeProvider={provider}
        isStarred={isStarred}
        isSsh={isSsh}
        mobileOpen={menu}
        leaving={leaving}
        onCloseMobile={() => setMenu(false)}
        onAfterMobileOpenChange={(open) => {
          if (!open && profileDialog === 'waitingForDrawer') setProfileDialog('open')
        }}
        onResetFilters={resetFilters}
        onOpenProfile={() => {
          setProfileDialog(menu ? 'waitingForDrawer' : 'open')
          setMenu(false)
        }}
        onLogout={exit}
      />
      {profileDialog === 'open' && (
        <Suspense fallback={null}>
          <ProfileDialog open userId={user.id} close={() => setProfileDialog(null)} />
        </Suspense>
      )}
      <main id="main-content" className="content" tabIndex={-1}>
        <header className="page-header">
          <Button
            className="mobile"
            aria-label="打开导航菜单"
            icon={<Icon name="menu" />}
            onClick={() => setMenu(true)}
          />
          <h1 className="page-title truncate">{titleLabel}</h1>
          {!list.isPending && !!rows && !!visible.length && (
            <span className="page-count">
              {query.trim()
                ? `${visible.length} / ${scopeTotal} ${isSsh ? '个密钥' : '个账号'}`
                : visible.length + (isSsh ? ' 个密钥' : ' 个账号')}
            </span>
          )}
          <UnlockStatusPill />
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
            placeholder={isSsh ? '搜索名称、SSH 指纹或备注' : '搜索名称、平台、登录名、指纹或备注'}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value)
              setPage(1)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                if (query) {
                  setQuery('')
                  setPage(1)
                } else {
                  searchInput.current?.blur()
                }
                return
              }
              if (e.key === 'Enter' && query.trim()) {
                if (visible.length === 1) {
                  e.preventDefault()
                  openDetail(visible[0].id)
                } else if (visible.length > 1) {
                  e.preventDefault()
                  document
                    .querySelector<HTMLButtonElement>('#main-content button.identity')
                    ?.focus()
                }
              }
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
          <Tooltip title="刷新">
            <Button
              aria-label="刷新"
              icon={<Icon name="refresh-cw" />}
              loading={list.isFetching && !list.isPending}
              disabled={list.isPending}
              onClick={() => void list.refetch()}
            />
          </Tooltip>
        </div>
        <OfflineBanner />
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
        ) : !rows ? null : !rows.length ? (
          <Empty description="还没有账号">
            <Button type="primary" onClick={() => setAdding('open')}>
              添加第一个账号
            </Button>
          </Empty>
        ) : !visible.length ? (
          <AccountsEmpty
            query={query}
            isStarred={isStarred}
            isSsh={isSsh}
            provider={provider}
            onClearSearch={() => {
              setQuery('')
              setPage(1)
            }}
            onShowAll={showAll}
            onAdd={() => setAdding('open')}
          />
        ) : view === '卡片' ? (
          <AccountCards
            accounts={shown}
            query={query}
            renderStar={star}
            renderActions={(a) => more(a)}
            onOpenDetail={openDetail}
            onOpenCode={setCodeAccount}
          />
        ) : (
          <AccountsTable
            accounts={shown}
            renderActions={(a) => more(a, { includeStar: true })}
            onOpenDetail={openDetail}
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
            const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
            window.scrollTo?.({ top: 0, behavior: reduced ? 'auto' : 'smooth' })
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
        <Suspense fallback={null}>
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
        </Suspense>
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
