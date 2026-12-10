// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { AccountsEmpty } from '@/features/accounts/AccountsEmpty'

afterEach(cleanup)

it('renders context-aware guidance and actions for search, starred, SSH, platform and fallback empty states', () => {
  const onClearSearch = vi.fn()
  const onShowAll = vi.fn()
  const onAdd = vi.fn()

  const { rerender } = render(
    <AccountsEmpty
      query="  aws  "
      isStarred={false}
      isSsh={false}
      onClearSearch={onClearSearch}
      onShowAll={onShowAll}
      onAdd={onAdd}
    />,
  )
  expect(screen.getByText('未找到与「aws」匹配的条目')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '清空搜索' }))
  expect(onClearSearch).toHaveBeenCalledTimes(1)

  rerender(
    <AccountsEmpty
      query=""
      isStarred
      isSsh={false}
      onClearSearch={onClearSearch}
      onShowAll={onShowAll}
      onAdd={onAdd}
    />,
  )
  expect(screen.getByText('还没有星标账号')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '查看全部账号' }))
  expect(onShowAll).toHaveBeenCalledTimes(1)

  rerender(
    <AccountsEmpty
      query=""
      isStarred={false}
      isSsh
      onClearSearch={onClearSearch}
      onShowAll={onShowAll}
      onAdd={onAdd}
    />,
  )
  expect(screen.getByText('还没有 SSH 密钥')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '添加 SSH 密钥' }))
  expect(onAdd).toHaveBeenCalledTimes(1)

  rerender(
    <AccountsEmpty
      query=""
      isStarred={false}
      isSsh={false}
      provider="google"
      onClearSearch={onClearSearch}
      onShowAll={onShowAll}
      onAdd={onAdd}
    />,
  )
  expect(screen.getByText('还没有 Google 账号')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '添加 Google 账号' }))
  expect(onAdd).toHaveBeenCalledTimes(2)

  rerender(
    <AccountsEmpty
      query=""
      isStarred={false}
      isSsh={false}
      onClearSearch={onClearSearch}
      onShowAll={onShowAll}
      onAdd={onAdd}
    />,
  )
  expect(screen.getByText('没有匹配的账号')).toBeTruthy()
})
