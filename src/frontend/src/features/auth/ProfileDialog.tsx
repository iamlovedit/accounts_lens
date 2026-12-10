import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Alert,
  Button,
  Descriptions,
  Empty,
  Modal,
  Popconfirm,
  Skeleton,
  Space,
  Tabs,
  Tag,
  Typography,
} from 'antd'
import { Icon } from '@/components/Brand'
import { QueryError } from '@/components/QueryError'
import { LoginTotpSettings } from '@/features/auth/LoginTotpSettings'
import { PasskeySettings } from '@/features/auth/PasskeySettings'
import { PasswordSettings } from '@/features/auth/PasswordSettings'
import type { LoginMethod, UserRole } from '@/generated/enums.generated'
import { formatDateTime, formatRelativeTime } from '@/lib/format/datetime'
import {
  getProfile,
  listSessions,
  revokeOtherSessions,
  revokeSession,
  type ActiveSession,
  type Profile,
} from '@/lib/api/auth'

const roles: Record<UserRole, string> = {
  platformAdmin: '平台管理员',
  systemMaintenance: '系统维护员',
}
const methods: Record<LoginMethod, string> = {
  password: '密码',
  passkey: '通行密钥',
}

function LocalTime({ value, relative = false }: { value: string; relative?: boolean }) {
  const full = formatDateTime(value)
  return (
    <time dateTime={value} title={relative ? full : undefined}>
      {relative ? formatRelativeTime(value) : full}
    </time>
  )
}

const activeSessionsKey = (userId: string) => ['active-sessions', userId]

function ActiveSessions({ userId }: { userId: string }) {
  const client = useQueryClient()
  const queryKey = activeSessionsKey(userId)
  const sessions = useQuery({
    queryKey,
    queryFn: ({ signal }) => listSessions(signal),
    staleTime: 30_000,
    meta: { errorPresentation: 'local' },
  })
  const hasOtherSessions = sessions.data?.some((session) => !session.isCurrent) ?? false
  const revoke = useMutation({
    mutationFn: async (id: string | null) => {
      if (id === null) return revokeOtherSessions()
      await revokeSession(id)
      return undefined
    },
    meta: { errorPresentation: 'local' },
    onSuccess: (_, id) => {
      client.setQueryData<ActiveSession[]>(queryKey, (previous) =>
        previous?.filter((session) => (id === null ? session.isCurrent : session.id !== id)),
      )
    },
    onSettled: () => client.invalidateQueries({ queryKey }),
  })

  return (
    <section className="profile-session-section">
      <div className="profile-session-heading">
        <h3 className="profile-panel-heading">
          有效会话{sessions.data ? `（${sessions.data.length}）` : ''}
        </h3>
        {sessions.data && (
          <Space size={4} wrap>
            <Button
              type="link"
              size="small"
              loading={sessions.isFetching}
              onClick={() => void sessions.refetch()}
            >
              刷新
            </Button>
            <Popconfirm
              title="退出所有其他会话？"
              description="当前会话会保留。其他设备需要重新登录。"
              okText="确认退出"
              cancelText="取消"
              okButtonProps={{ danger: true }}
              disabled={!hasOtherSessions || revoke.isPending}
              onConfirm={() => revoke.mutate(null)}
            >
              <Button
                danger
                type="link"
                size="small"
                disabled={!hasOtherSessions || revoke.isPending}
                loading={revoke.isPending && revoke.variables === null}
              >
                退出所有其他会话
              </Button>
            </Popconfirm>
          </Space>
        )}
      </div>
      {sessions.isPending && <Skeleton active title={false} paragraph={{ rows: 2 }} />}
      {sessions.isError && (
        <QueryError
          error={sessions.error}
          onRetry={() => void sessions.refetch()}
          retrying={sessions.isFetching}
        />
      )}
      {revoke.isError && <QueryError error={revoke.error} />}
      {revoke.variables === null && revoke.data && (
        <Alert
          type="success"
          title={`本次退出 ${revoke.data.revokedCount} 个其他会话。`}
          showIcon
        />
      )}
      {typeof revoke.variables === 'string' && revoke.isSuccess && (
        <Alert type="success" title="已退出该会话。" showIcon />
      )}
      {sessions.data?.length === 0 && (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="暂无有效会话"
          className="profile-empty"
        />
      )}
      {!!sessions.data?.length && (
        <ul className="profile-sessions" aria-label="有效会话列表">
          {sessions.data.map((session) => {
            const {
              id,
              isCurrent,
              method,
              createdAt,
              expiresAt,
              sourceNetwork,
              device,
              browser,
              lastActiveAt,
            } = session
            const deviceName = device ?? '未知设备'
            const browserName = browser ?? '未知浏览器'
            return (
              <li key={id} className={isCurrent ? 'profile-session-current' : undefined}>
                <div className="profile-session-info">
                  <div className="profile-session-method">
                    <strong>{deviceName}</strong>
                    {isCurrent && <Tag color="success">当前会话</Tag>}
                  </div>
                  <small>
                    {browserName} · {method ? methods[method] + '登录' : '登录方式未知'}
                  </small>
                  <small>
                    最近活跃 {lastActiveAt ? <LocalTime value={lastActiveAt} relative /> : '未知'}
                  </small>
                  <small>
                    登录于 <LocalTime value={createdAt} />
                  </small>
                  <small>
                    有效至 <LocalTime value={expiresAt} />
                  </small>
                  <small>
                    来源网段 <span className="data">{sourceNetwork ?? '未知'}</span>
                  </small>
                </div>
                {!isCurrent && (
                  <Popconfirm
                    title="退出这个会话？"
                    description={
                      <>
                        <div>{deviceName + '上的 ' + browserName + ' 将需要重新登录。'}</div>
                        {lastActiveAt && (
                          <div>
                            最近活跃 <LocalTime value={lastActiveAt} />
                          </div>
                        )}
                      </>
                    }
                    okText="确认退出"
                    cancelText="取消"
                    okButtonProps={{ danger: true }}
                    disabled={revoke.isPending}
                    onConfirm={() => revoke.mutate(id)}
                  >
                    <Button
                      danger
                      size="small"
                      disabled={revoke.isPending}
                      loading={revoke.isPending && revoke.variables === id}
                    >
                      退出会话
                    </Button>
                  </Popconfirm>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function LoginHistory({ logins }: { logins: Profile['recentLogins'] }) {
  if (logins.length === 0) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description="暂无登录记录"
        className="profile-empty"
      />
    )
  }

  return (
    <>
      <p className="profile-activity-note">最近 10 次成功登录</p>
      <ol className="profile-logins" aria-label="最近登录记录">
        {logins.map(({ occurredAt, method, sourceNetwork }, index) => (
          <li key={occurredAt + '-' + index}>
            <span className="profile-login-time">
              <Icon name="shield-check" />
              <LocalTime value={occurredAt} />
            </span>
            <span className="profile-login-network">
              <span className="profile-activity-note">来源网段</span>{' '}
              <span className="data">{sourceNetwork ?? '未知'}</span>
            </span>
            <Tag color={method === 'passkey' ? 'success' : 'default'}>
              {method ? methods[method] : '方式未知'}
            </Tag>
          </li>
        ))}
      </ol>
    </>
  )
}

function ProfileTabs({ userId, open }: { userId: string; open: boolean }) {
  const client = useQueryClient()
  useEffect(
    () => () => {
      client.removeQueries({ queryKey: activeSessionsKey(userId) })
      client.removeQueries({ queryKey: ['login-totp', userId] })
      client.removeQueries({ queryKey: ['passkeys', 'mine'] })
    },
    [client, userId],
  )
  const profile = useQuery({
    queryKey: ['profile', userId],
    queryFn: ({ signal }) => getProfile(signal),
    gcTime: 0,
    meta: { errorPresentation: 'local' },
  })
  const data = profile.data
  const feedback = profile.isError ? (
    <QueryError
      error={profile.error}
      onRetry={() => void profile.refetch()}
      retrying={profile.isFetching}
    />
  ) : profile.isPending ? (
    <div role="status" aria-label="正在加载个人主页">
      <Skeleton active />
    </div>
  ) : null

  return (
    <Tabs
      className="profile-tabs"
      classNames={{ body: 'profile-tabs-body', content: 'profile-tab-content' }}
      styles={{
        item: { padding: '10px var(--profile-tab-padding)' },
        content: { paddingInlineStart: 'var(--profile-panel-padding)' },
      }}
      tabPlacement="start"
      tabBarGutter={4}
      defaultActiveKey="profile"
      items={[
        {
          key: 'profile',
          label: '个人资料',
          children: (
            <>
              {feedback}
              {data && (
                <Descriptions
                  size="small"
                  colon={false}
                  column={{ xs: 1, sm: 2 }}
                  layout="vertical"
                  items={[
                    { key: 'name', label: '显示名称', children: data.displayName },
                    {
                      key: 'email',
                      label: '登录邮箱',
                      children: <Typography.Text copyable>{data.email}</Typography.Text>,
                    },
                    { key: 'role', label: '角色', children: roles[data.role] ?? data.role },
                    {
                      key: 'created',
                      label: '账号创建时间',
                      children: <LocalTime value={data.createdAt} />,
                    },
                  ]}
                />
              )}
            </>
          ),
        },
        {
          key: 'sessions',
          label: '登录会话',
          children: (
            <>
              <ActiveSessions userId={userId} />
              <section className="profile-session-section">
                <h3 className="profile-panel-heading">最近登录</h3>
                {feedback}
                {data && <LoginHistory logins={data.recentLogins} />}
              </section>
            </>
          ),
        },
        {
          key: 'password',
          label: '密码管理',
          destroyOnHidden: true,
          children: open && (
            <>
              <PasswordSettings
                onCompleted={() =>
                  void client.invalidateQueries({ queryKey: activeSessionsKey(userId) })
                }
              />
              <LoginTotpSettings userId={userId} />
              <PasskeySettings />
            </>
          ),
        },
      ]}
    />
  )
}

export function ProfileDialog({
  open,
  userId,
  close,
}: {
  open: boolean
  userId: string
  close: () => void
}) {
  return (
    <Modal
      open={open}
      title="个人主页"
      width={760}
      footer={null}
      onCancel={close}
      centered
      destroyOnHidden
      classNames={{ container: 'profile-dialog-container', body: 'profile-dialog-body' }}
    >
      <ProfileTabs userId={userId} open={open} />
    </Modal>
  )
}
