import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { passkeyLogin, usePasskeysEnabled } from '@/lib/api/passkeys'
import { Button, Flex, Form, Input, type InputRef } from 'antd'
import { Brand, Icon } from '@/components/Brand'
import { OfflineBanner } from '@/components/OfflineBanner'
import { QueryError } from '@/components/QueryError'
import { ThemeToggleButton } from '@/components/ThemeToggleButton'
import { TotpCodeField } from '@/features/auth/TotpCodeField'
import { ErrorCode } from '@/generated/error-codes.generated'
import { useAbortController } from '@/hooks/useAbortController'
import { BRAND_NAME, useDocumentTitle } from '@/hooks/useDocumentTitle'
import { AppError } from '@/lib/api/app-error'
import { completeTotpLogin, login, type PasswordLoginResult, type User } from '@/lib/api/auth'

interface PasswordCredentials {
  email: string
  password: string
}

export function Login({ enter }: { enter: (user: User) => void }) {
  const [form] = Form.useForm<PasswordCredentials>()
  const passwordInput = useRef<InputRef>(null)
  const enabled = usePasskeysEnabled()
  const active = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const signedIn = useEffectEvent(enter)
  const passwordRequest = useAbortController()
  const [submitting, setSubmitting] = useState(false)
  const [challengeId, setChallengeId] = useState<string>()
  useDocumentTitle(challengeId ? '两步验证' : '登录')
  useEffect(() => {
    if (
      !challengeId &&
      !submitting &&
      !busy &&
      error instanceof AppError &&
      (error.code === ErrorCode.InvalidCredentials || error.code === ErrorCode.TotpFlowInvalid)
    ) {
      passwordInput.current?.focus()
    }
  }, [challengeId, submitting, busy, error])
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (
      !enabled ||
      submitting ||
      challengeId ||
      !PublicKeyCredential.isConditionalMediationAvailable
    )
      return
    let timer: number | undefined
    let controller: AbortController | undefined
    let disposed = false
    async function offer() {
      if (disposed || active.current) return
      const attempt = new AbortController()
      active.current = controller = attempt
      let selected = false
      // Refresh a pending suggestion before its server challenge expires.
      timer = window.setTimeout(() => {
        if (!selected && active.current === attempt) {
          attempt.abort()
          active.current = null
          void offer()
        }
      }, 240000)
      try {
        const user = await passkeyLogin(attempt.signal, true, () => {
          selected = true
          setBusy(true)
        })
        if (!attempt.signal.aborted) signedIn(user)
      } catch (e) {
        if (selected && !attempt.signal.aborted) setError(e)
      } finally {
        if (active.current === attempt) {
          active.current = null
          setBusy(false)
          window.clearTimeout(timer)
        }
      }
    }
    void PublicKeyCredential.isConditionalMediationAvailable()
      .then((ok) => {
        if (ok) return offer()
      })
      .catch(() => undefined)
    return () => {
      disposed = true
      window.clearTimeout(timer)
      controller?.abort()
      if (active.current === controller) active.current = null
    }
  }, [enabled, submitting, challengeId])
  async function explicit() {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setBusy(true)
    setError(undefined)
    try {
      const user = await passkeyLogin(controller.signal)
      if (!controller.signal.aborted) enter(user)
    } catch (e) {
      if (!controller.signal.aborted) setError(e)
    } finally {
      if (active.current === controller) {
        active.current = null
        setBusy(false)
      }
    }
  }
  async function submitPassword(request: (signal: AbortSignal) => Promise<PasswordLoginResult>) {
    if (busy) return
    const controller = passwordRequest.start()
    if (!controller) return
    active.current?.abort()
    active.current = null
    setSubmitting(true)
    setError(undefined)
    try {
      const result = await request(controller.signal)
      if (controller.signal.aborted) return
      if ('challengeId' in result) {
        form.setFieldValue('password', undefined)
        setChallengeId(result.challengeId)
      } else {
        enter(result)
      }
    } catch (error) {
      if (controller.signal.aborted) return
      if (challengeId && error instanceof AppError && error.code === ErrorCode.TotpFlowInvalid) {
        setChallengeId(undefined)
      } else if (
        !challengeId &&
        error instanceof AppError &&
        error.code === ErrorCode.InvalidCredentials
      ) {
        form.setFieldValue('password', '')
      }
      setError(error)
    } finally {
      passwordRequest.finish(controller)
      if (!controller.signal.aborted) setSubmitting(false)
    }
  }

  return (
    <main className="login">
      <section className="login-aside">
        <Brand />
        <div className="login-pitch">
          <h2>所有账号，一处管理</h2>
          <p>集中整理不同平台的账号、密码与双重验证。</p>
          <VaultArt />
        </div>
        <ul className="login-points">
          <li>
            <Icon name="shield-check" />
            查看凭据前二次验证
          </li>
          <li>
            <Icon name="layers" />
            每次修改保留历史版本
          </li>
          <li>
            <Icon name="lock-keyhole" />
            内置 TOTP 动态验证码
          </li>
        </ul>
      </section>
      <section className="login-main">
        <ThemeToggleButton className="floating-theme-toggle" />
        <div className="login-card">
          <div className="login-brand">
            <Brand />
          </div>
          <h1>{challengeId ? '两步验证' : '欢迎回来'}</h1>
          <p className="login-lead">
            {challengeId ? `请输入验证器中${BRAND_NAME}的动态验证码。` : `登录你的${BRAND_NAME}`}
          </p>
          <OfflineBanner />

          {challengeId ? (
            <TotpLoginForm
              submitting={submitting}
              error={error}
              onSubmit={(code) =>
                void submitPassword((signal) => completeTotpLogin(challengeId, code, signal))
              }
              onBack={() => {
                setError(undefined)
                setChallengeId(undefined)
              }}
            />
          ) : (
            <Form<PasswordCredentials>
              form={form}
              layout="vertical"
              size="large"
              requiredMark={false}
              disabled={submitting || busy}
              onFinish={(values) => void submitPassword((signal) => login(values, signal))}
            >
              {enabled && (
                <>
                  <Button
                    block
                    loading={busy}
                    icon={<Icon name="lock-keyhole" />}
                    onClick={() => void explicit()}
                  >
                    使用通行密钥登录
                  </Button>
                  <div className="or-divider">或使用密码</div>
                </>
              )}
              {error != null && <QueryError error={error} />}
              <Form.Item
                label="邮箱"
                name="email"
                rules={[{ required: true, type: 'email', message: '请输入有效的邮箱地址' }]}
              >
                <Input
                  autoFocus
                  autoComplete={enabled ? 'username webauthn' : 'username'}
                  inputMode="email"
                  prefix={<Icon name="user" />}
                  placeholder="请输入邮箱"
                />
              </Form.Item>
              <Form.Item
                label="密码"
                name="password"
                rules={[{ required: true, message: '请输入密码' }]}
              >
                <Input.Password
                  ref={passwordInput}
                  autoComplete="current-password"
                  prefix={<Icon name="lock-keyhole" />}
                  placeholder="请输入密码"
                />
              </Form.Item>
              <Button block type="primary" htmlType="submit" loading={submitting}>
                登录
              </Button>
            </Form>
          )}
        </div>
      </section>
    </main>
  )
}

const artRows = [
  { mark: 'G', name: 'w••••@gmail.com', on: true },
  { mark: 'H', name: 'r••••', on: true },
  { mark: 'S', name: 'SHA256:1Wny••••', on: false },
]

/** Decorative preview of vault entries. Carries no information. */
function VaultArt() {
  return (
    <div className="vault-art" aria-hidden>
      {artRows.map(({ mark, name, on }) => (
        <div key={mark} className="vault-art-row">
          <b>{mark}</b>
          <span>
            <i />
            <code>{name}</code>
          </span>
          {on && <Icon name="shield-check" />}
        </div>
      ))}
    </div>
  )
}

function TotpLoginForm({
  submitting,
  error,
  onBack,
  onSubmit,
}: {
  submitting: boolean
  error: unknown
  onBack: () => void
  onSubmit: (code: string) => void
}) {
  const [form] = Form.useForm<{ code: string }>()
  const codeInput = useRef<InputRef>(null)
  useEffect(() => {
    if (error != null && !submitting) codeInput.current?.focus()
  }, [error, submitting])
  return (
    <Form
      form={form}
      layout="vertical"
      size="large"
      disabled={submitting}
      requiredMark={false}
      clearOnDestroy
      onFinish={({ code }) => {
        form.setFieldValue('code', undefined)
        onSubmit(code)
      }}
    >
      {error != null && <QueryError error={error} />}
      <TotpCodeField autoFocus inputRef={codeInput} />
      <Flex vertical gap="small">
        <Button block type="primary" htmlType="submit" loading={submitting}>
          验证并登录
        </Button>
        <Button block type="text" onClick={onBack}>
          返回密码登录
        </Button>
      </Flex>
    </Form>
  )
}
