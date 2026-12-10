import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { App, Button, Form, Input, Modal, Spin, type InputRef } from 'antd'
import { useMutation } from '@tanstack/react-query'
import { Icon, SectionLabel } from '@/components/Brand'
import { QueryError } from '@/components/QueryError'
import { useTransientState } from '@/hooks/useTransientState'
import { AppError } from '@/lib/api/app-error'
import { copyVisibleText } from '@/lib/clipboard'
import { ErrorCode } from '@/generated/error-codes.generated'
import { CredentialKind } from '@/generated/enums.generated'
import {
  getTotpCode,
  getSshPublicKey,
  purge,
  reveal,
  unlock,
  type Credential,
  type Version,
} from '@/lib/api/accounts'
import { passkeyUnlock, usePasskeysEnabled } from '@/lib/api/passkeys'
import { TotpCode } from '@/features/accounts/TotpCode'
import { kindLabel } from '@/features/accounts/versions'
import { useVaultUnlockStore } from '@/stores/vaultUnlock'

export type CredentialAction =
  | { type: 'show' | 'public' | 'purge' | 'copy' | 'copyPublic'; version: Version }
  | { type: 'code' }

const REVEAL_SECONDS = 30

export function CredentialDialog({
  id,
  action,
  close,
  purged,
  copied,
}: {
  id: string
  action: CredentialAction
  close: () => void
  purged?: () => void
  copied?: (key: string, label: string) => void
}) {
  const passkeys = usePasskeysEnabled()
  const { message } = App.useApp()
  const markUnlocked = useVaultUnlockStore((state) => state.markUnlocked)
  const clearUnlock = useVaultUnlockStore((state) => state.clearUnlock)
  const { type } = action
  const deleting = type === 'purge'
  const generating = type === 'code'
  const copying = type === 'copy' || type === 'copyPublic'
  const sshLabel =
    !generating && !deleting && action.version.kind === CredentialKind.SshKeyPair
      ? type === 'public' || type === 'copyPublic'
        ? '公钥'
        : '私钥'
      : undefined
  const [showProgress, setShowProgress] = useState(false)
  useEffect(() => {
    if (!copying) return
    const timer = window.setTimeout(() => setShowProgress(true), 350)
    return () => window.clearTimeout(timer)
  }, [copying])
  const [locked, setLocked] = useState(false)
  const [value, setValue] = useState<Credential | null>(null)
  const [revealRemaining, setRevealRemaining] = useState(REVEAL_SECONDS)
  const [revealCopied, markRevealCopied] = useTransientState<boolean>(1600)
  const revealPre = useRef<HTMLPreElement>(null)
  const passwordInput = useRef<InputRef>(null)
  const [code, setCode] = useState<{
    code: string
    expiresAt: number
    periodSeconds: number
  } | null>(null)
  const [form] = Form.useForm<{ password: string }>()
  const key = useRef<string | null>(null)
  const active = useRef<AbortController | null>(null)
  const request = useMutation({
    gcTime: 0,
    meta: { errorPresentation: 'local' },
    // Keep the response and verification password out of mutation data and variables.
    mutationFn: async (method?: 'passkey') => {
      const signal = active.current?.signal
      if (!signal || signal.aborted) return
      try {
        if (locked) {
          const password = form.getFieldValue('password')
          form.resetFields()
          const unlocked =
            method === 'passkey' ? await passkeyUnlock(signal) : await unlock(password, signal)
          if (signal.aborted) return
          markUnlocked(unlocked?.expiresAt)
          setLocked(false)
        }
        if (type === 'code') {
          const result = await getTotpCode(id, signal)
          if (signal.aborted || document.hidden) return
          const expiresAt = Date.parse(result?.expiresAt)
          if (
            typeof result?.code !== 'string' ||
            !/^(?:\d{6}|\d{8})$/.test(result.code) ||
            !Number.isInteger(result.periodSeconds) ||
            result.periodSeconds < 15 ||
            result.periodSeconds > 120 ||
            !Number.isFinite(expiresAt)
          ) {
            throw new AppError('protocol', '验证码响应格式异常，请重试')
          }
          if (expiresAt <= Date.now()) {
            throw new AppError('protocol', '收到的验证码已过期，请重试并检查设备时间')
          }
          setCode({ code: result.code, expiresAt, periodSeconds: result.periodSeconds })
        } else if (type === 'purge') {
          key.current ??= crypto.randomUUID()
          await purge(id, action.version.id, key.current, signal)
          if (!signal.aborted) purged?.()
        } else {
          const read = type === 'public' || type === 'copyPublic' ? getSshPublicKey : reveal
          const result = await read(id, action.version.id, signal)
          if (signal.aborted || document.hidden) return
          if (copying) {
            if (typeof result.value !== 'string' || result.kind !== action.version.kind)
              throw new AppError('protocol', '凭据响应格式异常，请重试')
            try {
              await navigator.clipboard.writeText(result.value)
            } catch {
              if (signal.aborted) return
              void message.error('无法写入剪贴板，请点击查看后手动复制')
              close()
              return
            }
            if (!signal.aborted && !document.hidden) {
              const targetKey =
                type === 'copyPublic' ? action.version.id + ':public' : action.version.id
              const targetLabel = sshLabel ?? kindLabel[action.version.kind]
              copied?.(targetKey, targetLabel)
              close()
            }
          } else {
            setRevealRemaining(REVEAL_SECONDS)
            setValue(result)
          }
        }
      } catch (error) {
        if (signal.aborted) return
        if (error instanceof AppError && error.code === ErrorCode.VaultLocked) {
          setLocked(true)
          return
        }
        throw error
      }
    },
  })
  const start = useEffectEvent(() => request.mutate())
  const dismiss = useEffectEvent(() => close())
  function refresh() {
    setCode(null)
    request.mutate()
  }
  function handleCancel() {
    active.current?.abort()
    close()
  }
  useEffect(() => {
    if (locked) clearUnlock()
  }, [locked, clearUnlock])
  useEffect(() => {
    if (locked && request.error && !request.isPending) {
      passwordInput.current?.focus()
    }
  }, [locked, request.error, request.isPending])
  useEffect(() => {
    const controller = new AbortController()
    active.current = controller
    const timer = deleting ? undefined : window.setTimeout(() => start(), 0)
    const hide = () => {
      controller.abort()
      dismiss()
    }
    const onVisibility = () => {
      if (document.hidden) hide()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', hide)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', hide)
    }
  }, [deleting])
  useEffect(() => {
    if (!value) return
    const deadline = Date.now() + REVEAL_SECONDS * 1000
    const timer = window.setTimeout(() => dismiss(), REVEAL_SECONDS * 1000)
    const interval = window.setInterval(() => {
      setRevealRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)))
    }, 500)
    return () => {
      window.clearTimeout(timer)
      window.clearInterval(interval)
    }
  }, [value])
  if (copying && !showProgress && !locked && !request.isError) return null
  const copyText = value ? (value.totp?.secret ?? value.value) : undefined
  const copyLabel = value ? (value.totp ? '设置密钥' : (sshLabel ?? kindLabel[value.kind])) : ''
  return (
    <Modal
      open
      title={
        type === 'code'
          ? '动态验证码'
          : (deleting ? '清除' : copying ? '复制' : '查看') +
            (sshLabel ?? kindLabel[action.version.kind]) +
            ' · 第 ' +
            action.version.revision +
            ' 版'
      }
      width={generating ? 380 : undefined}
      footer={null}
      onCancel={handleCancel}
    >
      {request.error && <QueryError error={request.error} />}
      {deleting && <p>仅清除此旧版本，当前凭据不受影响。清除后无法从账号历史恢复。</p>}
      {locked ? (
        <Form
          form={form}
          layout="vertical"
          disabled={request.isPending}
          onFinish={() => request.mutate()}
        >
          <p>验证通过后，当前会话解锁 5 分钟。</p>
          {passkeys && (
            <>
              <Button
                block
                danger={deleting}
                loading={request.isPending && request.variables === 'passkey'}
                onClick={() => request.mutate('passkey')}
              >
                {deleting ? '使用通行密钥验证并清除' : '使用通行密钥解锁'}
              </Button>
              <div className="or-divider">或使用密码</div>
            </>
          )}
          <Form.Item
            name="password"
            label="本站登录密码"
            rules={[{ required: true, message: '请输入本站登录密码' }]}
          >
            <Input.Password ref={passwordInput} autoComplete="current-password" autoFocus />
          </Form.Item>
          <div className="modal-footer-actions">
            <Button disabled={false} onClick={handleCancel}>
              取消
            </Button>
            <Button
              type="primary"
              danger={deleting}
              loading={request.isPending && request.variables !== 'passkey'}
              htmlType="submit"
            >
              {deleting
                ? '验证并清除'
                : generating
                  ? '验证并生成'
                  : copying
                    ? '验证并复制'
                    : '验证并查看'}
            </Button>
          </div>
        </Form>
      ) : deleting ? (
        <div className="modal-footer-actions">
          <Button disabled={request.isPending} onClick={handleCancel}>
            取消
          </Button>
          <Button
            danger
            type="primary"
            loading={request.isPending}
            onClick={() => request.mutate()}
          >
            确认清除
          </Button>
        </div>
      ) : code ? (
        <TotpCode key={code.expiresAt} {...code} refresh={refresh} />
      ) : value ? (
        <div>
          <SectionLabel>{value.totp ? '设置密钥' : (sshLabel ?? '明文')}</SectionLabel>
          <pre ref={revealPre} className="credential-value">
            {copyText}
          </pre>
          {value.totp && (
            <p className="params">
              {value.totp.algorithm.toUpperCase()} · {value.totp.digits} 位 ·{' '}
              {value.totp.periodSeconds} 秒
            </p>
          )}
          <div className="reveal-countdown" aria-hidden>
            <div
              className={'reveal-countdown-bar' + (revealRemaining <= 5 ? ' warning' : '')}
              style={{ width: `${(revealRemaining / REVEAL_SECONDS) * 100}%` }}
            />
          </div>
          <p className="reveal-note">
            还剩 {revealRemaining} 秒自动隐藏。切换到其他标签页也会立即隐藏。
          </p>
          <div className="modal-footer-actions">
            {copyText && (
              <Button
                className={revealCopied ? 'copy-btn-copied' : undefined}
                icon={<Icon name={revealCopied ? 'check' : 'copy'} />}
                onClick={async () => {
                  const result = await copyVisibleText(copyText, revealPre.current)
                  if (result === 'copied') {
                    markRevealCopied(true)
                    void message.success('已复制' + copyLabel)
                  } else if (result === 'selected') {
                    void message.warning('已选中内容，请手动复制')
                  } else {
                    void message.error('复制失败，请选中文本手动复制')
                  }
                }}
              >
                {(revealCopied ? '已复制' : '复制') + copyLabel}
              </Button>
            )}
            <Button type="primary" onClick={close}>
              立即隐藏
            </Button>
          </div>
        </div>
      ) : request.isError ? (
        <div className="modal-footer-actions">
          <Button onClick={handleCancel}>关闭</Button>
          <Button type="primary" onClick={() => request.mutate()}>
            重试
          </Button>
        </div>
      ) : (
        <div className="credential-loading" role="status">
          <Spin />
          <span>{generating ? '正在生成验证码…' : '正在读取凭据…'}</span>
        </div>
      )}
    </Modal>
  )
}
