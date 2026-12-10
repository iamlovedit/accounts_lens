import type { ReactNode } from 'react'
import { Table } from 'antd'
import { AccountIdentity, TotpStatus } from '@/features/accounts/AccountControls'
import { VaultAccountKind } from '@/generated/enums.generated'
import type { Account } from '@/lib/api/accounts'
import { formatDate } from '@/lib/format/datetime'

interface AccountsTableProps {
  accounts: Account[]
  renderActions: (account: Account) => ReactNode
  onOpenDetail: (id: string) => void
}

export function AccountsTable({ accounts, renderActions, onOpenDetail }: AccountsTableProps) {
  return (
    <Table
      rowKey="id"
      dataSource={accounts}
      pagination={false}
      scroll={{ x: 760 }}
      onRow={(a) => ({
        className: 'table-row-clickable',
        onClick: (event) => {
          if ((event.target as HTMLElement).closest('button, a, [role="menu"]')) return
          if (window.getSelection?.()?.toString()) return
          onOpenDetail(a.id)
        },
      })}
      columns={[
        {
          title: '账号',
          render: (_, a) => (
            <AccountIdentity account={a} showStar showNote onOpen={() => onOpenDetail(a.id)} />
          ),
        },
        {
          title: '登录名 / SSH 指纹',
          render: (_, a) => {
            const text = a.sshFingerprint ?? a.maskedLoginName
            return (
              <span className="data truncate table-credential" title={text}>
                {text}
              </span>
            )
          },
        },
        {
          title: '双重验证',
          render: (_, a) =>
            a.kind === VaultAccountKind.SshKey ? '—' : <TotpStatus on={a.hasTotp} />,
        },
        {
          title: '更新日期',
          render: (_, a) => <span className="data">{formatDate(a.updatedAt)}</span>,
        },
        {
          title: '操作',
          width: 80,
          align: 'center',
          render: (_, a) => renderActions(a),
        },
      ]}
    />
  )
}
