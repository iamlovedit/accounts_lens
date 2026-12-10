import type { ReactNode } from 'react'
import { Button, Drawer, Tooltip } from 'antd'
import { generatePath, Link } from 'react-router'
import { Brand, Icon, SectionLabel } from '@/components/Brand'
import { ThemeToggleButton } from '@/components/ThemeToggleButton'
import { Logo } from '@/features/accounts/AccountControls'
import { accountPaths } from '@/features/accounts/paths'
import { platformName } from '@/features/accounts/platforms'
import type { User } from '@/lib/api/auth'

interface AccountSidebarProps {
  user: User
  total: number
  starred: number
  ssh: number
  providers: string[]
  counts: Map<string, number>
  activeProvider?: string
  isStarred: boolean
  isSsh: boolean
  mobileOpen: boolean
  leaving: boolean
  onCloseMobile: () => void
  onAfterMobileOpenChange: (open: boolean) => void
  onResetFilters: () => void
  onOpenProfile: () => void
  onLogout: () => void
}

export function AccountSidebar({
  user,
  total,
  starred,
  ssh,
  providers,
  counts,
  activeProvider,
  isStarred,
  isSsh,
  mobileOpen,
  leaving,
  onCloseMobile,
  onAfterMobileOpenChange,
  onResetFilters,
  onOpenProfile,
  onLogout,
}: AccountSidebarProps) {
  const nav = (
    to: string,
    label: string,
    count: number,
    active: boolean,
    icon: ReactNode,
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
          onResetFilters()
        }
      }}
    >
      {icon}
      <span className="truncate">{label}</span>
      <small>{count}</small>
    </Link>
  )

  const renderContent = (includeBrand: boolean) => (
    <>
      {includeBrand && <Brand />}
      <nav className="side-nav" aria-label="账号分类">
        {nav(
          accountPaths.all,
          '全部账号',
          total,
          !activeProvider && !isStarred && !isSsh,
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
            activeProvider === p,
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
          onClick={onOpenProfile}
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
          <ThemeToggleButton />
          <Tooltip title="退出登录">
            <Button
              type="text"
              aria-label="退出登录"
              icon={<Icon name="log-out" />}
              loading={leaving}
              onClick={onLogout}
            />
          </Tooltip>
        </div>
      </footer>
    </>
  )

  return (
    <>
      <aside className="sidebar">{renderContent(true)}</aside>
      <Drawer
        placement="left"
        size={280}
        title={<Brand />}
        rootClassName="side-drawer"
        open={mobileOpen}
        onClose={onCloseMobile}
        afterOpenChange={onAfterMobileOpenChange}
        styles={{ body: { padding: 0, display: 'flex', flexDirection: 'column' } }}
      >
        {renderContent(false)}
      </Drawer>
    </>
  )
}
