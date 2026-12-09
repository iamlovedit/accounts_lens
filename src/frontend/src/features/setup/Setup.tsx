import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Checkbox, Form, Input, InputNumber, Result, Spin, Steps } from 'antd'
import { Brand, Icon } from '@/components/Brand'
import { PasswordStrengthMeter } from '@/components/PasswordStrengthMeter'
import { useDocumentTitle } from '@/hooks/useDocumentTitle'
import { ThemeProvider } from '@/providers/AppProviders'
import '@/features/setup/Setup.css'

const titles = ['验证安装凭证', '连接 PostgreSQL', '连接 Redis', '通行密钥', '创建管理员']
const required = [{ required: true, message: '请填写此项' }]
const TOKEN_COMMAND = 'docker compose exec accounts-lens cat /app/data/setup.token'
const ORIGIN_PATTERN = /^(https:\/\/[^/?#@\s]+|http:\/\/localhost(:\d+)?)$/
const defaults = {
  pgHost: 'postgres',
  pgPort: 5432,
  database: 'accounts-lens',
  pgUser: 'postgres',
  redisHost: 'redis',
  redisPort: 6379,
  redisDb: 0,
}

async function submit(action: string, token: string, body: object) {
  if (window.isSecureContext === false) throw new Error('请通过 HTTPS 或本机地址打开安装页面。')
  const response = await fetch('/setup/' + action, {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json', 'X-Setup-Token': token.trim() },
    body: JSON.stringify(body),
  })
  if (response.status === 429) throw new Error('请求过于频繁，请稍后重试。')
  if (response.status === 409) throw new Error('正在安装或已完成，请稍后刷新首页。')
  const result = await response.json().catch(() => null)
  if (!response.ok || !result)
    throw new Error(result?.message || '安装服务不可用，请检查服务状态或返回首页。')
  return result
}

function Connection({ postgres }: { postgres: boolean }) {
  const prefix = postgres ? 'pg' : 'redis'
  return (
    <>
      <p>请填写应用容器能访问的地址。使用默认 Compose 部署时，密码见服务器上的 .env 文件。</p>
      <div className="setup-address">
        <Form.Item name={prefix + 'Host'} label="主机" rules={required}>
          <Input autoFocus />
        </Form.Item>
        <Form.Item name={prefix + 'Port'} label="端口" rules={required}>
          <InputNumber min={1} max={65535} precision={0} />
        </Form.Item>
      </div>
      {postgres ? (
        <Form.Item name="database" label="数据库名" rules={required}>
          <Input />
        </Form.Item>
      ) : (
        <Form.Item name="redisDb" label="数据库编号" rules={required}>
          <InputNumber min={0} precision={0} />
        </Form.Item>
      )}
      <Form.Item
        name={prefix + 'User'}
        label={postgres ? '用户名' : 'ACL 用户名（可选）'}
        rules={postgres ? required : []}
      >
        <Input autoComplete="off" />
      </Form.Item>
      <Form.Item name={prefix + 'Password'} label="密码">
        <Input.Password autoComplete="new-password" />
      </Form.Item>
      <Form.Item name={prefix + 'Tls'} valuePropName="checked">
        <Checkbox>要求 TLS 并验证服务器证书</Checkbox>
      </Form.Item>
    </>
  )
}

function Complete() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setInterval(async () => {
      try {
        const response = await fetch('/health/ready', {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (response.ok) window.location.replace('/')
      } catch {
        /* 切换服务期间端口会短暂关闭。 */
      }
    }, 1500)
    const timeout = window.setTimeout(() => setSlow(true), 30000)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.clearTimeout(timeout)
    }
  }, [])
  return (
    <Result
      status="success"
      title="安装完成"
      subTitle="请安全备份应用数据目录、外部配置和数据库。丢失密钥将无法解密已保存的凭据。"
      extra={
        <div className="setup-complete-status">
          <p role="status">
            {!slow && <Spin size="small" />}
            <span>
              {slow
                ? '服务仍未就绪，请检查容器日志和依赖状态。'
                : '正在启动服务，就绪后将自动进入登录页。'}
            </span>
          </p>
          <a href="/" className="route-error-home">
            返回首页
          </a>
        </div>
      }
    />
  )
}

export function Setup() {
  useDocumentTitle('首次部署')
  const [form] = Form.useForm()
  const watchedPassword = Form.useWatch<string | undefined>('password', form)
  const [step, setStep] = useState(0)
  const [existing, setExisting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copiedCmd, setCopiedCmd] = useState(false)
  const copyTimer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(copyTimer.current), [])

  const detectedOrigin =
    typeof window !== 'undefined' && ORIGIN_PATTERN.test(window.location.origin)
      ? window.location.origin
      : undefined

  async function copyCommand() {
    try {
      await navigator.clipboard.writeText(TOKEN_COMMAND)
      setCopiedCmd(true)
      window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => setCopiedCmd(false), 1800)
    } catch {
      // Clipboard may be unavailable; the code block supports click-to-select-all.
    }
  }

  async function next() {
    setError('')
    setBusy(true)
    const { token, ...values } = form.getFieldsValue(true)
    try {
      if (step === 0) {
        const result = await submit('verify', token, {})
        setExisting(result.existing)
        setStep(result.existing ? 4 : 1)
      } else if (step === 4) {
        await submit('install', token, values)
        form.resetFields()
        setStep(5)
      } else {
        if (step === 1)
          await submit('postgres', token, {
            pgHost: values.pgHost,
            pgPort: values.pgPort,
            pgUser: values.pgUser,
            pgPassword: values.pgPassword,
            database: values.database,
            pgTls: values.pgTls,
          })
        if (step === 2)
          await submit('redis', token, {
            redisHost: values.redisHost,
            redisPort: values.redisPort,
            redisDb: values.redisDb,
            redisUser: values.redisUser,
            redisPassword: values.redisPassword,
            redisTls: values.redisTls,
          })
        setStep(step + 1)
      }
    } catch (e) {
      setError(
        e instanceof Error && !(e instanceof TypeError)
          ? e.message
          : '无法连接安装服务，请检查网络。若刚提交安装，请先查看首页。',
      )
    } finally {
      setBusy(false)
    }
  }
  return (
    <ThemeProvider>
      <main className="setup-page">
        <div className="setup-shell">
          <Brand />
          <section className="setup-card">
            {step === 5 ? (
              <Complete />
            ) : (
              <>
                <Steps
                  size="small"
                  responsive={false}
                  current={existing && step === 4 ? 1 : step}
                  items={(existing ? [titles[0], titles[4]] : titles).map((title) => ({
                    title: <span className="setup-step">{title}</span>,
                  }))}
                />
                <h1>{titles[step]}</h1>
                {error && <Alert type="error" role="alert" title={error} />}
                <Form
                  form={form}
                  layout="vertical"
                  initialValues={defaults}
                  disabled={busy}
                  onFinish={() => void next()}
                  requiredMark={false}
                >
                  <div key={step}>
                    {step === 0 && (
                      <>
                        <p>
                          请在部署服务器读取一次性安装凭证。使用 Docker Compose 时运行以下命令。
                        </p>
                        <div className="setup-command">
                          <code>{TOKEN_COMMAND}</code>
                          <Button
                            size="small"
                            type="text"
                            className={copiedCmd ? 'copy-btn-copied' : undefined}
                            icon={<Icon name={copiedCmd ? 'check' : 'copy'} />}
                            onClick={() => void copyCommand()}
                          >
                            {copiedCmd ? '已复制' : '复制'}
                          </Button>
                        </div>
                        <Form.Item name="token" label="安装凭证" rules={required}>
                          <Input.Password autoFocus autoComplete="off" />
                        </Form.Item>
                      </>
                    )}
                    {(step === 1 || step === 2) && <Connection postgres={step === 1} />}
                    {step === 3 && (
                      <>
                        <p>
                          如需使用指纹、面容或安全密钥登录，请填写浏览器访问本站的完整来源。留空可暂不开启。
                        </p>
                        <Form.Item
                          name="origin"
                          label="公开来源（可选）"
                          extra={
                            detectedOrigin && (
                              <Button
                                type="link"
                                size="small"
                                style={{ paddingInline: 0 }}
                                onClick={() => form.setFieldValue('origin', detectedOrigin)}
                              >
                                填入当前地址（{detectedOrigin}）
                              </Button>
                            )
                          }
                          rules={[
                            {
                              pattern: ORIGIN_PATTERN,
                              message: '请填写 HTTPS 来源，不含路径或末尾斜杠',
                            },
                          ]}
                        >
                          <Input autoFocus placeholder="https://accounts.example.com" />
                        </Form.Item>
                      </>
                    )}
                    {step === 4 && (
                      <>
                        <p>
                          {existing ? '将沿用服务器现有配置。' : '系统将自动生成独立密钥。'}
                          安装会迁移数据库，仅在没有用户时创建首个管理员。请备份应用数据目录和数据库。
                        </p>
                        <Form.Item
                          name="email"
                          label="管理员邮箱"
                          rules={[...required, { type: 'email', message: '请输入有效邮箱' }]}
                        >
                          <Input autoFocus autoComplete="username" />
                        </Form.Item>
                        <Form.Item
                          name="password"
                          label="登录密码"
                          extra={<PasswordStrengthMeter password={watchedPassword} />}
                          rules={[
                            ...required,
                            { min: 12, max: 128, message: '请输入 12 至 128 个字符' },
                          ]}
                        >
                          <Input.Password
                            placeholder="12 至 128 个字符"
                            autoComplete="new-password"
                          />
                        </Form.Item>
                        <Form.Item
                          name="confirm"
                          label="确认密码"
                          dependencies={['password']}
                          rules={[
                            ...required,
                            {
                              validator: (_, value) =>
                                value === form.getFieldValue('password')
                                  ? Promise.resolve()
                                  : Promise.reject(new Error('两次密码不一致')),
                            },
                          ]}
                        >
                          <Input.Password autoComplete="new-password" />
                        </Form.Item>
                      </>
                    )}
                  </div>
                  <div className="setup-actions">
                    {step > 0 && (
                      <Button
                        onClick={() => {
                          setError('')
                          setStep(existing ? 0 : step - 1)
                        }}
                      >
                        上一步
                      </Button>
                    )}
                    <Button type="primary" htmlType="submit" loading={busy}>
                      {
                        ['验证并继续', '测试连接并继续', '测试连接并继续', '下一步', '完成安装'][
                          step
                        ]
                      }
                    </Button>
                  </div>
                </Form>
              </>
            )}
          </section>
        </div>
      </main>
    </ThemeProvider>
  )
}
