import { useLayoutEffect, useRef, useState } from 'react'
import { Button, Tag } from 'antd'
import { Icon, SectionLabel } from '@/components/Brand'
import type { Account, Version } from '@/lib/api/accounts'
import { CredentialKind as Kind, VaultAccountKind } from '@/generated/enums.generated'
import { AccountActions } from './AccountControls'
import type { CredentialAction } from './CredentialDialog'
import { kindLabel, changeLabel } from './versions'

type Open = (action: CredentialAction) => void
const date = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' })
const time = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
function stamp(value: string) {
  const d = new Date(value)
  return Number.isNaN(d.getTime())
    ? { day: '时间未知', clock: '' }
    : { day: date.format(d), clock: time.format(d) }
}
function timestamp(value: string) {
  const { day, clock } = stamp(value)
  return day + ' ' + clock
}

function Note({ text, expanded, toggle }: { text: string; expanded: boolean; toggle: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [long, setLong] = useState(false)
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const measure = () =>
      setLong(node.scrollHeight > parseFloat(getComputedStyle(node).lineHeight) * 3 + 1)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [text])
  return (
    <>
      <div ref={ref} className={'account-note' + (expanded ? '' : ' collapsed')}>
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

function viewButtons(v: Version, open: Open) {
  if (v.change === 'removed') return null
  const ssh = v.kind === Kind.SshKeyPair
  const suffix = ' · 第 ' + v.revision + ' 版'
  return (
    <>
      {ssh && (
        <Button
          type="link"
          aria-label={'查看公钥' + suffix}
          onClick={() => open({ type: 'public', version: v })}
        >
          查看公钥
        </Button>
      )}
      <Button
        type="link"
        aria-label={'查看' + (ssh ? '私钥' : kindLabel[v.kind]) + suffix}
        onClick={() => open({ type: 'show', version: v })}
      >
        {ssh ? '查看私钥' : '查看'}
      </Button>
    </>
  )
}

export function CurrentCredentials({
  account,
  items,
  open,
  copied,
  copying,
  expanded,
  toggleNote,
}: {
  account: Account
  items: Version[]
  open: Open
  copied?: string
  copying?: string
  expanded: boolean
  toggleNote: () => void
}) {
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
                    v{v.revision} · {timestamp(v.changedAt)}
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
                      {viewButtons(v, open)}
                      {!ssh && (
                        <Button
                          type="text"
                          aria-label={(copied === v.id ? '已复制' : '复制') + label}
                          title={(copied === v.id ? '已复制' : '复制') + label}
                          loading={copying === v.id}
                          icon={<Icon name={copied === v.id ? 'check' : 'copy'} />}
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
      <SectionLabel>备注</SectionLabel>
      <Note text={account.note || '未填写'} expanded={expanded} toggle={toggleNote} />
      <SectionLabel>其他信息</SectionLabel>
      <div className="account-times">
        创建时间&emsp;{timestamp(account.createdAt)}
        <br />
        更新时间&emsp;{timestamp(account.updatedAt)}
      </div>
    </>
  )
}

export function HistoryRows({ items, open }: { items: Version[]; open: Open }) {
  return (
    <>
      {items.map((v, index) => {
        const { day, clock } = stamp(v.changedAt)
        const label = kindLabel[v.kind] + ' · 第 ' + v.revision + ' 版'
        return (
          <div key={v.id}>
            {(!index || stamp(items[index - 1].changedAt).day !== day) && (
              <h3 className="version-date">{day}</h3>
            )}
            <div
              className={
                v.isCurrent ? 'version history-row current-history' : 'version history-row'
              }
            >
              <div>
                <strong>{kindLabel[v.kind]}</strong> <code>v{v.revision}</code>{' '}
                {v.isCurrent && <Tag>当前</Tag>}
                {v.change === 'removed' && <Tag color="warning">已移除</Tag>}
                <small>
                  {clock} · {changeLabel[v.change]}
                </small>
              </div>
              <div className="version-actions">
                {viewButtons(v, open)}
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
