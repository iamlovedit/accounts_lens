import { useLayoutEffect, useRef, useState } from 'react'
import { App, Button, Tag, Tooltip } from 'antd'
import { Icon, SectionLabel } from '@/components/Brand'
import type { Account, Version } from '@/lib/api/accounts'
import { copyVisibleText } from '@/lib/clipboard'
import { CredentialKind as Kind, VaultAccountKind } from '@/generated/enums.generated'
import { formatDateTime, splitDateTime } from '@/lib/format/datetime'
import { AccountActions } from '@/features/accounts/AccountControls'
import type { CredentialAction } from '@/features/accounts/CredentialDialog'
import { kindLabel, changeLabel } from '@/features/accounts/versions'

type Open = (action: CredentialAction) => void

function Note({
  text,
  empty,
  expanded,
  toggle,
}: {
  text: string
  empty: boolean
  expanded: boolean
  toggle: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node || empty) {
      setLong(false)
      return
    }
    const measure = () =>
      setLong(node.scrollHeight > parseFloat(getComputedStyle(node).lineHeight) * 3 + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [text, empty])
  return (
    <>
      <div
        ref={ref}
        className={
          'account-note' + (empty ? ' account-note-empty' : '') + (expanded ? '' : ' collapsed')
        }
      >
        {text}
      </div>
      {long && (
        <Button type="link" aria-expanded={expanded} onClick={toggle}>
          {expanded ? '收起' : '展开备注'}
        </Button>
      )}
    </>
  )
}

function CopyButton({
  targetKey,
  label,
  copied,
  copying,
  onClick,
}: {
  targetKey: string
  label: string
  copied?: string
  copying?: string
  onClick: () => void
}) {
  const isCopied = copied === targetKey
  const text = (isCopied ? '已复制' : '复制') + label
  return (
    <Tooltip title={text}>
      <Button
        type="text"
        className={isCopied ? 'copy-btn-copied' : undefined}
        aria-label={text}
        loading={copying === targetKey}
        icon={<Icon name={isCopied ? 'check' : 'copy'} />}
        onClick={onClick}
      />
    </Tooltip>
  )
}

function viewButtons(
  v: Version,
  open: Open,
  {
    copied,
    copying,
    withVersionCopy = false,
  }: { copied?: string; copying?: string; withVersionCopy?: boolean } = {},
) {
  if (v.change === 'removed') return null
  const ssh = v.kind === Kind.SshKeyPair
  const otp = v.kind === Kind.Totp
  const suffix = ' · 第 ' + v.revision + ' 版'
  const copySuffix = withVersionCopy ? suffix : ''
  return (
    <>
      {ssh && (
        <>
          <Button
            type="link"
            aria-label={'查看公钥' + suffix}
            onClick={() => open({ type: 'public', version: v })}
          >
            查看公钥
          </Button>
          <CopyButton
            targetKey={v.id + ':public'}
            label={'公钥' + copySuffix}
            copied={copied}
            copying={copying}
            onClick={() => open({ type: 'copyPublic', version: v })}
          />
        </>
      )}
      <Button
        type="link"
        aria-label={'查看' + (ssh ? '私钥' : kindLabel[v.kind]) + suffix}
        onClick={() => open({ type: 'show', version: v })}
      >
        {ssh ? '查看私钥' : '查看'}
      </Button>
      {(ssh || (withVersionCopy && !otp)) && (
        <CopyButton
          targetKey={v.id}
          label={(ssh ? '私钥' : kindLabel[v.kind]) + copySuffix}
          copied={copied}
          copying={copying}
          onClick={() => open({ type: 'copy', version: v })}
        />
      )}
    </>
  )
}

export function CurrentCredentials({
  account,
  items,
  open,
  copied,
  copying,
  onCopied,
  expanded,
  toggleNote,
}: {
  account: Account
  items: Version[]
  open: Open
  copied?: string
  copying?: string
  onCopied: (key: string, label: string) => void
  expanded: boolean
  toggleNote: () => void
}) {
  const { message } = App.useApp()
  const noteCopied = copied === 'note'
  const kinds =
    account.kind === VaultAccountKind.SshKey
      ? [Kind.SshKeyPair]
      : [Kind.LoginName, Kind.Password, Kind.Totp]
  return (
    <>
      <SectionLabel>登录凭据</SectionLabel>
      <div className="row-group">
        {kinds.map((kind) => {
          const v = items.find((item) => item.kind === kind && item.isCurrent)
          const active = v && v.change !== 'removed'
          const otp = kind === Kind.Totp
          const ssh = kind === Kind.SshKeyPair
          const label = kindLabel[kind]
          const status = ssh
            ? account.sshFingerprint
            : kind === Kind.LoginName
              ? account.maskedLoginName
              : otp
                ? account.hasTotp
                  ? '已配置 · TOTP'
                  : '未配置'
                : account.hasPassword
                  ? '••••••••'
                  : '未设置'
          return (
            <section key={kind} className="version current-credential" aria-label={label}>
              <div>
                <strong>{label}</strong>
                <div className="credential-display">{status}</div>
                {v && (
                  <small>
                    v{v.revision} · {formatDateTime(v.changedAt)}
                    {v.change === 'removed' ? ' · 已移除' : ''}
                  </small>
                )}
              </div>
              <div className="version-actions">
                {otp && account.hasTotp && (
                  <Button type="link" onClick={() => open({ type: 'code' })}>
                    查看验证码
                  </Button>
                )}
                {active &&
                  (otp ? (
                    <AccountActions
                      name="双重验证"
                      items={[
                        {
                          key: 'secret',
                          label: '查看设置密钥',
                          onClick: () => open({ type: 'show', version: v }),
                        },
                      ]}
                    />
                  ) : (
                    <>
                      {viewButtons(v, open, { copied, copying })}
                      {!ssh && (
                        <CopyButton
                          targetKey={v.id}
                          label={label}
                          copied={copied}
                          copying={copying}
                          onClick={() => open({ type: 'copy', version: v })}
                        />
                      )}
                    </>
                  ))}
              </div>
            </section>
          )
        })}
      </div>
      <div className="section-label-row">
        <SectionLabel>备注</SectionLabel>
        {account.note && (
          <Tooltip title={noteCopied ? '已复制备注' : '复制备注'}>
            <Button
              type="text"
              size="small"
              className={noteCopied ? 'copy-btn-copied' : undefined}
              aria-label={noteCopied ? '已复制备注' : '复制备注'}
              icon={<Icon name={noteCopied ? 'check' : 'copy'} />}
              onClick={async () => {
                const result = await copyVisibleText(account.note!)
                if (result === 'copied') onCopied('note', '备注')
                else void message.error('复制失败，请选中备注手动复制')
              }}
            />
          </Tooltip>
        )}
      </div>
      <Note
        text={account.note || '未填写'}
        empty={!account.note}
        expanded={expanded}
        toggle={toggleNote}
      />
      <SectionLabel>其他信息</SectionLabel>
      <div className="account-times">
        创建时间&emsp;{formatDateTime(account.createdAt)}
        <br />
        更新时间&emsp;{formatDateTime(account.updatedAt)}
      </div>
    </>
  )
}

export function HistoryRows({
  items,
  open,
  copied,
  copying,
}: {
  items: Version[]
  open: Open
  copied?: string
  copying?: string
}) {
  return (
    <>
      {items.map((v, index) => {
        const { day, clock } = splitDateTime(v.changedAt)
        const label = kindLabel[v.kind] + ' · 第 ' + v.revision + ' 版'
        return (
          <div key={v.id}>
            {(!index || splitDateTime(items[index - 1].changedAt).day !== day) && (
              <h3 className="version-date">{day}</h3>
            )}
            <div
              className={
                v.isCurrent ? 'version history-row current-history' : 'version history-row'
              }
            >
              <div>
                <strong>{kindLabel[v.kind]}</strong> <code>v{v.revision}</code>{' '}
                {v.isCurrent && <Tag color="success">当前</Tag>}
                {v.change === 'removed' && <Tag color="warning">已移除</Tag>}
                <small>
                  {clock} · {changeLabel[v.change]}
                </small>
              </div>
              <div className="version-actions">
                {viewButtons(v, open, { copied, copying, withVersionCopy: true })}
                {!v.isCurrent && (
                  <AccountActions
                    name={label}
                    items={[
                      {
                        key: 'purge',
                        label: '清除此版本',
                        danger: true,
                        onClick: () => open({ type: 'purge', version: v }),
                      },
                    ]}
                  />
                )}
              </div>
            </div>
          </div>
        )
      })}
    </>
  )
}
