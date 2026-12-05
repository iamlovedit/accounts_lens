import { passkeyUnlock, usePasskeysEnabled } from '@/lib/api/passkeys'
import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { App, Button, Form, Input, Modal, Space, Spin } from 'antd'
import { useMutation } from '@tanstack/react-query'
import { SectionLabel } from '@/components/Brand'
import { QueryError } from '@/components/QueryError'
import { AppError } from '@/lib/api/app-error'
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
import { TotpCode } from '@/features/accounts/TotpCode'
import { kindLabel } from '@/features/accounts/versions'

export type CredentialAction =
  | { type: 'show' | 'public' | 'purge' | 'copy'; version: Version }
  | { type: 'code' }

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
  copied?: (versionId: string) => void
}) {
  const passkeys = usePasskeysEnabled()
  const { message } = App.useApp()
  const { type } = action
  const deleting = type === 'purge'
  const generating = type === 'code'
  const sshLabel =
    !generating && !deleting && action.version.kind === CredentialKind.SshKeyPair
      ? type === 'public'
        ? '公钥'
        : '私钥'
      : undefined
  const [showProgress, setShowProgress] = useState(false)
  useEffect(() => {
    if (type !== 'copy') return
    const timer = window.setTimeout(() => setShowProgress(true), 350)
    return () => window.clearTimeout(timer)
  }, [type])
  const [locked, setLocked] = useState(false)
  const [value, setValue] = useState<Credential | null>(null)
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
          if (method === 'passkey') await passkeyUnlock(signal)
          else await unlock(password, signal)
          if (signal.aborted) return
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
          const read = type === 'public' ? getSshPublicKey : reveal
          const result = await read(id, action.version.id, signal)
          if (signal.aborted || document.hidden) return
          if (type === 'copy') {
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
              copied?.(action.version.id)
              close()
            }
          } else setValue(result)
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
    const timer = window.setTimeout(() => dismiss(), 30000)
    return () => window.clearTimeout(timer)
  }, [value])
  if (type === 'copy' && !showProgress && !locked && !request.isError) return null
  return (
    <Modal
      open
      title={
        type === 'code'
          ? '动态验证码'
          : (deleting ? '清除' : type === 'copy' ? '复制' : '查看') +
            (sshLabel ?? kindLabel[action.version.kind]) +
            ' · 第 ' +
            action.version.revision +
            ' 版'
      }
      width={generating ? 380 : undefined}
      footer={null}
      onCancel={() => {
        active.current?.abort()
        close()
      }}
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
            <Form.Item>
              <Button block danger={deleting} onClick={() => request.mutate('passkey')}>
                {deleting ? '使用通行密钥验证并清除' : '使用通行密钥解锁'}
              </Button>
            </Form.Item>
          )}
          <Form.Item
            name="password"
            label="本站登录密码"
            rules={[{ required: true, message: '请输入本站登录密码' }]}
          >
            <Input.Password autoComplete="current-password" autoFocus />
          </Form.Item>
          <Button type="primary" danger={deleting} loading={request.isPending} htmlType="submit">
            {deleting
              ? '验证并清除'
              : generating
                ? '验证并生成'
                : type === 'copy'
                  ? '验证并复制'
                  : '验证并查看'}
          </Button>
        </Form>
      ) : deleting ? (
        <Button danger type="primary" loading={request.isPending} onClick={() => request.mutate()}>
          确认清除
        </Button>
      ) : code ? (
        <TotpCode key={code.expiresAt} {...code} refresh={refresh} />
      ) : value ? (
        <div>
          <SectionLabel>{sshLabel ?? '明文'}</SectionLabel>
          <pre className="credential-value">{value.totp?.secret ?? value.value}</pre>
          {value.totp && (
            <p className="params">
              {value.totp.algorithm.toUpperCase()} · {value.totp.digits} 位 ·{' '}
              {value.totp.periodSeconds} 秒
            </p>
          )}
          <p className="reveal-note">30 秒后自动隐藏。切换到其他标签页也会隐藏。</p>
          <Space>
            {value.value && (
              <Button
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(value.value!)
                    void message.success('已复制' + (sshLabel ?? kindLabel[value.kind]))
                  } catch {
                    void message.error('复制失败，请选中文本手动复制')
                  }
                }}
              >
                复制{sshLabel ?? kindLabel[value.kind]}
              </Button>
            )}
            <Button onClick={close}>立即隐藏</Button>
          </Space>
        </div>
      ) : request.isError ? (
        <Button onClick={() => request.mutate()}>重试</Button>
      ) : (
        <Spin />
      )}
    </Modal>
  )
}
