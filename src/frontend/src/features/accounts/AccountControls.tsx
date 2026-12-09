import { useRef, useState } from 'react'
import { Button, Dropdown, type MenuProps } from 'antd'
import { Icon } from '@/components/Brand'
import { iconUrl } from '@/components/icon-url'
import { logos, platformName } from '@/features/accounts/platforms'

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

export function AccountActions({ name, items }: { name: string; items: MenuProps['items'] }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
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
        autoFocus
        classNames={{ root: 'account-actions-menu' }}
        open={open}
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
