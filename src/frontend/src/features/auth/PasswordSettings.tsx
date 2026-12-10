import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Flex, Form, Input, type InputRef } from 'antd'
import { FormPasswordStrength } from '@/components/PasswordStrengthMeter'
import { QueryError } from '@/components/QueryError'
import { ErrorCode } from '@/generated/error-codes.generated'
import { useAbortController } from '@/hooks/useAbortController'
import { AppError } from '@/lib/api/app-error'
import { changePassword, type ChangePasswordRequest } from '@/lib/api/auth'

const passwordLength = { min: 12, max: 128 }
const passwordHint = `使用 ${passwordLength.min}–${passwordLength.max} 个字符`

type PasswordChangeOutcome =
  | { status: 'changed'; revokedCount: number }
  | { status: 'revocation-incomplete' }

export function PasswordSettings({ onCompleted }: { onCompleted: () => void }) {
  const [editing, setEditing] = useState(false)
  const [outcome, setOutcome] = useState<PasswordChangeOutcome>()

  return (
    <section className="profile-password-section">
      <h3 className="profile-panel-heading">登录密码</h3>
      {editing ? (
        <ChangePasswordForm
          onCancel={() => setEditing(false)}
          onSaved={(result) => {
            setOutcome(result)
            setEditing(false)
            onCompleted()
          }}
        />
      ) : (
        <Flex vertical gap="small" align="flex-start">
          {outcome?.status === 'changed' && (
            <Alert
              type="success"
              title="登录密码已修改"
              description={`本次自动退出 ${outcome.revokedCount} 个其他会话。`}
              showIcon
            />
          )}
          {outcome?.status === 'revocation-incomplete' && (
            <Alert
              type="warning"
              title="登录密码已修改"
              description="请到「登录会话」重试「退出所有其他会话」。"
              showIcon
            />
          )}
          <Button
            onClick={() => {
              setOutcome(undefined)
              setEditing(true)
            }}
          >
            修改登录密码
          </Button>
        </Flex>
      )}
    </section>
  )
}

function ChangePasswordForm({
  onCancel,
  onSaved,
}: {
  onCancel: () => void
  onSaved: (outcome: PasswordChangeOutcome) => void
}) {
  const [form] = Form.useForm<ChangePasswordRequest>()
  const currentPasswordInput = useRef<InputRef>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const request = useAbortController()

  useEffect(() => {
    if (error != null && !busy) {
      currentPasswordInput.current?.focus()
    }
  }, [error, busy])

  async function submit(values: ChangePasswordRequest) {
    const controller = request.start()
    if (!controller) return
    setBusy(true)
    setError(undefined)
    try {
      const { revokedCount } = await changePassword(values, controller.signal)
      if (!controller.signal.aborted) onSaved({ status: 'changed', revokedCount })
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof AppError && error.code === ErrorCode.SessionRevocationIncomplete) {
        onSaved({ status: 'revocation-incomplete' })
      } else {
        form.setFieldValue('currentPassword', '')
        setError(error)
      }
    } finally {
      request.finish(controller)
      if (!controller.signal.aborted) setBusy(false)
    }
  }

  return (
    <Form<ChangePasswordRequest>
      form={form}
      clearOnDestroy
      disabled={busy}
      layout="vertical"
      name="change-login-password"
      onFinish={submit}
    >
      {error != null && (
        <Form.Item>
          <QueryError error={error} />
        </Form.Item>
      )}
      <Form.Item
        name="currentPassword"
        label="当前密码"
        rules={[{ required: true, message: '请输入当前密码' }]}
      >
        <Input.Password ref={currentPasswordInput} autoFocus autoComplete="current-password" />
      </Form.Item>
      <Form.Item
        name="newPassword"
        label="新密码"
        dependencies={['currentPassword']}
        extra={
          <>
            <div>{passwordHint}</div>
            <FormPasswordStrength form={form} name="newPassword" />
          </>
        }
        rules={[
          { required: true, whitespace: true, message: '请输入新密码' },
          { ...passwordLength, message: `请${passwordHint}` },
          ({ getFieldValue }) => ({
            validator: (_, value) =>
              value && value === getFieldValue('currentPassword')
                ? Promise.reject(new Error('新密码须与当前密码不同'))
                : Promise.resolve(),
          }),
        ]}
      >
        <Input.Password autoComplete="new-password" />
      </Form.Item>
      <Form.Item
        name="confirmNewPassword"
        label="确认新密码"
        dependencies={['newPassword']}
        rules={[
          { required: true, message: '请确认新密码' },
          ({ getFieldValue }) => ({
            validator: (_, value) =>
              value && value !== getFieldValue('newPassword')
                ? Promise.reject(new Error('两次输入的新密码不一致'))
                : Promise.resolve(),
          }),
        ]}
      >
        <Input.Password autoComplete="new-password" />
      </Form.Item>
      <Form.Item>
        <p className="profile-panel-note">修改后只保留当前会话，其他设备需要重新登录。</p>
      </Form.Item>
      <Flex gap="small" justify="end" wrap>
        <Button onClick={onCancel}>取消</Button>
        <Button type="primary" htmlType="submit" loading={busy}>
          确认修改
        </Button>
      </Flex>
    </Form>
  )
}
