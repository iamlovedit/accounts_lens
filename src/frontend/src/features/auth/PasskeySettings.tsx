import { useEffect, useRef, useState } from 'react'
import { Button, Flex, Form, Input, Skeleton, Typography } from 'antd'
import { useQuery } from '@tanstack/react-query'
import { QueryError } from '@/components/QueryError'
import {
  deletePasskey,
  listPasskeys,
  registerPasskey,
  renamePasskey,
  usePasskeysStatus,
  type Passkey,
} from '@/lib/api/passkeys'

type Edit = { action: '添加' } | { action: '重命名' | '删除'; key: Passkey }

export function PasskeySettings() {
  const { supported, status } = usePasskeysStatus()

  if (supported && status.data?.enabled) return <PasskeyManagement />

  return (
    <section>
      <h3 className="profile-panel-heading">通行密钥</h3>
      {!supported ? (
        <p className="profile-panel-note">当前浏览器不支持通行密钥</p>
      ) : status.isPending ? (
        <Skeleton active title={false} paragraph={{ rows: 2 }} />
      ) : status.isError ? (
        <QueryError
          error={status.error}
          onRetry={() => void status.refetch()}
          retrying={status.isFetching}
        />
      ) : (
        <p className="profile-panel-note">本站未启用通行密钥</p>
      )}
    </section>
  )
}

function PasskeyManagement() {
  const [edit, setEdit] = useState<Edit | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>()
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const list = useQuery({
    queryKey: ['passkeys', 'mine'],
    gcTime: 0,
    queryFn: ({ signal }) => listPasskeys(signal),
    meta: { errorPresentation: 'local' },
  })
  function change(next: Edit | null) {
    active.current?.abort()
    setBusy(false)
    setError(undefined)
    setEdit(next)
  }
  async function save({ name, password }: { name: string; password: string }) {
    if (!edit || busy) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    setBusy(true)
    setError(undefined)
    try {
      if (edit.action === '添加') await registerPasskey(name, password, signal)
      else if (edit.action === '删除') await deletePasskey(edit.key.id, password, signal)
      else await renamePasskey(edit.key.id, name, signal)
      if (!signal.aborted) {
        change(null)
        void list.refetch()
      }
    } catch (e) {
      if (!signal.aborted) {
        setError(e)
        setBusy(false)
      }
    }
  }
  return (
    <section>
      <h3 className="profile-panel-heading">{edit ? edit.action + '通行密钥' : '通行密钥'}</h3>
      {edit ? (
        <Form
          clearOnDestroy
          layout="vertical"
          onFinish={save}
          disabled={busy}
          initialValues={{ name: 'key' in edit ? edit.key.name : '' }}
        >
          {error != null && <QueryError error={error} />}
          {edit.action === '删除' ? (
            <p>
              确认删除「{edit.key.name}
              」？删除后它将无法登录或解锁本站。设备中保存的副本需自行移除。
            </p>
          ) : (
            <Form.Item
              name="name"
              label="名称"
              rules={[{ required: true, whitespace: true, message: '请输入名称' }]}
            >
              <Input autoFocus maxLength={64} placeholder="例如 MacBook Pro" />
            </Form.Item>
          )}
          {edit.action !== '重命名' && (
            <Form.Item
              name="password"
              label="本站登录密码"
              rules={[{ required: true, message: '请输入本站登录密码' }]}
            >
              <Input.Password autoComplete="current-password" autoFocus={edit.action === '删除'} />
            </Form.Item>
          )}
          <Flex gap="small" justify="end" wrap>
            <Button disabled={false} onClick={() => change(null)}>
              取消
            </Button>
            <Button htmlType="submit" type="primary" danger={edit.action === '删除'} loading={busy}>
              确认{edit.action}
            </Button>
          </Flex>
        </Form>
      ) : (
        <Flex vertical gap="middle">
          <p className="profile-panel-note">
            使用设备指纹、面容或 PIN 登录和解锁。你仍可使用本站密码。
          </p>
          {list.isPending && <Skeleton active title={false} paragraph={{ rows: 2 }} />}
          {list.error && <QueryError error={list.error} onRetry={() => void list.refetch()} />}
          {list.data?.length === 0 && <p className="profile-panel-note">尚未添加通行密钥</p>}
          {list.data?.map((key) => (
            <Flex key={key.id} vertical gap={4}>
              <Typography.Text strong>{key.name}</Typography.Text>
              <small className="profile-panel-note">
                创建于 {new Date(key.createdAt).toLocaleString()} · 最近使用{' '}
                {key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleString() : '从未'}
              </small>
              <Flex gap="small" wrap>
                <Button onClick={() => change({ action: '重命名', key })}>重命名</Button>
                <Button danger onClick={() => change({ action: '删除', key })}>
                  删除
                </Button>
              </Flex>
            </Flex>
          ))}
          <Button
            type="primary"
            style={{ alignSelf: 'flex-start' }}
            onClick={() => change({ action: '添加' })}
          >
            添加通行密钥
          </Button>
        </Flex>
      )}
    </section>
  )
}
