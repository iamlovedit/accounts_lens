import { useId, useRef, useState, type ReactNode } from 'react'
import {
  type FormInstance,
  Alert,
  Radio,
  AutoComplete,
  Button,
  Drawer,
  Form,
  Input,
  Modal,
  Space,
  Switch,
} from 'antd'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { TotpField } from '@/features/accounts/TotpField'
import { Logo } from '@/features/accounts/AccountControls'
import { VaultAccountKind } from '@/generated/enums.generated'
import { Icon, SectionLabel } from '@/components/Brand'
import { QueryError } from '@/components/QueryError'
import { AppError } from '@/lib/api/app-error'
import { ErrorCode } from '@/generated/error-codes.generated'
import { generateStrongPassword } from '@/lib/security/password'
import {
  updateAccount,
  type Account,
  type AccountChanges,
  createAccount,
  type SshKeyPair,
  type WebsiteFields,
} from '@/lib/api/accounts'
import { platformName } from '@/features/accounts/platforms'

type Mode = 'keep' | 'replace' | 'remove'
type FormValues = Partial<WebsiteFields> & {
  displayName: string
  note?: string
  sshKey?: SshKeyPair
}

function metadata(account: Account, values: FormValues) {
  const patch: Pick<AccountChanges, 'displayName' | 'provider' | 'note'> = {}
  if (values.displayName.trim() !== account.displayName)
    patch.displayName = values.displayName.trim()
  if (values.provider !== account.provider) patch.provider = values.provider
  const note = values.note?.trim() ?? ''
  if (note !== (account.note ?? '')) patch.note = note
  return patch
}

function CredentialRow({
  label,
  status,
  replaceStatus,
  replacePending = true,
  action,
  mode,
  removable,
  onChange,
  children,
}: {
  label: string
  status: string
  replaceStatus?: string
  replacePending?: boolean
  action: string
  mode: Mode
  removable?: boolean
  onChange: (mode: Mode) => void
  children: ReactNode
}) {
  const statusTone = mode === 'replace' && !replacePending ? 'keep' : mode
  const statusText =
    mode === 'keep' ? status : mode === 'remove' ? '待移除' : (replaceStatus ?? '待' + action)
  return (
    <section className="credential-row" aria-label={label}>
      <div className="credential-summary">
        <div className="credential-info">
          <span className="credential-label">{label}</span>
          <div className={'credential-status ' + statusTone}>{statusText}</div>
        </div>
        {mode === 'keep' ? (
          <>
            <Button
              aria-label={action + (label.startsWith('SSH') ? ' ' : '') + label}
              onClick={() => onChange('replace')}
            >
              {action}
            </Button>
            {removable && (
              <Button
                danger
                type="text"
                aria-label={'移除' + label}
                onClick={() => onChange('remove')}
              >
                移除
              </Button>
            )}
          </>
        ) : (
          <Button aria-label={'撤销' + label + '修改'} onClick={() => onChange('keep')}>
            撤销
          </Button>
        )}
      </div>
      {mode === 'replace' && children}
    </section>
  )
}

type BrowseView = {
  title: ReactNode
  footer: ReactNode
  content: ReactNode
  close: () => void
  modalOpen: boolean
}

export function AccountDrawer({
  browse,
  account,
  providers,
  initial,
  initialKind = VaultAccountKind.Website,
  open = true,
  close,
  afterClose,
  saved,
}: {
  browse?: BrowseView
  account?: Account
  providers: string[]
  initial?: string
  initialKind?: VaultAccountKind
  open?: boolean
  close: () => void
  afterClose?: () => void
  saved: (kind: VaultAccountKind) => void
}) {
  const form = useRef<FormInstance<FormValues>>(null)
  const formId = useId()
  const client = useQueryClient()
  const [newKind, setKind] = useState(initialKind)
  const kind = account?.kind ?? newKind
  const [replaceSsh, setReplaceSsh] = useState(false)
  const [passwordMode, setPasswordMode] = useState<Mode>('keep')
  const [otpMode, setOtpMode] = useState<Mode>('keep')
  const [loginMode, setLoginMode] = useState<Mode>('keep')
  const [dialog, setDialog] = useState<'save' | 'discard' | null>(null)
  const [basic, setBasic] = useState<ReturnType<typeof metadata>>({})
  const [hasLogin, setHasLogin] = useState(false)
  const passwordAction = account?.hasPassword ? '替换' : '设置'
  const otpAction = account?.hasTotp ? '替换' : '配置'
  const credentials = [
    loginMode === 'replace' && hasLogin && '修改登录名',
    passwordMode !== 'keep' && (passwordMode === 'remove' ? '移除' : passwordAction) + '密码',
    otpMode !== 'keep' && (otpMode === 'remove' ? '移除' : otpAction) + '双重验证',
    replaceSsh && '替换 SSH 公私钥',
  ].filter((item): item is string => typeof item === 'string')
  const summary = [
    basic.displayName !== undefined && '修改显示名称',
    basic.provider !== undefined && '修改所属平台',
    basic.note !== undefined && (basic.note ? '修改备注' : '清空备注'),
    ...credentials,
  ].filter((item): item is string => typeof item === 'string')
  const otp = otpMode === 'replace'
  const isSsh = kind === VaultAccountKind.SshKey
  function changes(account: Account, values: FormValues): AccountChanges {
    const patch: AccountChanges = {
      expectedRevision: account.revision,
      ...metadata(account, values),
    }
    if (isSsh) {
      if (replaceSsh) patch.sshKey = values.sshKey
      return patch
    }
    if (loginMode === 'replace' && values.loginName) patch.loginName = values.loginName
    if (passwordMode !== 'keep')
      patch.password = { value: passwordMode === 'remove' ? null : values.password! }
    if (otpMode !== 'keep') patch.totp = { value: otpMode === 'remove' ? null : values.totp! }
    return patch
  }
  const key = useRef<string | null>(null)
  const submit = useMutation({
    mutationFn: () => {
      if (!form.current) throw new Error('表单已关闭')
      const values = form.current.getFieldsValue()
      if (account)
        return updateAccount(
          account.id,
          changes(account, values),
          (key.current ??= crypto.randomUUID()),
        )
      const requestKey = (key.current ??= crypto.randomUUID())
      const note = values.note || undefined
      if (isSsh)
        return createAccount(
          { kind, displayName: values.displayName, note, sshKey: values.sshKey! },
          requestKey,
        )
      return createAccount(
        {
          displayName: values.displayName,
          note,
          provider: values.provider!,
          loginName: values.loginName!,
          password: values.password || undefined,
          totp: otp ? values.totp : undefined,
        },
        requestKey,
      )
    },
    gcTime: 0,
    meta: { errorPresentation: 'local' },
    onSuccess: () => saved(kind),
  })
  const changed = () => {
    key.current = null
    submit.reset()
  }
  const conflict =
    submit.error instanceof AppError && submit.error.code === ErrorCode.ConcurrencyConflict
  function leaveEditor() {
    // The drawer stays mounted when returning to a detail or history tab.
    setDialog(null)
    setBasic({})
    setHasLogin(false)
    setLoginMode('keep')
    setPasswordMode('keep')
    setOtpMode('keep')
    setReplaceSsh(false)
    changed()
    close()
  }
  function requestClose() {
    if (submit.isPending || dialog) return
    if (account && summary.length) setDialog('discard')
    else leaveEditor()
  }
  function finish() {
    if (submit.isPending || !open || dialog || (account && !summary.length)) return
    if (account && credentials.length) setDialog('save')
    else submit.mutate()
  }
  const saveButton = (
    <Button
      type="primary"
      htmlType="submit"
      form={formId}
      loading={submit.isPending}
      disabled={!open || (!!account && !summary.length)}
    >
      {account ? '保存修改' : isSsh ? '保存 SSH 密钥' : '保存账号'}
    </Button>
  )
  const nameField = (
    <Form.Item
      label="显示名称"
      name="displayName"
      rules={[{ required: true, whitespace: true, message: '请输入显示名称' }]}
    >
      <Input maxLength={120} placeholder={isSsh ? '例如工作笔记本' : '例如个人邮箱'} />
    </Form.Item>
  )
  const noteField = (
    <Form.Item label="备注（选填）" name="note">
      <Input.TextArea rows={3} maxLength={1000} showCount />
    </Form.Item>
  )
  const sshFields = (
    <>
      <Form.Item
        label="SSH 公钥"
        name={['sshKey', 'publicKey']}
        preserve={false}
        rules={[{ required: true, whitespace: true, message: '请粘贴 SSH 公钥' }]}
      >
        <Input.TextArea rows={2} maxLength={8192} spellCheck={false} autoComplete="off" />
      </Form.Item>
      <Form.Item
        label="SSH 私钥"
        name={['sshKey', 'privateKey']}
        preserve={false}
        rules={[{ required: true, whitespace: true, message: '请粘贴完整的 SSH 私钥' }]}
      >
        <Input.TextArea rows={5} maxLength={32768} spellCheck={false} autoComplete="off" />
      </Form.Item>
    </>
  )
  const loginField = (
    <Form.Item
      label={account ? '新登录名' : '登录名'}
      name="loginName"
      preserve={false}
      rules={[{ required: !account, whitespace: true, message: '请输入有效的登录名' }]}
    >
      <Input
        maxLength={320}
        autoComplete="off"
        placeholder={account ? '留空沿用当前登录名' : undefined}
      />
    </Form.Item>
  )
  const passwordField = (
    <Form.Item
      label={account ? '新密码' : '账号密码（选填）'}
      name="password"
      preserve={false}
      rules={[{ required: !!account, message: '请输入新密码' }]}
      extra={
        <Button
          type="link"
          size="small"
          style={{ paddingInline: 0 }}
          icon={<Icon name="sparkles" />}
          onClick={() => {
            changed()
            form.current?.setFieldValue('password', generateStrongPassword(20))
            void form.current?.validateFields(['password']).catch(() => undefined)
          }}
        >
          生成随机强密码
        </Button>
      }
    >
      <Input.Password maxLength={4096} autoComplete="new-password" />
    </Form.Item>
  )
  const platformOptions = providers.map((value) => {
    const name = platformName(value)
    return {
      value,
      searchText: `${value} ${name}`.toLowerCase(),
      label: (
        <span className="platform-option">
          <Logo platform={value} />
          <span>{name}</span>
        </span>
      ),
    }
  })
  return (
    <>
      <Drawer
        open={open}
        onClose={browse?.close ?? requestClose}
        afterOpenChange={(visible) => {
          if (!visible && !open) afterClose?.()
        }}
        mask={{ closable: !!browse && !browse.modalOpen }}
        placement="right"
        styles={browse ? { body: { padding: 0, overflow: 'hidden' } } : undefined}
        rootClassName="account-drawer"
        size="var(--account-drawer-width)"
        title={
          browse ? (
            browse.title
          ) : account ? (
            <>
              {isSsh ? '编辑 SSH 密钥' : '编辑账号'}
              <div className="account-identity">
                {isSsh ? 'SSH' : platformName(account.provider ?? '')} / {account.displayName}
                {!isSsh && account.maskedLoginName && ' · ' + account.maskedLoginName}
              </div>
            </>
          ) : isSsh ? (
            '添加 SSH 密钥'
          ) : (
            '添加账号'
          )
        }
        footer={
          browse?.footer ?? (
            <div className="account-form-footer">
              {account && (
                <span role="status">
                  {summary.length ? '待保存 ' + summary.length + ' 项' : '暂无修改'}
                </span>
              )}
              <Space>
                <Button onClick={requestClose} disabled={submit.isPending || !open}>
                  取消
                </Button>
                {saveButton}
              </Space>
            </div>
          )
        }
        closable={!submit.isPending && !browse?.modalOpen}
        keyboard={!submit.isPending && open && !dialog && !browse?.modalOpen}
      >
        {browse ? (
          browse.content
        ) : (
          <>
            <Modal
              open={dialog !== null}
              title={dialog === 'discard' ? '放弃未保存的修改？' : '确认修改凭据？'}
              okText={dialog === 'discard' ? '放弃修改' : '确认修改'}
              cancelText="继续编辑"
              okButtonProps={{ danger: dialog === 'discard' }}
              onCancel={() => setDialog(null)}
              onOk={() => {
                setDialog(null)
                if (dialog === 'discard') leaveEditor()
                else if (dialog === 'save') submit.mutate()
              }}
            >
              <ul aria-label="本次修改">
                {summary.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <p>
                {dialog === 'discard'
                  ? '放弃后将清空本次输入。'
                  : '仅更新本凭据库，旧凭据保留在历史版本中。'}
              </p>
            </Modal>
            <Form<FormValues>
              id={formId}
              ref={form}
              layout="vertical"
              disabled={submit.isPending || !open}
              scrollToFirstError={{ focus: true }}
              initialValues={{
                provider: account?.provider ?? initial,
                displayName: account?.displayName,
                note: account?.note,
              }}
              onValuesChange={(_, values: FormValues) => {
                changed()
                if (account) {
                  setBasic(metadata(account, values))
                  setHasLogin(Boolean(values.loginName?.trim()))
                }
              }}
              onFinish={finish}
            >
              {conflict ? (
                <Alert
                  type="warning"
                  title="账号已在其他位置更新，请重新打开编辑。"
                  action={
                    <Button
                      onClick={() => {
                        void client.invalidateQueries({ queryKey: ['accounts'] })
                        void client.invalidateQueries({ queryKey: ['account', account?.id] })
                        leaveEditor()
                      }}
                    >
                      放弃草稿并刷新
                    </Button>
                  }
                />
              ) : (
                submit.error && <QueryError error={submit.error} />
              )}
              {account && (
                <>
                  <SectionLabel>基本信息</SectionLabel>
                  {nameField}
                </>
              )}
              {!account && (
                <Form.Item label="条目类型">
                  <Radio.Group
                    aria-label="条目类型"
                    value={kind}
                    options={[
                      { value: VaultAccountKind.Website, label: '网站账号' },
                      { value: VaultAccountKind.SshKey, label: 'SSH 密钥' },
                    ]}
                    onChange={(event) => {
                      changed()
                      setOtpMode('keep')
                      setKind(event.target.value)
                    }}
                  />
                </Form.Item>
              )}
              {!isSsh && (
                <Form.Item
                  label="所属平台"
                  name="provider"
                  preserve={false}
                  normalize={(value: string) => value.toLowerCase()}
                  rules={[
                    {
                      required: true,
                      pattern: /^[a-z0-9]+(-[a-z0-9]+)*$/,
                      max: 48,
                      message: '请输入 1 至 48 位小写字母或数字，可用连字符分隔',
                    },
                  ]}
                >
                  <AutoComplete
                    placeholder="选择平台或输入自定义代码"
                    options={platformOptions}
                    filterOption={(input, option) =>
                      !input || Boolean(option?.searchText.includes(input.trim().toLowerCase()))
                    }
                  />
                </Form.Item>
              )}

              {!account && nameField}
              {account && (
                <>
                  {noteField}
                  <SectionLabel>登录凭据</SectionLabel>
                </>
              )}
              {account ? (
                isSsh ? (
                  <CredentialRow
                    label="SSH 公私钥"
                    status={account.sshFingerprint ?? '已设置'}
                    action="替换"
                    mode={replaceSsh ? 'replace' : 'keep'}
                    onChange={(m) => {
                      changed()
                      setReplaceSsh(m === 'replace')
                    }}
                  >
                    {sshFields}
                  </CredentialRow>
                ) : (
                  <>
                    <CredentialRow
                      label="登录名"
                      status={account.maskedLoginName ?? '已设置'}
                      replaceStatus={hasLogin ? '待修改' : '待输入（留空沿用）'}
                      replacePending={hasLogin}
                      action="修改"
                      mode={loginMode}
                      onChange={(m) => {
                        changed()
                        setHasLogin(false)
                        setLoginMode(m)
                      }}
                    >
                      {loginField}
                    </CredentialRow>
                    <CredentialRow
                      label="密码"
                      status={account.hasPassword ? '已设置' : '未设置'}
                      action={passwordAction}
                      mode={passwordMode}
                      removable={account.hasPassword}
                      onChange={(m) => {
                        changed()
                        setPasswordMode(m)
                      }}
                    >
                      {passwordField}
                    </CredentialRow>
                    <CredentialRow
                      label="双重验证"
                      status={account.hasTotp ? '已配置 · TOTP' : '未配置'}
                      action={otpAction}
                      mode={otpMode}
                      removable={account.hasTotp}
                      onChange={(m) => {
                        changed()
                        setOtpMode(m)
                      }}
                    >
                      <TotpField />
                    </CredentialRow>
                  </>
                )
              ) : isSsh ? (
                sshFields
              ) : (
                <>
                  {loginField}
                  {passwordField}
                  <Form.Item label="配置双重验证">
                    <Switch
                      aria-label="配置双重验证"
                      checked={otp}
                      onChange={(v) => {
                        changed()
                        setOtpMode(v ? 'replace' : 'keep')
                      }}
                    />
                  </Form.Item>
                  {otp && <TotpField />}
                </>
              )}
              {!account && noteField}
            </Form>
          </>
        )}
      </Drawer>
    </>
  )
}
