import { useEffect, useRef, useState } from 'react'
import { Alert, Button, Form, Input, Modal } from 'antd'
import { useMutation } from '@tanstack/react-query'
import { QueryError } from '@/components/QueryError'
import { ErrorCode } from '@/generated/error-codes.generated'
import { VaultAccountKind } from '@/generated/enums.generated'
import { AppError } from '@/lib/api/app-error'
import { deleteAccount, type Account } from '@/lib/api/accounts'
import { passkeyDeleteAccount, usePasskeysEnabled } from '@/lib/api/passkeys'

export function DeleteAccountDialog({
  account,
  close,
  refresh,
  deleted,
}: {
  account: Account
  close: () => void
  refresh: () => void
  deleted: () => void
}) {
  const [form] = Form.useForm<{ currentPassword: string }>()
  const passkeysEnabled = usePasskeysEnabled()
  const active = useRef<AbortController | null>(null)
  const [selectingPasskey, setSelectingPasskey] = useState(false)
  useEffect(() => () => active.current?.abort(), [])
  const submit = useMutation({
    gcTime: 0,
    meta: { errorPresentation: 'local' },
    mutationFn: async (method: 'password' | 'passkey') => {
      const password = method === 'password' ? form.getFieldValue('currentPassword') : undefined
      form.resetFields()
      if (method === 'password') {
        return deleteAccount(account.id, account.revision, password)
      }

      const controller = new AbortController()
      active.current = controller
      setSelectingPasskey(true)
      try {
        await passkeyDeleteAccount(account.id, account.revision, controller.signal, () => {
          setSelectingPasskey(false)
        })
      } finally {
        active.current = null
        setSelectingPasskey(false)
      }
    },
  })
  const committing = submit.isPending && !selectingPasskey
  function verify(method: 'password' | 'passkey') {
    if (!submit.isPending) submit.mutate(method, { onSuccess: deleted })
  }
  function cancel() {
    active.current?.abort()
    close()
  }
  const refreshRequired =
    submit.error instanceof AppError &&
    (submit.error.code === ErrorCode.ConcurrencyConflict ||
      submit.error.code === ErrorCode.VaultAccountNotFound)
  const title = account.kind === VaultAccountKind.SshKey ? '删除 SSH 密钥' : '删除账号'

  return (
    <Modal
      open
      title={title}
      footer={null}
      onCancel={cancel}
      closable={!committing}
      keyboard={!committing}
      mask={{ closable: !committing }}
    >
      <p>
        将永久删除 <strong>{account.displayName}</strong> 及其全部凭据历史。删除后无法恢复。
      </p>
      {refreshRequired ? (
        <Alert
          type="warning"
          title="条目已更新或删除，请刷新列表。"
          action={<Button onClick={refresh}>刷新列表</Button>}
        />
      ) : (
        <Form
          form={form}
          layout="vertical"
          clearOnDestroy
          disabled={submit.isPending}
          onFinish={() => verify('password')}
        >
          {submit.error && <QueryError error={submit.error} />}
          {passkeysEnabled && (
            <>
              <Button
                block
                danger
                loading={submit.isPending && submit.variables === 'passkey'}
                onClick={() => verify('passkey')}
              >
                使用通行密钥验证并删除
              </Button>
              <div className="or-divider">或使用密码</div>
            </>
          )}
          <Form.Item
            name="currentPassword"
            label="本站登录密码"
            rules={[{ required: true, message: '请输入本站登录密码' }]}
          >
            <Input.Password autoComplete="current-password" autoFocus maxLength={4096} />
          </Form.Item>
          <div className="modal-footer-actions">
            <Button disabled={committing} onClick={cancel}>
              取消
            </Button>
            <Button
              type="primary"
              danger
              loading={submit.isPending && submit.variables === 'password'}
              htmlType="submit"
            >
              验证并删除
            </Button>
          </div>
        </Form>
      )}
    </Modal>
  )
}
