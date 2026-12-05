import type { ReactNode } from 'react'
import { iconUrl } from '@/components/icon-url'

export function Icon({ name }: { name: string }) {
  return <span aria-hidden className="icon" style={{ maskImage: 'url("' + iconUrl(name) + '")' }} />
}

export function Brand() {
  return (
    <div className="brand">
      <b aria-hidden>
        <Icon name="layers" />
      </b>
      <span className="brand-name">账号云</span>
    </div>
  )
}

/** Small caption that names a group of rows or fields. */
export function SectionLabel({ children }: { children: ReactNode }) {
  return <div className="section-label">{children}</div>
}
