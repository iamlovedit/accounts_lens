// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within, waitFor } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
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

const user = { id: 'owner', displayName: '测试用户', email: 'user@example.test' }
const item = {
  id: 'one',
  isStarred: false,
  provider: 'google',
  displayName: '工作邮箱',
  maskedLoginName: 'a***',
  hasTotp: false,
  updatedAt: '2026-12-01',
}
const ok = (data: unknown) => Response.json({ succeed: true, data })
const denied = () =>
  Response.json(
    { succeed: false, code: 'AUTHENTICATION_REQUIRED', message: '未登录' },
    { status: 401 },
  )
const list = (items: unknown[], hasNextPage = false) => ok({ items, hasNextPage })
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
const category = (name: RegExp) =>
  within(screen.getByRole('navigation', { name: '账号分类' })).getByRole('link', { name })

function renderApp(path = '/') {
  const router = createMemoryRouter(routes, { initialEntries: [path] })
  render(<RouterProvider router={router} />)
  return router
}

beforeEach(mockLayout)
afterEach(() => {
  cleanup()
  localStorage.clear()
  delete document.documentElement.dataset.theme
  usePreferencesStore.getState().syncFromStorage()
  useThemeStore.getState().syncFromStorage()
  useVaultUnlockStore.getState().clearUnlock()
  vi.unstubAllGlobals()
})

it('restores identity and filters custom platforms across API pages in both views', async () => {
  vi.stubGlobal('fetch', async (path: string) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path === '/api/v1/accounts?page=1&pageSize=100') return list([item], true)
    if (path === '/api/v1/accounts?page=2&pageSize=100')
      return list([{ ...item, id: 'two', provider: 'my-cloud', displayName: '工作云' }])
    throw Error('Unexpected request')
  })
  const router = renderApp()
  await screen.findByText('工作云', {}, { timeout: 4000 })
  fireEvent.click(category(/my-cloud/))
  expect(router.state.location.pathname).toBe('/accounts/platform/my-cloud')
  expect(category(/my-cloud/).getAttribute('aria-current')).toBe('page')
  fill('搜索账号', '工作')
  fireEvent.click(screen.getByRole('radio', { name: '表格' }))
  expect(within(screen.getByRole('table')).getByText('工作云')).toBeTruthy()
  expect(screen.queryByText('工作邮箱')).toBeNull()
  fill('搜索账号', 'missing')
  click('查看全部账号')
  expect(router.state.location.pathname).toBe('/')
  expect(screen.getByText('工作邮箱')).toBeTruthy()
})

it('opens a platform deep link after login and restores categories through history', async () => {
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return denied()
    if (path.endsWith('/login')) return ok(user)
    return list([
      { ...item, isStarred: true },
      { ...item, id: 'two', provider: 'my-cloud', displayName: '工作云' },
    ])
  })
  const router = renderApp('/accounts/platform/my-cloud')
  await screen.findByRole('heading', { name: '欢迎回来' })
  expect(screen.queryByRole('navigation')).toBeNull()
  fill('邮箱', user.email)
  fill('密码', 'test')
  click('登录')

  await screen.findByText('工作云')
  expect(screen.queryByText('工作邮箱')).toBeNull()
  expect(category(/my-cloud/).getAttribute('aria-current')).toBe('page')
  fireEvent.click(screen.getByRole('radio', { name: '表格' }))
  fill('搜索账号', '工作云')

  fireEvent.click(category(/星标账号/))
  expect(router.state.location.pathname).toBe('/accounts/starred')
  expect(category(/星标账号/).getAttribute('aria-current')).toBe('page')
  expect(screen.getByRole('heading', { name: '星标账号' })).toBeTruthy()
  expect(within(screen.getByRole('table')).getByText('工作邮箱')).toBeTruthy()
  expect(screen.queryByText('工作云')).toBeNull()

  await act(() => router.navigate(-1))
  expect(category(/my-cloud/).getAttribute('aria-current')).toBe('page')
  expect(screen.getByRole('heading', { name: 'my-cloud' })).toBeTruthy()
  expect(within(screen.getByRole('table')).getByText('工作云')).toBeTruthy()
  expect(screen.queryByText('工作邮箱')).toBeNull()

  await act(() => router.navigate(1))
  expect(category(/星标账号/).getAttribute('aria-current')).toBe('page')
  expect(within(screen.getByRole('table')).getByText('工作邮箱')).toBeTruthy()
})

it('waits for the login TOTP before restoring the account route', async () => {
  const verify = vi
    .fn<(payload: unknown) => Response>()
    .mockImplementationOnce(() =>
      Response.json(
        { succeed: false, code: 'INVALID_TOTP_CODE', message: '验证码错误或已使用' },
        { status: 403 },
      ),
    )
    .mockImplementationOnce(() => ok(user))
  vi.stubGlobal('fetch', async (path: string, options?: RequestInit) => {
    if (path.endsWith('/me')) return denied()
    if (path.endsWith('/login'))
      return Response.json(
        { succeed: true, data: { challengeId: 'pending-login' } },
        { status: 202 },
      )
    if (path.endsWith('/login/totp')) return verify(JSON.parse(String(options?.body)))
    return list([item])
  })
  renderApp()

  async function begin() {
    await screen.findByRole('heading', { name: '欢迎回来' })
    fill('邮箱', user.email)
    fill('密码', 'test')
    click('登录')
    await screen.findByRole('heading', { name: '两步验证' })
  }

  await begin()
  click('返回密码登录')
  await screen.findByRole('heading', { name: '欢迎回来' })
  expect((screen.getByLabelText('密码') as HTMLInputElement).value).toBe('')
  await begin()
  expect(screen.queryByRole('navigation')).toBeNull()
  fill('动态验证码', '123456')
  click('验证并登录')
  await screen.findByText('验证码错误或已使用')
  expect(document.activeElement).toBe(screen.getByLabelText('动态验证码'))
  expect(screen.queryByRole('navigation')).toBeNull()
  fill('动态验证码', '012345')
  click('验证并登录')
  await screen.findByText('工作邮箱')
  expect(verify).toHaveBeenLastCalledWith({ challengeId: 'pending-login', code: '012345' })
})

it('returns to login on each expired session and allows signing in again', async () => {
  let attempts = 0
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return denied()
    if (path.endsWith('/login')) return ok(user)
    attempts++
    return denied()
  })
  renderApp()
  for (let i = 1; i <= 2; i++) {
    await screen.findByText('欢迎回来')
    fill('邮箱', user.email)
    fill('密码', 'test')
    click('登录')
    await waitFor(() => expect(attempts).toBe(i))
    await screen.findByText('欢迎回来')
    expect(screen.queryByRole('navigation')).toBeNull()
  }
})

it('validates additions from the drawer footer and discards the draft when cancelled', async () => {
  const fetch = vi.fn(async (path: string) => (path.endsWith('/me') ? ok(user) : list([])))
  vi.stubGlobal('fetch', fetch)
  renderApp()
  await screen.findByText('还没有账号')

  click('添加账号')
  const drawer = await screen.findByRole('dialog')
  expect(within(drawer).getByText('添加账号')).toBeTruthy()
  fireEvent.click(within(drawer).getByRole('button', { name: '保存账号' }))
  await within(drawer).findByText('请输入显示名称')
  expect(fetch.mock.calls.some(([path]) => path === '/api/v1/accounts')).toBe(false)

  fill('显示名称', '未保存的账号')
  fireEvent.click(within(drawer).getByRole('button', { name: /取\s*消/ }))
  await waitFor(() => expect(drawer.isConnected).toBe(false))

  click('添加账号')
  const reopened = within(await screen.findByRole('dialog'))
  expect((reopened.getByLabelText('显示名称') as HTMLInputElement).value).toBe('')
})

it('reuses the creation key after a failed save, closes the drawer and reloads the list', async () => {
  const keys: string[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/logout')) return ok(null)
    if (path === '/api/v1/accounts') {
      expect(JSON.parse(String(init.body))).toEqual({
        provider: 'google',
        displayName: item.displayName,
        loginName: 'sample@example.test',
        note: '个人账号\n用于通知',
      })
      keys.push(new Headers(init.headers).get('Idempotency-Key') ?? '')
      if (keys.length === 1) return new Response('', { status: 503 })
      return ok({ id: item.id, revision: 1 })
    }
    return list(keys.length === 2 ? [item] : [])
  })
  renderApp()
  await screen.findByText('还没有账号')
  click('添加账号')
  const drawer = await screen.findByRole('dialog')
  fill('所属平台', 'google')
  fill('显示名称', item.displayName)
  fill('登录名', 'sample@example.test')
  fill('备注（选填）', '个人账号\n用于通知')
  click('保存账号')
  await waitFor(() => expect(keys).toHaveLength(1))
  await waitFor(() =>
    expect(screen.getByRole('button', { name: '保存账号' }).hasAttribute('disabled')).toBe(false),
  )
  click('保存账号')
  await screen.findByText(item.displayName)
  await waitFor(() => expect(drawer.isConnected).toBe(false))
  expect(keys[0]).toBeTruthy()
  expect(keys[1]).toBe(keys[0])
  click('退出登录')
  await screen.findByText('欢迎回来')
  expect(screen.queryByText(item.displayName)).toBeNull()
})

it('imports only owned legacy stars, retries failed imports and persists unstar through PATCH', async () => {
  const key = 'accounts-lens.stars.owner'
  localStorage.setItem(key, JSON.stringify(['one', 'unrelated']))
  const writes: unknown[] = []
  let starred = false
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (init.method === 'PATCH') {
      expect(path).toBe('/api/v1/accounts/one')
      const body = JSON.parse(String(init.body))
      writes.push(body)
      if (writes.length === 1) return new Response('', { status: 503 })
      starred = body.isStarred
      return ok({ id: 'one', revision: body.expectedRevision + 1 })
    }
    return list([{ ...item, isStarred: starred, revision: starred ? 2 : 1 }])
  })
  renderApp()
  await screen.findByText('旧星标未全部同步')
  expect(localStorage.getItem(key)).toContain('one')
  click('重试')
  const button = screen.getByRole('button', { name: '工作邮箱 星标' })
  await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'))
  expect(localStorage.getItem(key)).toBeNull()
  fireEvent.click(button)
  await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('false'))
  expect(writes).toEqual([
    { expectedRevision: 1, isStarred: true },
    { expectedRevision: 1, isStarred: true },
    { expectedRevision: 2, isStarred: false },
  ])
})

it('groups table row actions in one menu and toggles the star for that account', async () => {
  let account = { ...item, revision: 1 }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/status')) return ok({ enabled: false })
    if (init.method === 'PATCH') {
      expect(path).toBe('/api/v1/accounts/one')
      const body = JSON.parse(String(init.body))
      writes.push(body)
      account = { ...account, isStarred: body.isStarred, revision: account.revision + 1 }
      return ok({ id: account.id, revision: account.revision })
    }
    return list([account])
  })
  renderApp()
  await screen.findByText(item.displayName)
  fireEvent.click(screen.getByRole('radio', { name: '表格' }))
  const table = within(screen.getByRole('table'))
  const actionColumn = table
    .getAllByRole('columnheader')
    .indexOf(table.getByRole('columnheader', { name: '操作' }))
  const row = table.getByRole('row', { name: /工作邮箱/ })
  const actions = within(row).getAllByRole('cell')[actionColumn]
  const trigger = within(actions).getByRole('button', { name: '工作邮箱 更多操作' })
  expect(within(actions).getAllByRole('button')).toEqual([trigger])
  expect(trigger.getAttribute('aria-expanded')).toBe('false')

  fireEvent.click(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  for (const name of ['查看详情', '编辑账号', '历史版本']) {
    expect(screen.getByRole('menuitem', { name })).toBeTruthy()
  }
  expect(screen.queryByRole('menuitem', { name: '查看验证码' })).toBeNull()
  fireEvent.keyDown(screen.getByRole('menuitem', { name: '查看详情' }), { key: 'Escape' })
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger)

  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: '添加星标' }))
  expect(trigger.getAttribute('aria-expanded')).toBe('false')

  fireEvent.click(trigger)
  fireEvent.click(await screen.findByRole('menuitem', { name: '取消星标' }))
  fireEvent.click(trigger)
  await screen.findByRole('menuitem', { name: '添加星标' })
  expect(writes).toEqual([
    { expectedRevision: 1, isStarred: true },
    { expectedRevision: 2, isStarred: false },
  ])
})

it('deletes a website account after password confirmation and leaves the account on failure', async () => {
  const account = { ...item, revision: 7 }
  const writes: unknown[] = []
  let removed = false
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (init.method === 'DELETE') {
      expect(path).toBe('/api/v1/accounts/one')
      const body = JSON.parse(String(init.body))
      writes.push(body)
      if (body.currentPassword !== ' test-site-password ')
        return Response.json(
          { succeed: false, code: 'INVALID_CREDENTIALS', message: '本站登录密码错误' },
          { status: 403 },
        )
      removed = true
      return ok(undefined)
    }
    return list(removed ? [] : [account])
  })
  const router = renderApp('/accounts/platform/google')
  await screen.findByText(account.displayName)
  async function openDelete() {
    click('工作邮箱 更多操作')
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除账号' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('删除账号')).toBeTruthy()
    return dialog
  }

  const dialog = await openDelete()
  expect(within(dialog).getByText(/全部凭据历史/)).toBeTruthy()
  click('验证并删除')
  await within(dialog).findByText('请输入本站登录密码')
  fill('本站登录密码', 'cancelled-password')
  fireEvent.click(within(dialog).getByRole('button', { name: /取\s*消/ }))
  expect(writes).toEqual([])

  await openDelete()
  expect((screen.getByLabelText('本站登录密码') as HTMLInputElement).value).toBe('')
  fill('本站登录密码', 'wrong')
  click('验证并删除')
  await screen.findByText('本站登录密码错误')
  expect((screen.getByLabelText('本站登录密码') as HTMLInputElement).value).toBe('')
  expect(document.activeElement).toBe(screen.getByLabelText('本站登录密码'))
  expect(
    within(screen.getByRole('main', { hidden: true })).getByText(account.displayName),
  ).toBeTruthy()
  fill('本站登录密码', ' test-site-password ')
  click('验证并删除')
  await screen.findByText('账号已删除')
  expect(screen.queryByText(account.displayName)).toBeNull()
  expect(router.state.location.pathname).toBe('/accounts/platform/google')
  expect(writes).toEqual([
    { expectedRevision: 7, currentPassword: 'wrong' },
    { expectedRevision: 7, currentPassword: ' test-site-password ' },
  ])
})

it('refreshes a changed SSH entry from the table before allowing another deletion attempt', async () => {
  const account = {
    ...item,
    kind: 'sshKey',
    provider: undefined,
    displayName: '工作站',
    revision: 1,
  }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (init.method === 'DELETE') {
      writes.push(JSON.parse(String(init.body)))
      account.revision = 2
      return Response.json(
        { succeed: false, code: 'CONCURRENCY_CONFLICT', message: '账号已修改，请刷新后重试' },
        { status: 409 },
      )
    }
    return list([{ ...account }])
  })
  renderApp('/accounts/ssh')
  await screen.findByText(account.displayName)
  fireEvent.click(screen.getByRole('radio', { name: '表格' }))
  click('工作站 更多操作')
  fireEvent.click(await screen.findByRole('menuitem', { name: '删除 SSH 密钥' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByText('删除 SSH 密钥')).toBeTruthy()
  fill('本站登录密码', 'test-site-password')
  click('验证并删除')
  await screen.findByText('条目已更新或删除，请刷新列表。')
  expect(screen.queryByLabelText('本站登录密码')).toBeNull()
  expect(screen.queryByRole('button', { name: '验证并删除' })).toBeNull()
  click('刷新列表')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(within(screen.getByRole('table')).getByText(account.displayName)).toBeTruthy()
  expect(writes).toEqual([{ expectedRevision: 1, currentPassword: 'test-site-password' }])
})

it('clears an account note through a metadata-only edit and refreshes its detail', async () => {
  const account = { ...item, note: '工作账号\n用于通知', revision: 1, createdAt: item.updatedAt }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (init.method === 'PATCH') {
      writes.push(JSON.parse(String(init.body)))
      return ok({ id: account.id, revision: account.revision + 1 })
    }
    const current = writes.length ? { ...account, note: undefined } : account
    if (path.includes('/history')) return ok({ items: [], totalCount: 0, pageSize: 8 })
    if (path.endsWith('/one')) return ok(current)
    return list([current])
  })
  renderApp()
  fireEvent.click(await screen.findByText(account.displayName))
  expect(await screen.findByText('工作账号 用于通知')).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: '编辑账号' }))
  expect((screen.getByLabelText('备注（选填）') as HTMLTextAreaElement).value).toBe(account.note)
  fill('备注（选填）', '')
  expect(screen.getByText('待保存 1 项')).toBeTruthy()
  click('保存修改')
  await screen.findByText('账号已更新')
  expect(writes).toEqual([{ expectedRevision: account.revision, note: '' }])
  expect(screen.queryByText('确认修改凭据？')).toBeNull()
  fireEvent.click(await screen.findByText(account.displayName))
  expect(await screen.findByText('未填写')).toBeTruthy()
})

it('confirms credential removal, omits unchanged values and never retries a stale revision', async () => {
  const account = {
    ...item,
    note: '现有备注',
    revision: 7,
    hasPassword: true,
    createdAt: item.updatedAt,
  }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (init.method === 'PATCH') {
      writes.push(JSON.parse(String(init.body)))
      return Response.json(
        { succeed: false, code: 'CONCURRENCY_CONFLICT', message: '冲突' },
        { status: 409 },
      )
    }
    if (path.includes('/history')) return ok({ items: [], totalCount: 0, pageSize: 8 })
    if (path.endsWith('/one')) return ok(account)
    return list([account])
  })
  renderApp()
  fireEvent.click(await screen.findByText(item.displayName))
  fireEvent.click(await screen.findByRole('button', { name: '编辑账号' }))
  fill('显示名称', '修改名称')
  click('移除密码')
  click('保存修改')
  await screen.findByText('确认修改凭据？')
  expect(writes).toEqual([])
  click('确认修改')
  await screen.findByText('放弃草稿并刷新')
  expect(writes).toEqual([
    { expectedRevision: 7, displayName: '修改名称', password: { value: null } },
  ])
})

it('protects the current removal marker, unlocks one old version and confirms purge', async () => {
  const old = {
    id: 'old',
    kind: 'password',
    change: 'added',
    revision: 1,
    isCurrent: false,
    changedAt: item.updatedAt,
  }
  const current = { ...old, id: 'latest', change: 'removed', revision: 2, isCurrent: true }
  let unlocked = false,
    deleted = false,
    reads = 0
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/unlock')) {
      unlocked = true
      return ok({})
    }
    if (path.endsWith('/old/reveal')) {
      reads++
      return unlocked
        ? ok({ kind: 'password', value: 'fixture-only' })
        : Response.json(
            { succeed: false, code: 'VAULT_LOCKED', message: '请验证' },
            { status: 403 },
          )
    }
    if (init.method === 'DELETE') {
      expect(path).toBe('/api/v1/accounts/one/history/old')
      deleted = true
      return ok({})
    }
    if (path.includes('/history')) {
      const items = deleted || path.includes('currentOnly=true') ? [current] : [current, old]
      return ok({ items, totalCount: items.length, pageSize: 8 })
    }
    if (path.endsWith('/one')) return ok({ ...item, createdAt: item.updatedAt })
    return list([item])
  })
  renderApp()
  fireEvent.click(await screen.findByText(item.displayName))
  await screen.findByText(/v2 · .*已移除/)
  expect(screen.queryByText('查看明文')).toBeNull()
  expect(screen.queryByText('清除')).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: '历史版本' }))
  await screen.findByText('v1')
  expect(reads).toBe(0)
  expect(screen.getByRole('button', { name: '复制密码 · 第 1 版' })).toBeTruthy()
  click('查看密码 · 第 1 版')
  await screen.findByLabelText('本站登录密码')
  fill('本站登录密码', 'test')
  click('验证并查看')
  await screen.findByText('fixture-only')
  expect(reads).toBe(2)
  click('立即隐藏')
  expect(screen.queryByText('fixture-only')).toBeNull()
  click('密码 · 第 1 版 更多操作')
  fireEvent.click(await screen.findByRole('menuitem', { name: '清除此版本' }))
  expect(deleted).toBe(false)
  click('确认清除')
  await waitFor(() => expect(screen.queryByText('v1')).toBeNull())
  expect(deleted).toBe(true)
})

it('unlocks a saved TOTP in account details, copies leading zeroes and refreshes on expiry', async () => {
  const account = { ...item, hasTotp: true, createdAt: item.updatedAt }
  let requests = 0
  let unlocked = false
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/one')) return ok(account)
    if (path.includes('/history')) return ok({ items: [], totalCount: 0, pageSize: 8 })
    if (path.endsWith('/unlock')) {
      expect(JSON.parse(String(init.body))).toEqual({ password: 'site-password' })
      unlocked = true
      return ok({})
    }
    if (path === '/api/v1/accounts/one/totp/code') {
      expect(init.method).toBe('POST')
      expect(init.body).toBeUndefined()
      expect(init.cache).toBe('no-store')
      requests++
      if (!unlocked) {
        return Response.json(
          { succeed: false, code: 'VAULT_LOCKED', message: '请验证' },
          { status: 403 },
        )
      }
      return ok({
        periodSeconds: 60,
        code: requests === 2 ? '001234' : '00234567',
        expiresAt: new Date(Date.now() + (requests === 2 ? 1500 : 30_000)).toISOString(),
      })
    }
    expect(path).toBe('/api/v1/accounts?page=1&pageSize=100')
    expect(init.cache).toBe('no-store')
    return list([account])
  })

  renderApp()
  fireEvent.click(await screen.findByText(account.displayName))
  await screen.findByRole('button', { name: '查看验证码' })
  expect(requests).toBe(0)
  click('查看验证码')
  await screen.findByLabelText('本站登录密码')
  fill('本站登录密码', 'site-password')
  click('验证并生成')
  await screen.findByLabelText('001234')
  expect(
    screen.getByRole('progressbar', { name: '验证码剩余时间' }).getAttribute('aria-valuetext'),
  ).toMatch(/剩余 [12] 秒/)
  click('复制验证码')
  expect(writeText).toHaveBeenCalledWith('001234')
  await screen.findByRole('button', { name: '已复制验证码' })

  await screen.findByLabelText('00234567', {}, { timeout: 4000 })
  expect(screen.queryByLabelText('001234')).toBeNull()
  expect(screen.getByRole('button', { name: '复制验证码' })).toBeTruthy()
  expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('50')
  expect(requests).toBe(3)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
  fireEvent(document, new Event('visibilitychange'))
  expect(screen.queryByLabelText('00234567')).toBeNull()
})

it('offers TOTP only for configured accounts and dismisses it when the session expires', async () => {
  const account = { ...item, id: 'two', displayName: '带验证器', hasTotp: true }
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return ok(user)
    if (path === '/api/v1/accounts/two/totp/code') return denied()
    return list([item, account])
  })

  renderApp()
  await screen.findByText(item.displayName)
  click('工作邮箱 更多操作')
  await screen.findByRole('menuitem', { name: '查看详情' })
  expect(screen.queryByRole('menuitem', { name: '查看验证码' })).toBeNull()
  fireEvent.click(screen.getByRole('heading', { name: '全部账号' }))
  fireEvent.click(screen.getByRole('radio', { name: '表格' }))
  click('带验证器 更多操作')
  fireEvent.click(await screen.findByRole('menuitem', { name: '查看验证码' }))
  await screen.findByText('欢迎回来')
  expect(screen.queryByRole('dialog', { name: '动态验证码' })).toBeNull()
})

function mockPasskeys(get: ReturnType<typeof vi.fn>, create?: ReturnType<typeof vi.fn>) {
  class Credential {
    static parseRequestOptionsFromJSON = (options: unknown) => options
    static parseCreationOptionsFromJSON = (options: unknown) => options
    static isConditionalMediationAvailable = async () => true
    toJSON() {
      return { type: 'public-key' }
    }
  }
  vi.stubGlobal('PublicKeyCredential', Credential)
  const browser = Object.create(navigator)
  Object.defineProperty(browser, 'credentials', { value: { get, create } })
  vi.stubGlobal('navigator', browser)
  return new Credential()
}

it('deletes an account with a dedicated passkey challenge and cancels the chooser when closed', async () => {
  const get = vi.fn()
  const credential = mockPasskeys(get)
  get
    .mockImplementationOnce(
      ({ signal }: CredentialRequestOptions) =>
        new Promise((_, reject) =>
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true }),
        ),
    )
    .mockRejectedValueOnce(new DOMException('cancelled', 'NotAllowedError'))
    .mockResolvedValue(credential)
  const confirmations: unknown[] = []
  let challengeCount = 0
  const base = '/api/v1/accounts/one/delete/passkey'
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/status')) return ok({ enabled: true })
    if (path.startsWith('/api/v1/accounts?'))
      return list(confirmations.length ? [] : [{ ...item, revision: 7 }])
    if (path === base + '/options') {
      expect(JSON.parse(String(init.body))).toEqual({ expectedRevision: 7 })
      return ok({ flowId: 'challenge-' + ++challengeCount, publicKey: {} })
    }
    if (path === base + '/finish') {
      confirmations.push(JSON.parse(String(init.body)))
      return ok(undefined)
    }
    throw Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  renderApp()
  await screen.findByText(item.displayName)

  async function openDelete() {
    click('工作邮箱 更多操作')
    fireEvent.click(await screen.findByRole('menuitem', { name: '删除账号' }))
    return within(await screen.findByRole('dialog'))
  }

  const opened = await openDelete()
  fireEvent.click(await opened.findByRole('button', { name: '使用通行密钥验证并删除' }))
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
  fireEvent.click(opened.getByRole('button', { name: /取\s*消/ }))
  await waitFor(() => expect(get.mock.calls[0][0].signal.aborted).toBe(true))
  expect(confirmations).toEqual([])

  const reopened = await openDelete()
  fill('本站登录密码', 'unused-password')
  fireEvent.click(await reopened.findByRole('button', { name: '使用通行密钥验证并删除' }))
  await reopened.findByText('未完成通行密钥验证，请重试或使用密码')
  expect(reopened.getByLabelText<HTMLInputElement>('本站登录密码').value).toBe('')
  expect(reopened.getByRole('button', { name: '验证并删除' })).toBeTruthy()
  expect(confirmations).toEqual([])

  click('使用通行密钥验证并删除')
  await screen.findByText('账号已删除')
  expect(confirmations).toEqual([{ flowId: 'challenge-3', credential: { type: 'public-key' } }])
  expect(screen.queryByText(item.displayName)).toBeNull()
})

it('cancels pending passkey registration when leaving password management', async () => {
  const create = vi.fn(
    ({ signal }: CredentialCreationOptions) =>
      new Promise((_, reject) =>
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true }),
      ),
  )
  mockPasskeys(vi.fn(), create)
  const fetch = vi.fn(async (path: string) => {
    if (path === '/api/v1/auth/me') return ok(user)
    if (path.startsWith('/api/v1/accounts?')) return list([item])
    if (path === '/api/v1/auth/profile') return ok({ ...user, createdAt: item.updatedAt })
    if (path === '/api/v1/auth/passkeys/status') return ok({ enabled: true })
    if (path === '/api/v1/auth/passkeys')
      return ok([{ id: 'one', name: '笔记本', createdAt: item.updatedAt }])
    if (path === '/api/v1/auth/passkeys/register/options')
      return ok({ flowId: 'register', publicKey: {} })
    throw Error('Unexpected request')
  })
  vi.stubGlobal('fetch', fetch)
  renderApp()

  const trigger = await screen.findByRole('button', { name: /个人主页/ })
  expect(screen.queryByRole('button', { name: '通行密钥' })).toBeNull()
  fireEvent.click(trigger)
  const tabs = await screen.findByRole('tablist')
  const dialog = within(tabs.closest('[role="dialog"]')!)
  const passwordTab = dialog.getByRole('tab', { name: '密码管理' })
  fireEvent.click(passwordTab)
  await dialog.findByText('笔记本')
  fireEvent.click(dialog.getByRole('button', { name: '添加通行密钥' }))
  fill('名称', '新通行密钥')
  fill('本站登录密码', 'test')
  click('确认添加')
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1))

  fireEvent.click(dialog.getByRole('tab', { name: '个人资料' }))
  await waitFor(() => expect(create.mock.calls[0][0].signal?.aborted).toBe(true))
  fireEvent.click(passwordTab)
  fireEvent.click(await dialog.findByRole('button', { name: '添加通行密钥' }))
  expect(dialog.getByLabelText<HTMLInputElement>('本站登录密码').value).toBe('')
  expect(fetch).not.toHaveBeenCalledWith('/api/v1/auth/passkeys/register/finish', expect.anything())
})

it('cancels conditional selection for explicit passkey login and restores the account view', async () => {
  const get = vi.fn()
  const credential = mockPasskeys(get)
  get.mockImplementationOnce(() => new Promise(() => {})).mockResolvedValue(credential)
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return denied()
    if (path.endsWith('/status')) return ok({ enabled: true })
    if (path.endsWith('/login/options')) return ok({ flowId: 'flow', publicKey: {} })
    if (path.endsWith('/login/finish')) {
      expect(JSON.parse(String(init.body))).toEqual({
        flowId: 'flow',
        credential: { type: 'public-key' },
      })
      return ok(user)
    }
    return list([item])
  })
  renderApp()
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
  expect(screen.getByLabelText('邮箱').getAttribute('autocomplete')).toBe('username webauthn')
  const pending = get.mock.calls[0][0]
  expect(pending.mediation).toBe('conditional')
  click('使用通行密钥登录')
  await screen.findByText(item.displayName)
  expect(pending.signal.aborted).toBe(true)
  expect(get.mock.calls[1][0].mediation).toBe('optional')
})

it('keeps password login available when the passkey chooser is cancelled', async () => {
  mockPasskeys(vi.fn().mockRejectedValue(new DOMException('cancelled', 'NotAllowedError')))
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return denied()
    if (path.endsWith('/status')) return ok({ enabled: true })
    if (path.endsWith('/login/options')) return ok({ flowId: 'flow', publicKey: {} })
    if (path.endsWith('/auth/login')) return ok(user)
    return list([item])
  })
  renderApp()
  fireEvent.click(await screen.findByText('使用通行密钥登录'))
  await screen.findByText('未完成通行密钥验证，请重试或使用密码')
  fill('邮箱', user.email)
  fill('密码', 'test')
  click('登录')
  await screen.findByText(item.displayName)
})

it('resumes the pending TOTP request after a separate passkey unlock', async () => {
  const get = vi.fn()
  const credential = mockPasskeys(get)
  let resolvePasskey!: (value: unknown) => void
  get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolvePasskey = resolve
      }),
  )
  const account = { ...item, hasTotp: true, createdAt: item.updatedAt }
  let unlocked = false
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/status')) return ok({ enabled: true })
    if (path.endsWith('/one')) return ok(account)
    if (path.includes('/history')) return ok({ items: [], totalCount: 0, pageSize: 8 })
    if (path.endsWith('/unlock/options')) return ok({ flowId: 'unlock', publicKey: {} })
    if (path.endsWith('/unlock/finish')) {
      expect(JSON.parse(String(init.body))).toEqual({
        flowId: 'unlock',
        credential: { type: 'public-key' },
      })
      unlocked = true
      return ok({ expiresAt: new Date(Date.now() + 300000).toISOString() })
    }
    if (path.endsWith('/totp/code'))
      return unlocked
        ? ok({
            code: '001234',
            periodSeconds: 30,
            expiresAt: new Date(Date.now() + 30000).toISOString(),
          })
        : Response.json(
            { succeed: false, code: 'VAULT_LOCKED', message: '请验证' },
            { status: 403 },
          )
    return list([account])
  })
  renderApp()
  fireEvent.click(await screen.findByText(item.displayName))
  fireEvent.click(await screen.findByRole('button', { name: '查看验证码' }))
  const passkeyButton = await screen.findByRole('button', { name: '使用通行密钥解锁' })
  const passwordSubmit = screen.getByRole('button', { name: '验证并生成' })
  fireEvent.click(passkeyButton)
  await waitFor(() => expect(get).toHaveBeenCalledTimes(1))
  expect(passkeyButton.className).toContain('ant-btn-loading')
  expect(passwordSubmit.className).not.toContain('ant-btn-loading')
  await act(async () => resolvePasskey(credential))
  await screen.findByLabelText('001234')
  expect(get).toHaveBeenCalledTimes(1)
})

it('accepts a grouped setup key after a failed image paste and submits standard defaults', async () => {
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path === '/api/v1/accounts') {
      writes.push(JSON.parse(String(init.body)))
      return ok({ id: item.id, revision: 1 })
    }
    return list([])
  })
  renderApp()
  await screen.findByText('还没有账号')
  click('添加账号')
  fill('所属平台', 'google')
  fill('显示名称', item.displayName)
  fill('登录名', 'sample@example.test')
  fireEvent.click(screen.getByRole('switch', { name: '配置双重验证' }))
  for (const label of ['算法', '位数', '周期（秒）'])
    expect(screen.queryByLabelText(label)).toBeNull()
  const input = screen.getByLabelText('2FA 设置密钥')
  expect(document.activeElement).toBe(input)
  fireEvent.paste(input, {
    clipboardData: { files: [new File([], 'bad.png', { type: 'image/png' })] },
  })
  await screen.findByText(/未识别到支持的验证器二维码/)
  fill('2FA 设置密钥', '123456')
  click('保存账号')
  await screen.findByText(/请输入完整的 Base32/)
  expect(writes).toHaveLength(0)
  fill('2FA 设置密钥', 'aaaa aaaa '.repeat(4))
  click('保存账号')
  await waitFor(() =>
    expect(writes).toEqual([
      expect.objectContaining({
        totp: { secret: 'a'.repeat(32), algorithm: 'sha1', digits: 6, periodSeconds: 30 },
      }),
    ]),
  )
})

async function editFixture(overrides: object = {}) {
  const account = { ...item, revision: 3, hasPassword: true, hasTotp: true, ...overrides }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (init.method === 'PATCH') {
      writes.push(JSON.parse(String(init.body)))
      return ok({ id: account.id, revision: 4 })
    }
    if (path.includes('/history')) return ok({ items: [], totalCount: 0, pageSize: 8 })
    if (path.endsWith('/one')) return ok(account)
    return list([account])
  })
  renderApp()
  fireEvent.click(await screen.findByText(item.displayName))
  fireEvent.click(
    await screen.findByRole('button', { name: 'kind' in account ? '编辑 SSH 密钥' : '编辑账号' }),
  )
  return writes
}

it('undo clears credential inputs and closing a dirty drawer requires an explicit discard', async () => {
  const writes = await editFixture()
  const save = screen.getByRole('button', { name: '保存修改' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  click('替换密码')
  expect(document.activeElement).toBe(screen.getByLabelText('新密码'))
  fill('新密码', 'discarded-example')
  click('移除双重验证')
  expect(screen.getByText('待保存 2 项')).toBeTruthy()
  click('撤销密码修改')
  click('撤销双重验证修改')
  expect(save.disabled).toBe(true)
  click('替换密码')
  expect((screen.getByLabelText('新密码') as HTMLInputElement).value).toBe('')
  fill('新密码', 'new-example')
  click('取消')
  click('继续编辑')
  expect((screen.getByLabelText('新密码') as HTMLInputElement).value).toBe('new-example')
  click('取消')
  click('放弃修改')
  await waitFor(() => expect(screen.queryByLabelText('新密码')).toBeNull())
  expect(writes).toEqual([])
})

it('keeps an empty login and confirms only the requested credential changes', async () => {
  const writes = await editFixture({ hasPassword: false, hasTotp: false })
  click('修改登录名')
  click('设置密码')
  fill('新密码', ' example ')
  click('保存修改')
  await screen.findByText('确认修改凭据？')
  const confirmation = screen.getByRole('list', { name: '本次修改' })
  expect(within(confirmation).getByRole('listitem').textContent).toBe('设置密码')
  click('确认修改')
  await screen.findByText('账号已更新')
  expect(writes).toEqual([{ expectedRevision: 3, password: { value: ' example ' } }])
})

it('shows the SSH fingerprint and confirms a paired key replacement', async () => {
  const writes = await editFixture({
    kind: 'sshKey',
    provider: undefined,
    sshFingerprint: 'SHA256:example',
    hasTotp: false,
  })
  expect(
    within(screen.getByRole('region', { name: 'SSH 公私钥' })).getByText('SHA256:example'),
  ).toBeTruthy()
  click('替换 SSH 公私钥')
  fill('SSH 公钥', 'public-example')
  fill('SSH 私钥', 'private-example')
  click('保存修改')
  await screen.findByText('确认修改凭据？')
  expect(writes).toEqual([])
  click('确认修改')
  await screen.findByText('账号已更新')
  expect(writes).toEqual([
    { expectedRevision: 3, sshKey: { publicKey: 'public-example', privateKey: 'private-example' } },
  ])
})

it('opens history directly and returns to the same page after discarding an edit', async () => {
  const account = { ...item, revision: 10, note: '仅详情显示的备注', createdAt: item.updatedAt }
  const requests: string[] = []
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.includes('/history')) {
      requests.push(path)
      const revision = path.includes('page=2') ? 1 : 9
      return ok({
        items: [
          {
            id: String(revision),
            kind: 'password',
            change: 'added',
            revision,
            isCurrent: false,
            changedAt: item.updatedAt,
          },
        ],
        totalCount: 9,
        pageSize: 8,
      })
    }
    if (path.endsWith('/one')) return ok(account)
    return list([account])
  })
  renderApp()
  await screen.findByText(item.displayName)
  fireEvent.click(screen.getByRole('radio', { name: '表格' }))
  click('工作邮箱 更多操作')
  fireEvent.click(await screen.findByRole('menuitem', { name: '历史版本' }))
  await screen.findByText('v9')
  expect(requests[0]).toContain('currentOnly=false')
  expect(screen.queryByText(account.note)).toBeNull()
  const drawer = screen.getByRole('dialog')
  fireEvent.click(within(drawer).getByRole('radio', { name: '密码' }))
  await waitFor(() => expect(requests.at(-1)).toContain('kind=password'))
  fireEvent.click(await within(drawer).findByTitle('2'))
  await screen.findByText('v1')
  click('编辑账号')
  expect(screen.getByRole('dialog')).toBe(drawer)
  expect(screen.getByLabelText<HTMLInputElement>('显示名称').value).toBe(item.displayName)
  fill('显示名称', '放弃此修改')
  click('设置密码')
  fill('新密码', 'discard-me')
  click('取消')
  click('放弃修改')
  await screen.findByText('v1')
  expect(screen.getByRole('tab', { name: '历史版本' }).getAttribute('aria-selected')).toBe('true')
  click('编辑账号')
  expect(screen.getByLabelText<HTMLInputElement>('显示名称').value).toBe(item.displayName)
  click('设置密码')
  expect(screen.getByLabelText<HTMLInputElement>('新密码').value).toBe('')
  click('撤销密码修改')
  click('取消')
  fireEvent.click(screen.getByRole('tab', { name: '账号详情' }))
  await screen.findByText(account.note)
  fireEvent.click(screen.getByRole('tab', { name: '历史版本' }))
  await screen.findByText('v1')
  expect(requests.at(-1)).toContain('page=2')
  expect(requests.at(-1)).toContain('kind=password')
})

it('unlocks and copies the current password without rendering it, including clipboard failure', async () => {
  const account = { ...item, hasPassword: true, createdAt: item.updatedAt }
  const version = {
    id: 'current',
    revision: 2,
    kind: 'password',
    change: 'added',
    isCurrent: true,
    changedAt: item.updatedAt,
  }
  const copy = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
  vi.stubGlobal(
    'navigator',
    Object.assign(Object.create(navigator), { clipboard: { writeText: copy } }),
  )
  let unlocked = false
  const secret = 'copy-only-example'
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/one')) return ok(account)
    if (path.includes('/history')) return ok({ items: [version], totalCount: 1, pageSize: 8 })
    if (path.endsWith('/unlock')) {
      unlocked = true
      return ok({})
    }
    if (path.endsWith('/current/reveal'))
      return unlocked
        ? ok({ kind: 'password', value: secret })
        : Response.json(
            { succeed: false, code: 'VAULT_LOCKED', message: '请验证' },
            { status: 403 },
          )
    return list([account])
  })
  renderApp()
  fireEvent.click(await screen.findByText(item.displayName))
  fireEvent.click(await screen.findByRole('button', { name: '复制密码' }))
  await screen.findByLabelText('本站登录密码')
  expect(copy).not.toHaveBeenCalled()
  fill('本站登录密码', 'example')
  click('验证并复制')
  const again = await screen.findByRole('button', { name: '已复制密码' })
  expect(copy).toHaveBeenCalledWith(secret)
  expect(screen.queryByText(secret)).toBeNull()
  fireEvent.click(again)
  await screen.findByText(/无法写入剪贴板/)
  expect(screen.queryByText(secret)).toBeNull()
  expect(copy).toHaveBeenCalledTimes(2)
})

it('does not copy a late disclosure after the page is hidden', async () => {
  const copy = vi.fn()
  vi.stubGlobal(
    'navigator',
    Object.assign(Object.create(navigator), { clipboard: { writeText: copy } }),
  )
  let resolve!: (response: Response) => void
  const pending = new Promise<Response>((done) => {
    resolve = done
  })
  let signal: AbortSignal | undefined
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/one')) return ok(item)
    if (path.includes('/history'))
      return ok({
        items: [
          {
            id: 'login',
            revision: 1,
            kind: 'loginName',
            change: 'added',
            isCurrent: true,
            changedAt: item.updatedAt,
          },
        ],
        totalCount: 1,
        pageSize: 8,
      })
    if (path.endsWith('/login/reveal')) {
      signal = init.signal ?? undefined
      return pending
    }
    return list([item])
  })
  renderApp()
  fireEvent.click(await screen.findByText(item.displayName))
  fireEvent.click(await screen.findByRole('button', { name: '复制登录名' }))
  await waitFor(() => expect(signal).toBeDefined())
  fireEvent(window, new Event('pagehide'))
  expect(signal?.aborted).toBe(true)
  await act(async () => resolve(ok({ kind: 'loginName', value: 'late-example' })))
  expect(copy).not.toHaveBeenCalled()
})

it('groups versions by local date, keeps the TOTP seed in the menu and protects current entries', async () => {
  const account = { ...item, hasTotp: true, createdAt: item.updatedAt }
  const latest = {
    id: 'latest',
    revision: 3,
    kind: 'totp',
    change: 'added',
    isCurrent: true,
    changedAt: '2026-11-30T10:20:00',
  }
  const removed = { ...latest, id: 'removed', revision: 2, change: 'removed', isCurrent: false }
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/one')) return ok(account)
    if (path.includes('/history')) {
      const items = path.includes('kind=password')
        ? []
        : path.includes('currentOnly=true')
          ? [latest]
          : [latest, removed]
      return ok({ items, totalCount: items.length, pageSize: 8 })
    }
    return list([account])
  })
  renderApp()
  fireEvent.click(await screen.findByText(item.displayName))
  await screen.findByRole('button', { name: '查看验证码' })
  expect(screen.queryByRole('button', { name: '查看双重验证 · 第 3 版' })).toBeNull()
  click('双重验证 更多操作')
  const menu = await screen.findByRole('menuitem', { name: '查看设置密钥' })
  fireEvent.keyDown(menu, { key: 'Escape' })
  fireEvent.click(screen.getByRole('tab', { name: '历史版本' }))
  await screen.findByText('共 2 条记录')
  expect(screen.getAllByRole('heading', { name: '2026-11-30' })).toHaveLength(1)
  expect(screen.queryByRole('button', { name: '双重验证 · 第 3 版 更多操作' })).toBeNull()
  expect(screen.queryByRole('button', { name: '查看双重验证 · 第 2 版' })).toBeNull()
  expect(screen.getByText('已移除')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: '密码' }))
  await screen.findByText('暂无匹配的版本')
  click('查看全部')
  await screen.findByText('共 2 条记录')
})

it('copies revealed TOTP setup secrets and shows a live countdown', async () => {
  const account = { ...item, hasTotp: true, createdAt: item.updatedAt }
  const latest = {
    id: 'totp-v1',
    revision: 1,
    kind: 'totp',
    change: 'added',
    isCurrent: true,
    changedAt: item.updatedAt,
  }
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/one')) return ok(account)
    if (path.includes('/history')) return ok({ items: [latest], totalCount: 1, pageSize: 8 })
    if (path.endsWith('/totp-v1/reveal'))
      return ok({
        kind: 'totp',
        totp: {
          secret: 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP',
          algorithm: 'sha1',
          digits: 6,
          periodSeconds: 30,
        },
      })
    return list([account])
  })
  renderApp()
  fireEvent.click(await screen.findByText(account.displayName))
  fireEvent.click(await screen.findByRole('button', { name: '双重验证 更多操作' }))
  fireEvent.click(await screen.findByRole('menuitem', { name: '查看设置密钥' }))
  await screen.findByText('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP')
  expect(screen.getByText(/还剩 \d+ 秒自动隐藏/)).toBeTruthy()
  click('复制设置密钥')
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP'))
  await screen.findByRole('button', { name: '已复制设置密钥' })
})

it('quick-copies SSH public keys without unlock and private keys after unlock', async () => {
  const sshAccount = {
    ...item,
    id: 'ssh-1',
    kind: 'sshKey',
    provider: undefined,
    displayName: '生产服务器',
    maskedLoginName: undefined,
    sshFingerprint: 'SHA256:abc123',
    createdAt: item.updatedAt,
  }
  const version = {
    id: 'ssh-v1',
    revision: 1,
    kind: 'sshKeyPair',
    change: 'added',
    isCurrent: true,
    changedAt: item.updatedAt,
  }
  let unlocked = false
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/ssh-1')) return ok(sshAccount)
    if (path.includes('/history')) return ok({ items: [version], totalCount: 1, pageSize: 8 })
    if (path.endsWith('/ssh-public-key'))
      return ok({ kind: 'sshKeyPair', value: 'ssh-ed25519 AAAAC3Nza' })
    if (path.endsWith('/unlock')) {
      unlocked = true
      return ok({ expiresAt: new Date(Date.now() + 300_000).toISOString() })
    }
    if (path.endsWith('/reveal'))
      return unlocked
        ? ok({ kind: 'sshKeyPair', value: '-----BEGIN OPENSSH PRIVATE KEY-----' })
        : Response.json(
            { succeed: false, code: 'VAULT_LOCKED', message: '请验证' },
            { status: 403 },
          )
    return list([sshAccount])
  })
  renderApp('/accounts/ssh')
  expect(await screen.findByText('1 个密钥')).toBeTruthy()
  fireEvent.click(screen.getByText('生产服务器'))
  fireEvent.click(await screen.findByRole('button', { name: '复制公钥' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('ssh-ed25519 AAAAC3Nza'))
  await screen.findByRole('button', { name: '已复制公钥' })

  fireEvent.click(screen.getByRole('button', { name: '复制私钥' }))
  await screen.findByLabelText('本站登录密码')
  fill('本站登录密码', 'site-pass')
  click('验证并复制')
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('-----BEGIN OPENSSH PRIVATE KEY-----'))
  await screen.findByRole('button', { name: '已复制私钥' })
})

it('searches notes and SSH keywords, opens TOTP from card pill, focuses search via /, and switches theme', async () => {
  const sshAccount = {
    ...item,
    id: 'ssh-1',
    kind: 'sshKey',
    provider: undefined,
    displayName: '工作笔记本',
    maskedLoginName: undefined,
    sshFingerprint: 'SHA256:xyz999',
    note: '生产集群运维专用',
  }
  const webAccount = {
    ...item,
    id: 'web-1',
    displayName: '主邮箱',
    hasTotp: true,
    note: '财务报销入口',
  }
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/totp/code'))
      return ok({
        code: '654321',
        periodSeconds: 30,
        expiresAt: new Date(Date.now() + 25_000).toISOString(),
      })
    return list([webAccount, sshAccount])
  })
  renderApp()
  await screen.findByText('主邮箱')

  fireEvent.keyDown(window, { key: '/' })
  expect(document.activeElement).toBe(screen.getByLabelText('搜索账号'))

  fill('搜索账号', '报销')
  expect(screen.getByText('主邮箱')).toBeTruthy()
  expect(screen.getByText('备注：财务报销入口')).toBeTruthy()
  expect(screen.getByText('1 / 2 个账号')).toBeTruthy()
  expect(screen.queryByText('工作笔记本')).toBeNull()

  fill('搜索账号', 'ssh')
  expect(screen.getByText('工作笔记本')).toBeTruthy()
  expect(screen.queryByText('主邮箱')).toBeNull()

  fill('搜索账号', '不存在的内容')
  await screen.findByText(/未找到与「不存在的内容」匹配的条目/)
  click('清空搜索')
  expect(screen.getByText('主邮箱')).toBeTruthy()

  click('主邮箱 查看验证码')
  await screen.findByLabelText('654321')
  fireEvent.click(screen.getByRole('button', { name: /关闭|close/i }))

  click('主题：跟随系统（点击切换）')
  expect(document.documentElement.dataset.theme).toBe('light')
  click('主题：浅色模式（点击切换）')
  expect(document.documentElement.dataset.theme).toBe('dark')
  expect(localStorage.getItem('accounts-lens.theme')).toBe('dark')
})

it('accepts spaced login TOTP codes and generates strong passwords in the drawer', async () => {
  const submittedCodes: string[] = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path.endsWith('/me')) return denied()
    if (path.endsWith('/login'))
      return Response.json({ succeed: true, data: { challengeId: 'spaced-totp' } }, { status: 202 })
    if (path.endsWith('/login/totp')) {
      const body = JSON.parse(String(init?.body))
      submittedCodes.push(body.code)
      return ok(user)
    }
    return list([])
  })
  renderApp()
  await screen.findByRole('heading', { name: '欢迎回来' })
  fill('邮箱', user.email)
  fill('密码', 'test')
  click('登录')
  await screen.findByRole('heading', { name: '两步验证' })
  fill('动态验证码', ' 012 345 ')
  click('验证并登录')
  await screen.findByText('还没有账号')
  expect(submittedCodes).toEqual(['012345'])

  click('添加账号')
  await screen.findByRole('dialog')
  click('生成随机强密码')
  const passwordInput = screen.getByLabelText<HTMLInputElement>('账号密码（选填）')
  expect(passwordInput.value).toHaveLength(20)
  await screen.findByText(/密码强度：强/)
})

it('supports Escape to clear search, manual refresh, copying generated password, Ctrl+Enter submit and login theme toggle', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
  let listCalls = 0
  let signedIn = false
  const created: unknown[] = []
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path.endsWith('/me')) return signedIn ? ok(user) : denied()
    if (path.endsWith('/login')) {
      signedIn = true
      return ok(user)
    }
    if (path === '/api/v1/accounts' && init?.method === 'POST') {
      created.push(JSON.parse(String(init.body)))
      return ok({ id: 'new-1', revision: 1 })
    }
    listCalls++
    return list([item])
  })
  renderApp()
  await screen.findByRole('heading', { name: '欢迎回来' })
  click('主题：跟随系统（点击切换）')
  expect(document.documentElement.dataset.theme).toBe('light')
  fill('邮箱', user.email)
  fill('密码', 'test')
  click('登录')

  await screen.findByText(item.displayName)
  expect(listCalls).toBe(1)

  const search = screen.getByLabelText<HTMLInputElement>('搜索账号')
  search.focus()
  fill('搜索账号', '不存在')
  expect(screen.queryByText(item.displayName)).toBeNull()
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(search.value).toBe('')
  expect(screen.getByText(item.displayName)).toBeTruthy()
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(document.activeElement).not.toBe(search)

  click('刷新')
  await waitFor(() => expect(listCalls).toBe(2))

  click('添加账号')
  await screen.findByRole('dialog')
  fill('所属平台', 'github')
  fill('显示名称', '快捷键提交')
  fill('登录名', 'dev@example.test')
  click('生成随机强密码')
  const generated = screen.getByLabelText<HTMLInputElement>('账号密码（选填）').value
  expect(generated).toHaveLength(20)
  fireEvent.click(await screen.findByRole('button', { name: '复制密码' }))
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(generated))
  await screen.findByRole('button', { name: '已复制密码' })

  fireEvent.keyDown(screen.getByLabelText('显示名称'), { key: 'Enter', ctrlKey: true })
  await waitFor(() => expect(created).toHaveLength(1))
  expect(created[0]).toEqual(
    expect.objectContaining({
      provider: 'github',
      displayName: '快捷键提交',
      loginName: 'dev@example.test',
      password: generated,
    }),
  )
})

it('opens or focuses search matches on Enter, copies account notes, and refocuses password after unlock failure', async () => {
  const first = {
    ...item,
    id: 'one',
    displayName: '工作邮箱',
    hasPassword: true,
    note: '内部财务报销入口',
    createdAt: item.updatedAt,
  }
  const second = {
    ...item,
    id: 'two',
    displayName: '备用邮箱',
    note: '内部团队通知',
    createdAt: item.updatedAt,
  }
  const version = {
    id: 'pw-v1',
    revision: 1,
    kind: 'password',
    change: 'added',
    isCurrent: true,
    changedAt: item.updatedAt,
  }
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
  let unlocked = false
  vi.stubGlobal('fetch', async (path: string, init?: RequestInit) => {
    if (path.endsWith('/me')) return ok(user)
    if (path.endsWith('/one')) return ok(first)
    if (path.includes('/history')) return ok({ items: [version], totalCount: 1, pageSize: 8 })
    if (path.endsWith('/unlock')) {
      const { password } = JSON.parse(String(init?.body))
      if (password !== 'right-pass') {
        return Response.json(
          { succeed: false, code: 'INVALID_CREDENTIALS', message: '本站登录密码错误' },
          { status: 403 },
        )
      }
      unlocked = true
      return ok({ expiresAt: new Date(Date.now() + 300_000).toISOString() })
    }
    if (path.endsWith('/pw-v1/reveal')) {
      return unlocked
        ? ok({ kind: 'password', value: 'revealed-secret' })
        : Response.json(
            { succeed: false, code: 'VAULT_LOCKED', message: '请验证' },
            { status: 403 },
          )
    }
    return list([first, second])
  })
  const router = renderApp()
  await screen.findByText('工作邮箱')

  const search = screen.getByLabelText<HTMLInputElement>('搜索账号')
  fill('搜索账号', '内部')
  expect(screen.getByText('备注：内部财务报销入口')).toBeTruthy()
  expect(screen.getByText('备注：内部团队通知')).toBeTruthy()
  fireEvent.keyDown(search, { key: 'Enter' })
  expect(document.activeElement).toBe(screen.getByText('工作邮箱').closest('button'))

  fill('搜索账号', '报销')
  fireEvent.keyDown(search, { key: 'Enter' })
  await screen.findByRole('button', { name: '复制备注' })
  click('复制备注')
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('内部财务报销入口'))
  await screen.findByRole('button', { name: '已复制备注' })
  expect(screen.getByText('已复制备注', { selector: '[role="status"]' })).toBeTruthy()

  click('查看密码 · 第 1 版')
  await screen.findByLabelText('本站登录密码')
  fill('本站登录密码', 'wrong-pass')
  click('验证并查看')
  await screen.findByText('本站登录密码错误')
  expect(document.activeElement).toBe(screen.getByLabelText('本站登录密码'))

  fill('本站登录密码', 'right-pass')
  click('验证并查看')
  await screen.findByText('revealed-secret')
  const unlockPills = screen.getAllByLabelText(/凭据库已解锁，剩余/)
  expect(unlockPills.length).toBeGreaterThan(0)
  for (const pill of unlockPills) {
    expect(pill.getAttribute('role')).toBeNull()
  }
  click('立即隐藏')
  fireEvent.click(screen.getAllByRole('button', { name: '关闭' })[0])

  fireEvent.click(screen.getByRole('radio', { name: '表格' }))
  fireEvent.click(within(screen.getByRole('table')).getByText(first.maskedLoginName))
  await screen.findByRole('button', { name: '复制备注' })
  await act(() => router.navigate('/accounts/ssh'))
  await waitFor(() => expect(screen.queryByRole('button', { name: '复制备注' })).toBeNull())
  expect(screen.getByLabelText<HTMLInputElement>('搜索账号').placeholder).toBe(
    '搜索名称、SSH 指纹或备注',
  )
})

it('clears and refocuses password on invalid credentials and returns from an expired 2FA flow', async () => {
  let loginCalls = 0
  vi.stubGlobal('fetch', async (path: string) => {
    if (path.endsWith('/me')) return denied()
    if (path.endsWith('/login')) {
      loginCalls++
      if (loginCalls === 1) {
        return Response.json(
          { succeed: false, code: 'INVALID_CREDENTIALS', message: '邮箱或密码错误' },
          { status: 401 },
        )
      }
      return Response.json(
        { succeed: true, data: { challengeId: 'expired-challenge' } },
        { status: 202 },
      )
    }
    if (path.endsWith('/login/totp')) {
      return Response.json(
        { succeed: false, code: 'TOTP_FLOW_INVALID', message: '两步验证已过期，请重新登录' },
        { status: 409 },
      )
    }
    return list([])
  })
  renderApp()
  await screen.findByRole('heading', { name: '欢迎回来' })
  fill('邮箱', user.email)
  fill('密码', 'wrong-pass')
  click('登录')

  await screen.findByText('邮箱或密码错误')
  expect(screen.getByLabelText<HTMLInputElement>('邮箱').value).toBe(user.email)
  expect(screen.getByLabelText<HTMLInputElement>('密码').value).toBe('')
  expect(document.activeElement).toBe(screen.getByLabelText('密码'))

  fill('密码', 'right-pass')
  click('登录')
  await screen.findByRole('heading', { name: '两步验证' })
  fill('动态验证码', '123456')
  click('验证并登录')

  await screen.findByRole('heading', { name: '欢迎回来' })
  expect(screen.getByText('两步验证已过期，请重新登录')).toBeTruthy()
  expect(screen.getByLabelText<HTMLInputElement>('邮箱').value).toBe(user.email)
  expect(screen.getByLabelText<HTMLInputElement>('密码').value).toBe('')
  expect(document.activeElement).toBe(screen.getByLabelText('密码'))
})
