import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Flex,
  Form,
  Input,
  QRCode,
  Skeleton,
  Tag,
  Typography,
  type InputRef,
} from 'antd'
import { QueryError } from '@/components/QueryError'
import { TotpCodeField } from '@/features/auth/TotpCodeField'
import { ErrorCode } from '@/generated/error-codes.generated'
import { useAbortController } from '@/hooks/useAbortController'
import { AppError } from '@/lib/api/app-error'
import { splitBase32Secret } from '@/lib/format/totp'
import {
  disableLoginTotp,
  enableLoginTotp,
  loginTotpStatus,
  startLoginTotp,
  type LoginTotpSetup,
  type LoginTotpStatus,
} from '@/lib/api/auth'

type Editor = { type: 'start' | 'disable' } | { type: 'confirm'; setup: LoginTotpSetup }

export function LoginTotpSettings({ userId }: { userId: string }) {
  const client = useQueryClient()
  const queryKey = ['login-totp', userId]
  const status = useQuery({
    queryKey,
    queryFn: ({ signal }) => loginTotpStatus(signal),
    staleTime: 30_000,
    meta: { errorPresentation: 'local' },
  })
  const [editor, setEditor] = useState<Editor>()
  const [notification, setNotification] = useState<string>()
  const [error, setError] = useState<unknown>()
  const [busy, setBusy] = useState(false)
  const request = useAbortController()

  async function submit(values: { currentPassword: string; code: string }) {
    if (!editor) return
    const controller = request.start()
    if (!controller) return
    const { signal } = controller
    setBusy(true)
    setError(undefined)
    try {
      if (editor.type === 'start') {
        const setup = await startLoginTotp(values.currentPassword, signal)
        if (!signal.aborted) setEditor({ type: 'confirm', setup })
        return
      }

      const updated =
        editor.type === 'confirm'
          ? await enableLoginTotp(editor.setup.setupId, values.code, signal)
          : await disableLoginTotp(values.currentPassword, values.code, signal)
      if (signal.aborted) return
      client.setQueryData<LoginTotpStatus>(queryKey, updated)
      setEditor(undefined)
      setNotification(updated.enabled ? '已启用两步验证' : '已停用两步验证')
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof AppError && error.code === ErrorCode.TotpFlowInvalid) {
        setEditor(undefined)
        void status.refetch()
      }
      setError(error)
    } finally {
      request.finish(controller)
      if (!signal.aborted) setBusy(false)
    }
  }

  return (
    <Flex
      component="section"
      vertical
      align="stretch"
      gap="small"
      className="profile-password-section"
      aria-labelledby="login-totp-title"
    >
      <Flex justify="space-between" align="center" gap="small">
        <h3 id="login-totp-title" className="profile-panel-heading">
          登录两步验证
        </h3>
        {status.data && (
          <Tag color={status.data.enabled ? 'success' : 'default'}>
            {status.data.enabled ? '已启用' : '未启用'}
          </Tag>
        )}
      </Flex>
      <p className="profile-panel-note">启用后，使用密码登录时还需输入验证器生成的动态验证码。</p>
      {status.isPending && <Skeleton active title={false} paragraph={{ rows: 1 }} />}
      {status.isError && (
        <QueryError
          error={status.error}
          onRetry={() => void status.refetch()}
          retrying={status.isFetching}
        />
      )}
      {error != null && <QueryError error={error} />}
      {notification && <Alert type="success" title={notification} showIcon />}
      {editor ? (
        <TotpSettingsForm
          key={editor.type}
          editor={editor}
          busy={busy}
          error={error}
          onSubmit={(values) => void submit(values)}
          onCancel={() => {
            setEditor(undefined)
            setError(undefined)
          }}
        />
      ) : (
        status.data && (
          <Button
            style={{ alignSelf: 'flex-start' }}
            danger={status.data.enabled}
            onClick={() => {
              setNotification(undefined)
              setError(undefined)
              setEditor({ type: status.data.enabled ? 'disable' : 'start' })
            }}
          >
            {status.data.enabled ? '停用两步验证' : '启用两步验证'}
          </Button>
        )
      )}
    </Flex>
  )
}

function TotpSettingsForm({
  editor,
  busy,
  error,
  onSubmit,
  onCancel,
}: {
  editor: Editor
  busy: boolean
  error: unknown
  onSubmit: (values: { currentPassword: string; code: string }) => void
  onCancel: () => void
}) {
  const [form] = Form.useForm<{ currentPassword: string; code: string }>()
  const passwordInput = useRef<InputRef>(null)
  const codeInput = useRef<InputRef>(null)
  const setup = editor.type === 'confirm' ? editor.setup : undefined
  const secretChunks = setup ? splitBase32Secret(setup.secret) : []
  useEffect(() => {
    if (error != null && !busy) {
      if (editor.type === 'confirm') codeInput.current?.focus()
      else passwordInput.current?.focus()
    }
  }, [editor.type, error, busy])
  return (
    <Form
      form={form}
      clearOnDestroy
      disabled={busy}
      layout="vertical"
      name={`login-totp-${editor.type}`}
      onFinish={(values) => {
        form.resetFields()
        onSubmit(values)
      }}
    >
      {setup ? (
        <Flex vertical align="start" gap="small" className="totp-setup-box">
          <p className="profile-panel-note">用验证器扫描二维码，或手动输入下方密钥。</p>
          <div className="totp-qr-frame">
            <QRCode
              type="svg"
              value={setup.otpauthUri}
              color="#000"
              bgColor="#fff"
              bordered={false}
              aria-label="验证器绑定二维码"
            />
          </div>
          <Typography.Text code copyable={{ text: setup.secret }}>
            {secretChunks.map((chunk, index) => (
              <span key={index} className="secret-chunk">
                {chunk}
              </span>
            ))}
          </Typography.Text>
        </Flex>
      ) : (
        <Form.Item
          label="当前密码"
          name="currentPassword"
          rules={[{ required: true, message: '请输入当前密码' }]}
        >
          <Input.Password ref={passwordInput} autoFocus autoComplete="current-password" />
        </Form.Item>
      )}
      {editor.type !== 'start' && <TotpCodeField autoFocus={!!setup} inputRef={codeInput} />}
      <Flex gap="small" justify="end" wrap>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" danger={editor.type === 'disable'} htmlType="submit" loading={busy}>
          {editor.type === 'start'
            ? '继续绑定'
            : editor.type === 'confirm'
              ? '确认启用'
              : '确认停用'}
        </Button>
      </Flex>
    </Form>
  )
}
