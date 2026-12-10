// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ConfigProvider } from 'antd'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { mockLayout } from '@/features/browser-test'
import { routes } from '@/router'
import { usePreferencesStore } from '@/stores/preferences'
import { useThemeStore } from '@/stores/theme'
import { useVaultUnlockStore } from '@/stores/vaultUnlock'

// Exercise the business contract above the separately tested encrypted wire format.
vi.mock('@/lib/api/transport', () => ({
  encryptedFetch: (path: string, init: RequestInit) => fetch(path, init),
  clearTransport: vi.fn(),
}))

const user = {
  id: 'owner',
  displayName: '测试用户',
  email: 'user@example.test',
  role: 'platformAdmin',
}
const profile = { ...user, createdAt: '2026-11-02T10:00:00Z' }
const ok = (data: unknown) => Response.json({ succeed: true, data })

afterEach(() => {
  cleanup()
  localStorage.clear()
  delete document.documentElement.dataset.theme
  usePreferencesStore.getState().syncFromStorage()
  useThemeStore.getState().syncFromStorage()
  useVaultUnlockStore.getState().clearUnlock()
  vi.unstubAllGlobals()
})

it('offers a way home from an unknown address', async () => {
  mockLayout()
  vi.stubGlobal('fetch', async () =>
    Response.json(
      { succeed: false, code: 'AUTHENTICATION_REQUIRED', message: '未登录' },
      { status: 401 },
    ),
  )
  const router = createMemoryRouter(routes, { initialEntries: ['/missing'] })
  render(<RouterProvider router={router} />)
  expect(screen.getByRole('alert').textContent).toContain('找不到该页面')
  fireEvent.click(screen.getByRole('link', { name: '返回首页' }))
  await screen.findByRole('heading', { name: '欢迎回来' })
  expect(router.state.location.pathname).toBe('/')
})

it('offers recovery without displaying the render exception', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const router = createMemoryRouter([
    {
      ...routes[0],
      Component: () => {
        throw new Error('internal detail')
      },
    },
  ])
  render(<RouterProvider router={router} />)
  expect(screen.getByRole('alert').textContent).toContain('页面加载失败')
  expect(document.body.textContent).not.toContain('internal detail')
  screen.getByRole('button', { name: '重新加载' })
})

it('switches the profile dialog tabs while preserving the account route and search', async () => {
  mockLayout()
  vi.stubGlobal('PublicKeyCredential', undefined)
  const fetch = vi.fn(async (path: string) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path === '/api/v1/auth/passkeys/status') return ok({ enabled: false })
    if (path === '/api/v1/auth/sessions') return ok([])
    if (path.startsWith('/api/v1/accounts?')) return ok({ items: [], hasNextPage: false })
    if (path === '/api/v1/auth/profile')
      return ok({
        ...profile,
        recentLogins: [
          {
            occurredAt: '2026-12-04T10:00:00Z',
            method: 'passkey',
            sourceNetwork: '198.51.100.0/24',
          },
          { occurredAt: '2026-12-03T10:00:00Z' },
        ],
      })
    throw Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  const router = createMemoryRouter(routes, { initialEntries: ['/accounts/starred'] })
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <RouterProvider router={router} />
    </ConfigProvider>,
  )

  const trigger = await screen.findByRole('button', { name: /个人主页/ })
  const location = router.state.location
  fireEvent.change(screen.getByRole('textbox', { name: '搜索账号' }), {
    target: { value: '原来的搜索词' },
  })
  expect(fetch).not.toHaveBeenCalledWith('/api/v1/auth/profile', expect.anything())
  fireEvent.click(trigger)
  const tabs = await screen.findByRole('tablist')
  const dialog = within(tabs.closest('[role="dialog"]')!)
  expect(tabs.getAttribute('aria-orientation')).toBe('vertical')
  expect(
    within(tabs)
      .getAllByRole('tab')
      .map((tab) => tab.textContent),
  ).toEqual(['个人资料', '登录会话', '密码管理'])
  dialog.getByText('个人主页')
  expect(dialog.getByRole('tab', { name: '个人资料' }).getAttribute('aria-selected')).toBe('true')
  await dialog.findByText(user.email)
  dialog.getByText('平台管理员')
  expect(dialog.queryByRole('list', { name: '最近登录记录' })).toBeNull()

  fireEvent.click(dialog.getByRole('tab', { name: '登录会话' }))
  const [current, old] = within(dialog.getByRole('list', { name: '最近登录记录' })).getAllByRole(
    'listitem',
  )
  within(current).getByText('通行密钥')
  expect(current.textContent).toContain('198.51.100.0/24')
  within(old).getByText('方式未知')
  expect(fetch).toHaveBeenCalledWith(
    '/api/v1/auth/profile',
    expect.objectContaining({
      cache: 'no-store',
    }),
  )

  fireEvent.click(dialog.getByRole('tab', { name: '密码管理' }))
  dialog.getByText('当前浏览器不支持通行密钥')
  expect(dialog.queryByRole('button', { name: '添加通行密钥' })).toBeNull()
  expect(router.state.location).toBe(location)
  fireEvent.click(dialog.getByRole('button', { name: /关闭|close/i }))
  await waitFor(() => expect(screen.queryByRole('tablist')).toBeNull())
  await screen.findByRole('heading', { name: '星标账号' })
  expect((screen.getByRole('textbox', { name: '搜索账号' }) as HTMLInputElement).value).toBe(
    '原来的搜索词',
  )
  expect(router.state.location).toBe(location)
})

it('changes the login password after validating the confirmation and clears the form on exit', async () => {
  mockLayout()
  vi.stubGlobal('PublicKeyCredential', undefined)
  const currentSession = {
    id: 'current',
    isCurrent: true,
    device: '本机',
    createdAt: profile.createdAt,
    expiresAt: profile.createdAt,
  }
  let sessions = [
    currentSession,
    { ...currentSession, id: 'other', isCurrent: false, device: '其他设备' },
    { ...currentSession, id: 'third', isCurrent: false, device: '另一台设备' },
  ]
  const changePassword = vi
    .fn()
    .mockImplementationOnce(() =>
      Response.json(
        { succeed: false, code: 'INVALID_CREDENTIALS', message: '当前密码错误' },
        { status: 403 },
      ),
    )
    .mockImplementationOnce(() => {
      sessions = [currentSession]
      return ok({ revokedCount: 2 })
    })
    .mockImplementationOnce(() =>
      Response.json(
        { succeed: false, code: 'SESSION_REVOCATION_INCOMPLETE', message: '登录密码已修改' },
        { status: 503 },
      ),
    )
    .mockImplementationOnce(() => ok({ revokedCount: 0 }))
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path === '/api/v1/auth/profile') return ok({ ...profile, recentLogins: [] })
    if (path === '/api/v1/auth/sessions') return ok(sessions)
    if (path === '/api/v1/auth/password') return changePassword(init)
    if (path.startsWith('/api/v1/accounts?')) return ok({ items: [], hasNextPage: false })
    throw Error('Unexpected request')
  })
  const router = createMemoryRouter(routes, { initialEntries: ['/accounts/starred'] })
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <RouterProvider router={router} />
    </ConfigProvider>,
  )
  fireEvent.click(await screen.findByRole('button', { name: /个人主页/ }))
  const tabs = await screen.findByRole('tablist')
  const dialog = within(tabs.closest('[role="dialog"]')!)
  const passwordTab = dialog.getByRole('tab', { name: '密码管理' })
  const sessionsTab = dialog.getByRole('tab', { name: '登录会话' })
  const openForm = () => fireEvent.click(dialog.getByRole('button', { name: '修改登录密码' }))
  const fill = (label: string, value: string) =>
    fireEvent.change(dialog.getByLabelText(label, { exact: true }), { target: { value } })
  const submit = () => fireEvent.click(dialog.getByRole('button', { name: '确认修改' }))

  fireEvent.click(sessionsTab)
  await dialog.findByText('其他设备', { exact: true })
  fireEvent.click(passwordTab)
  openForm()
  dialog.getByText('修改后只保留当前会话，其他设备需要重新登录。')
  fill('当前密码', 'incorrect-password')
  fill('新密码', 'new-test-passphrase')
  fill('确认新密码', 'mismatched-passphrase')
  submit()
  await dialog.findByText('两次输入的新密码不一致')
  expect(changePassword).not.toHaveBeenCalled()

  fill('确认新密码', 'new-test-passphrase')
  submit()
  await dialog.findByText('当前密码错误')
  expect(dialog.getByLabelText<HTMLInputElement>('当前密码', { exact: true }).value).toBe('')
  expect(dialog.getByLabelText<HTMLInputElement>('新密码', { exact: true }).value).toBe(
    'new-test-passphrase',
  )
  expect(document.activeElement).toBe(dialog.getByLabelText('当前密码', { exact: true }))
  fill('当前密码', 'current-test-password')
  submit()
  await dialog.findByText('本次自动退出 2 个其他会话。')
  expect(changePassword).toHaveBeenCalledTimes(2)
  expect(JSON.parse(String(changePassword.mock.calls[1][0].body))).toEqual({
    currentPassword: 'current-test-password',
    newPassword: 'new-test-passphrase',
    confirmNewPassword: 'new-test-passphrase',
  })

  fireEvent.click(sessionsTab)
  await dialog.findByText('本机')
  await waitFor(() => expect(dialog.queryByText('其他设备', { exact: true })).toBeNull())
  fireEvent.click(passwordTab)
  openForm()
  const current = () => dialog.getByLabelText<HTMLInputElement>('当前密码', { exact: true })
  expect(current().value).toBe('')
  fill('当前密码', 'unfinished-password')
  fireEvent.click(dialog.getByRole('tab', { name: '个人资料' }))
  fireEvent.click(passwordTab)
  openForm()
  expect(current().value).toBe('')
  fill('当前密码', 'new-test-passphrase')
  fill('新密码', 'another-test-passphrase')
  fill('确认新密码', 'another-test-passphrase')
  submit()
  await dialog.findByText('请到「登录会话」重试「退出所有其他会话」。')
  expect(dialog.queryByText(/本次自动退出/)).toBeNull()
  expect(dialog.queryByLabelText('当前密码', { exact: true })).toBeNull()

  openForm()
  fill('当前密码', 'another-test-passphrase')
  fill('新密码', 'final-test-passphrase')
  fill('确认新密码', 'final-test-passphrase')
  submit()
  await dialog.findByText('本次自动退出 0 个其他会话。')
  expect(router.state.location.pathname).toBe('/accounts/starred')
})

it('retries a failed profile load from the drawer and shows the empty history state', async () => {
  mockLayout()
  let attempts = 0
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path === '/api/v1/auth/passkeys/status') return ok({ enabled: false })
    if (path === '/api/v1/auth/sessions') return ok([])
    if (path.startsWith('/api/v1/accounts?')) return ok({ items: [], hasNextPage: false })
    if (++attempts === 1) return new Response(null, { status: 500 })
    return ok({ ...profile, recentLogins: [] })
  })
  const router = createMemoryRouter(routes)
  render(<RouterProvider router={router} />)

  fireEvent.click(await screen.findByRole('button', { name: '打开导航菜单' }))
  const drawer = within(await screen.findByRole('dialog'))
  fireEvent.click(drawer.getByRole('button', { name: /个人主页/ }))
  const tabs = await screen.findByRole('tablist')
  const dialog = within(tabs.closest('[role="dialog"]')!)
  fireEvent.click(await dialog.findByRole('button', { name: '重试' }))
  fireEvent.click(dialog.getByRole('tab', { name: '登录会话' }))
  await dialog.findByText('暂无登录记录')
  expect(attempts).toBe(2)
  expect(router.state.location.pathname).toBe('/')
})

it('marks the current session and revokes another session only after confirmation', async () => {
  mockLayout()
  const current = {
    id: '00000000-0000-4000-8000-000000000001',
    createdAt: '2026-12-04T10:00:00Z',
    expiresAt: '2026-12-04T22:00:00Z',
    isCurrent: true,
    method: 'password',
    device: 'Windows 电脑',
    browser: 'Microsoft Edge',
    lastActiveAt: '2026-12-04T10:09:00Z',
  }
  const other = {
    ...current,
    id: '00000000-0000-4000-8000-000000000002',
    isCurrent: false,
    method: 'passkey',
    device: 'iPhone',
    browser: 'Safari',
    lastActiveAt: undefined,
  }
  const revoke = vi.fn()
  const historical = { occurredAt: other.createdAt, method: other.method }
  let active = [current, other]
  vi.stubGlobal('fetch', async (path: string, request: RequestInit) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path === '/api/v1/auth/passkeys/status') return ok({ enabled: false })
    if (path.startsWith('/api/v1/accounts?')) return ok({ items: [], hasNextPage: false })
    if (path === '/api/v1/auth/profile') return ok({ ...profile, recentLogins: [historical] })
    if (path === '/api/v1/auth/sessions') return ok(active)
    if (path === '/api/v1/auth/sessions/revoke') {
      revoke(request.method, JSON.parse(String(request.body)))
      active = [current]
      return ok(null)
    }
    throw Error('Unexpected request')
  })
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <RouterProvider router={createMemoryRouter(routes)} />
    </ConfigProvider>,
  )

  fireEvent.click(await screen.findByRole('button', { name: /个人主页/ }))
  fireEvent.click(await screen.findByRole('tab', { name: '登录会话' }))
  const sessions = within(await screen.findByRole('list', { name: '有效会话列表' }))
  const [currentRow, otherRow] = sessions.getAllByRole('listitem')
  within(currentRow).getByText('当前会话')
  within(currentRow).getByText('Windows 电脑')
  within(currentRow).getByText('Microsoft Edge · 密码登录')
  expect(currentRow.querySelector('time[datetime="2026-12-04T10:09:00Z"]')).not.toBeNull()
  within(otherRow).getByText('iPhone')
  within(otherRow).getByText('Safari · 通行密钥登录')
  within(otherRow).getByText('最近活跃 未知')
  expect(within(currentRow).queryByRole('button', { name: '退出会话' })).toBeNull()
  const exitButton = within(otherRow).getByRole('button', { name: '退出会话' })
  fireEvent.click(exitButton)
  await screen.findByText('iPhone上的 Safari 将需要重新登录。')
  fireEvent.click(await screen.findByRole('button', { name: '取消' }))
  expect(revoke).not.toHaveBeenCalled()
  fireEvent.click(exitButton)
  fireEvent.click(await screen.findByRole('button', { name: '确认退出' }))
  await waitFor(() => expect(sessions.getAllByRole('listitem')).toHaveLength(1))
  await screen.findByText('已退出该会话。')
  expect(revoke).toHaveBeenCalledExactlyOnceWith('POST', { id: other.id })
  sessions.getByText('当前会话')
  const history = within(screen.getByRole('list', { name: '最近登录记录' }))
  history.getByText('通行密钥')
})

it.each([2, 0])(
  'confirms one bulk request and displays the reported count of %i',
  async (count) => {
    mockLayout()
    const current = {
      id: '00000000-0000-4000-8000-000000000001',
      createdAt: '2026-12-04T10:00:00Z',
      expiresAt: '2026-12-04T22:00:00Z',
      isCurrent: true,
      device: 'Windows 电脑',
    }
    let active = [
      current,
      {
        ...current,
        id: '00000000-0000-4000-8000-000000000002',
        isCurrent: false,
        device: 'iPhone',
      },
      { ...current, id: '00000000-0000-4000-8000-000000000003', isCurrent: false, device: 'Mac' },
    ]
    const revoke = vi.fn()
    vi.stubGlobal('fetch', async (path: string, request: RequestInit) => {
      if (path === '/api/v1/auth/me') return ok(user)
      if (path === '/api/v1/auth/passkeys/status') return ok({ enabled: false })
      if (path.startsWith('/api/v1/accounts?')) return ok({ items: [], hasNextPage: false })
      if (path === '/api/v1/auth/profile') return ok({ ...profile, recentLogins: [] })
      if (path === '/api/v1/auth/sessions') return ok(active)
      if (path === '/api/v1/auth/sessions/revoke-others') {
        revoke(path, request.method, request.body)
        active = [current]
        return ok({ revokedCount: count })
      }
      throw Error('Unexpected request: ' + path)
    })
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <RouterProvider router={createMemoryRouter(routes)} />
      </ConfigProvider>,
    )

    fireEvent.click(await screen.findByRole('button', { name: /个人主页/ }))
    fireEvent.click(await screen.findByRole('tab', { name: '登录会话' }))
    const sessions = within(await screen.findByRole('list', { name: '有效会话列表' }))
    const bulkButton = screen.getByRole('button', { name: '退出所有其他会话' }) as HTMLButtonElement
    expect(sessions.getAllByRole('listitem')).toHaveLength(3)
    expect(bulkButton.disabled).toBe(false)

    fireEvent.click(bulkButton)
    await screen.findByText('退出所有其他会话？')
    fireEvent.click(await screen.findByRole('button', { name: '取消' }))
    expect(revoke).not.toHaveBeenCalled()
    fireEvent.click(bulkButton)
    fireEvent.click(await screen.findByRole('button', { name: '确认退出' }))

    await screen.findByText(`本次退出 ${count} 个其他会话。`)
    await waitFor(() => expect(sessions.getAllByRole('listitem')).toHaveLength(1))
    expect(revoke).toHaveBeenCalledExactlyOnceWith(
      '/api/v1/auth/sessions/revoke-others',
      'POST',
      undefined,
    )
    sessions.getByText('Windows 电脑')
    sessions.getByText('当前会话')
    expect(bulkButton.disabled).toBe(true)
  },
)

it('returns to login if the session expires while loading the profile', async () => {
  mockLayout()
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path === '/api/v1/auth/passkeys/status') return ok({ enabled: false })
    if (path.startsWith('/api/v1/accounts?')) return ok({ items: [], hasNextPage: false })
    return Response.json(
      { succeed: false, code: 'AUTHENTICATION_REQUIRED', message: '登录已过期' },
      { status: 401 },
    )
  })
  render(<RouterProvider router={createMemoryRouter(routes)} />)

  fireEvent.click(await screen.findByRole('button', { name: /个人主页/ }))
  await screen.findByRole('heading', { name: '欢迎回来' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

it('enables and disables login TOTP inside password management', async () => {
  mockLayout()
  vi.stubGlobal('PublicKeyCredential', undefined)
  let enabled = false
  const calls: Array<{ path: string; body: unknown }> = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path === '/api/v1/auth/profile') return ok({ ...profile, recentLogins: [] })
    if (path.startsWith('/api/v1/accounts?')) return ok({ items: [], hasNextPage: false })
    if (path === '/api/v1/auth/totp') return ok({ enabled })
    if (path === '/api/v1/auth/totp/setup') {
      calls.push({ path, body: JSON.parse(String(init?.body)) })
      return ok({
        setupId: 'setup-1',
        secret: 'JBSWY3DPEHPK3PXP',
        otpauthUri: 'otpauth://totp/AccountsLens:user@example.test?secret=JBSWY3DPEHPK3PXP',
      })
    }
    if (path === '/api/v1/auth/totp/enable') {
      const body = JSON.parse(String(init?.body)) as { setupId: string; code: string }
      calls.push({ path, body })
      if (body.code === '000000') {
        return Response.json(
          { succeed: false, code: 'INVALID_TOTP_CODE', message: '验证码错误或已使用' },
          { status: 403 },
        )
      }
      enabled = true
      return ok({ enabled: true })
    }
    if (path === '/api/v1/auth/totp/disable') {
      calls.push({ path, body: JSON.parse(String(init?.body)) })
      enabled = false
      return ok({ enabled: false })
    }
    throw Error('Unexpected request: ' + path)
  })

  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <RouterProvider router={createMemoryRouter(routes)} />
    </ConfigProvider>,
  )

  fireEvent.click(await screen.findByRole('button', { name: /个人主页/ }))
  const tabs = await screen.findByRole('tablist')
  const dialog = within(tabs.closest('[role="dialog"]')!)
  fireEvent.click(dialog.getByRole('tab', { name: '密码管理' }))

  fireEvent.click(await dialog.findByRole('button', { name: '启用两步验证' }))
  fireEvent.change(dialog.getByLabelText('当前密码'), { target: { value: 'site-pass' } })
  fireEvent.click(dialog.getByRole('button', { name: '继续绑定' }))

  await dialog.findByLabelText('验证器绑定二维码')
  expect(dialog.getByText('JBSW')).toBeTruthy()
  fireEvent.change(dialog.getByLabelText('动态验证码'), { target: { value: '000000' } })
  fireEvent.click(dialog.getByRole('button', { name: '确认启用' }))
  await dialog.findByText('验证码错误或已使用')
  expect(document.activeElement).toBe(dialog.getByLabelText('动态验证码'))
  fireEvent.change(dialog.getByLabelText('动态验证码'), { target: { value: '123 456' } })
  fireEvent.click(dialog.getByRole('button', { name: '确认启用' }))

  await dialog.findByText('已启用两步验证')
  fireEvent.click(dialog.getByRole('button', { name: '停用两步验证' }))
  fireEvent.change(dialog.getByLabelText('当前密码'), { target: { value: 'site-pass' } })
  fireEvent.change(dialog.getByLabelText('动态验证码'), { target: { value: '654321' } })
  fireEvent.click(dialog.getByRole('button', { name: '确认停用' }))

  await dialog.findByText('已停用两步验证')
  expect(calls).toEqual([
    { path: '/api/v1/auth/totp/setup', body: { currentPassword: 'site-pass' } },
    { path: '/api/v1/auth/totp/enable', body: { setupId: 'setup-1', code: '000000' } },
    { path: '/api/v1/auth/totp/enable', body: { setupId: 'setup-1', code: '123456' } },
    {
      path: '/api/v1/auth/totp/disable',
      body: { currentPassword: 'site-pass', code: '654321' },
    },
  ])
})

it('renames and deletes a passkey with success alerts in password management', async () => {
  mockLayout()
  class MockCredential {
    static parseRequestOptionsFromJSON = (o: unknown) => o
    static parseCreationOptionsFromJSON = (o: unknown) => o
    toJSON() {
      return { type: 'public-key' }
    }
  }
  vi.stubGlobal('PublicKeyCredential', MockCredential)
  let keys = [
    {
      id: 'pk-1',
      name: '旧设备',
      createdAt: '2026-12-01T10:00:00Z',
      lastUsedAt: '2026-12-04T10:00:00Z',
    },
  ]
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path === '/api/v1/auth/profile') return ok({ ...profile, recentLogins: [] })
    if (path === '/api/v1/auth/totp') return ok({ enabled: false })
    if (path === '/api/v1/auth/passkeys/status') return ok({ enabled: true })
    if (path === '/api/v1/auth/passkeys') return ok(keys)
    if (path === '/api/v1/auth/passkeys/pk-1' && init?.method === 'PATCH') {
      const { name } = JSON.parse(String(init.body)) as { name: string }
      keys = keys.map((k) => (k.id === 'pk-1' ? { ...k, name } : k))
      return ok(undefined)
    }
    if (path === '/api/v1/auth/passkeys/pk-1/delete') {
      const { password } = JSON.parse(String(init?.body)) as { password: string }
      if (password !== 'site-pass') {
        return Response.json(
          { succeed: false, code: 'INVALID_CREDENTIALS', message: '本站登录密码错误' },
          { status: 403 },
        )
      }
      keys = []
      return ok(undefined)
    }
    if (path.startsWith('/api/v1/accounts?')) return ok({ items: [], hasNextPage: false })
    throw Error('Unexpected request: ' + path)
  })

  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <RouterProvider router={createMemoryRouter(routes)} />
    </ConfigProvider>,
  )

  fireEvent.click(await screen.findByRole('button', { name: /个人主页/ }))
  const tabs = await screen.findByRole('tablist')
  const dialog = within(tabs.closest('[role="dialog"]')!)
  fireEvent.click(dialog.getByRole('tab', { name: '密码管理' }))

  const list = within(await dialog.findByRole('list', { name: '通行密钥列表' }))
  list.getByText('旧设备')
  fireEvent.click(list.getByRole('button', { name: '重命名' }))
  fireEvent.change(dialog.getByLabelText('名称'), { target: { value: 'MacBook Pro' } })
  fireEvent.click(dialog.getByRole('button', { name: '确认重命名' }))

  await dialog.findByText('通行密钥名称已更新')
  await dialog.findByText('MacBook Pro')

  fireEvent.click(dialog.getByRole('button', { name: '删除' }))
  fireEvent.change(dialog.getByLabelText('本站登录密码'), { target: { value: 'wrong-pass' } })
  fireEvent.click(dialog.getByRole('button', { name: '确认删除' }))
  await dialog.findByText('本站登录密码错误')
  expect(dialog.getByLabelText<HTMLInputElement>('本站登录密码').value).toBe('')
  expect(document.activeElement).toBe(dialog.getByLabelText('本站登录密码'))

  fireEvent.change(dialog.getByLabelText('本站登录密码'), { target: { value: 'site-pass' } })
  fireEvent.click(dialog.getByRole('button', { name: '确认删除' }))

  await dialog.findByText('已删除通行密钥')
  await dialog.findByText('尚未添加通行密钥')
})
