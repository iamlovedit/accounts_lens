import { useEffect, useRef, useState } from 'react'
import { Button, Dropdown, type MenuProps } from 'antd'
import { Icon } from '@/components/Brand'
import { iconUrl } from '@/components/icon-url'
import { logos, platformName } from '@/features/accounts/platforms'
import type { Account } from '@/lib/api/accounts'

export function Logo({ platform }: { platform?: string }) {
  if (platform === undefined)
    return (
      <span className="logo fallback" aria-hidden>
        <Icon name="lock-keyhole" />
      </span>
    )
  const logo = logos.get(platform)
  return logo ? (
    <span className={'logo ' + platformName(platform)}>
      <img src={iconUrl(logo)} alt="" />
    </span>
  ) : (
    <span className="logo fallback" aria-hidden>
      {platform[0]?.toUpperCase()}
    </span>
  )
}

export function TotpStatus({ on }: { on: boolean }) {
  return (
    <span className={'status ' + (on ? 'on' : '')}>
      <Icon name={on ? 'shield-check' : 'shield-off'} />
      {on ? '已启用双重验证' : '未启用双重验证'}
    </span>
  )
}

export function AccountIdentity({
  account,
  showStar = false,
  showNote = false,
  onOpen,
}: {
  account: Account
  showStar?: boolean
  showNote?: boolean
  onOpen: () => void
}) {
  return (
    <button type="button" className="identity" onClick={onOpen}>
      <Logo platform={account.provider} />
      <span>
        <span className="identity-title-row">
          <strong title={account.displayName}>{account.displayName}</strong>
          {showStar && account.isStarred && (
            <span className="table-star-icon" title="已加星标" aria-label="已加星标">
              <Icon name="star-filled" />
            </span>
          )}
          {showNote && account.note && (
            <span className="table-note-icon" title="包含备注" aria-label="包含备注">
              <Icon name="sticky-note" />
            </span>
          )}
        </span>
        <small>{account.provider ? platformName(account.provider) : 'SSH 密钥'}</small>
      </span>
    </button>
  )
}

export function AccountActions({ name, items }: { name: string; items: MenuProps['items'] }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const frame = window.requestAnimationFrame(() => {
      popup.current?.querySelector<HTMLElement>('[role="menuitem"], [role="menu"]')?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open])
  function closeAndFocus() {
    setOpen(false)
    trigger.current?.focus({ preventScroll: true })
  }
  return (
    <span
      onKeyDownCapture={(event) => {
        if (open && (event.key === 'Escape' || event.key === 'Tab')) {
          event.stopPropagation()
          closeAndFocus()
        }
      }}
    >
      <Dropdown
        destroyOnHidden
        classNames={{ root: 'account-actions-menu' }}
        open={open}
        popupRender={(menu) => <div ref={popup}>{menu}</div>}
        onOpenChange={(next, { source }) => {
          if (source === 'menu') closeAndFocus()
          else setOpen(next)
        }}
        placement="bottomRight"
        trigger={['click']}
        menu={{ items }}
      >
        <Button
          ref={trigger}
          type="text"
          aria-label={name + ' 更多操作'}
          aria-haspopup="menu"
          aria-expanded={open}
          icon={<Icon name="ellipsis" />}
        />
      </Dropdown>
    </span>
  )
}
