import type { ReactNode } from 'react'
import { Tooltip } from 'antd'
import { Icon } from '@/components/Brand'
import { AccountIdentity, TotpStatus } from '@/features/accounts/AccountControls'
import { VaultAccountKind } from '@/generated/enums.generated'
import type { Account } from '@/lib/api/accounts'
import { formatDate } from '@/lib/format/datetime'

interface AccountCardsProps {
  accounts: Account[]
  query?: string
  renderStar: (account: Account) => ReactNode
  renderActions: (account: Account) => ReactNode
  onOpenDetail: (id: string) => void
  onOpenCode: (id: string) => void
}

export function AccountCards({
  accounts,
  query = '',
  renderStar,
  renderActions,
  onOpenDetail,
  onOpenCode,
}: AccountCardsProps) {
  const term = query.trim().toLowerCase()
  return (
    <section className="cards">
      {accounts.map((a) => {
        const summaryText = a.sshFingerprint ?? a.maskedLoginName
        const noteMatched = Boolean(term && a.note?.toLowerCase().includes(term))
        return (
          <article
            key={a.id}
            className="account-card"
            onClick={(event) => {
              if ((event.target as HTMLElement).closest('button, a, [role="menu"]')) return
              if (window.getSelection?.()?.toString()) return
              onOpenDetail(a.id)
            }}
          >
            <div className="card-head">
              <AccountIdentity account={a} onOpen={() => onOpenDetail(a.id)} />
              {renderStar(a)}
            </div>
            <p className="card-login">
              <Icon name={a.sshFingerprint ? 'lock-keyhole' : 'user'} />
              <span className="truncate" title={summaryText}>
                {summaryText}
              </span>
            </p>
            {noteMatched && (
              <p className="card-note-preview" title={a.note}>
                <Icon name="sticky-note" />
                <span className="truncate">备注：{a.note}</span>
              </p>
            )}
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
                      onClick={() => onOpenCode(a.id)}
                    >
                      <Icon name="shield-check" />
                      已启用双重验证
                    </button>
                  </Tooltip>
                ) : (
                  <TotpStatus on={false} />
                )}
                {a.note && (
                  <Tooltip title="包含备注">
                    <span className="card-meta-item" aria-label="包含备注">
                      <Icon name="sticky-note" />
                    </span>
                  </Tooltip>
                )}
              </div>
              {renderActions(a)}
            </div>
          </article>
        )
      })}
    </section>
  )
}
