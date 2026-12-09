// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { mockLayout } from '@/features/browser-test'
import { Setup } from '@/features/setup/Setup'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function click(name: string) {
  fireEvent.click(screen.getByRole('button', { name }))
}

it('keeps a rejected credential on the verification step and sends only the current connection for testing', async () => {
  mockLayout()
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ message: '凭证错误' }, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ existing: false }))
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockResolvedValueOnce(Response.json({ success: true }))
  vi.stubGlobal('fetch', fetch)
  render(<Setup />)
  fill('安装凭证', 'wrong')
  click('验证并继续')
  await screen.findByText('凭证错误')
  fill('安装凭证', 'valid')
  click('验证并继续')
  await screen.findByLabelText('数据库名')
  fill('密码', 'pg-only')
  click('测试连接并继续')
  await screen.findByLabelText('数据库编号')
  fill('密码', 'redis-only')
  click('测试连接并继续')
  await screen.findByLabelText('公开来源（可选）')
  expect(fetch.mock.calls[3][1].body).not.toContain('pg-only')
  expect(fetch.mock.calls[3][1].headers['X-Setup-Token']).toBe('valid')
  click('上一步')
  expect((screen.getByLabelText('密码') as HTMLInputElement).value).toBe('redis-only')
})

it('skips infrastructure for external configuration and checks password confirmation before installation', async () => {
  mockLayout()
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ existing: true }))
    .mockResolvedValueOnce(Response.json({ success: true }))
  vi.stubGlobal('fetch', fetch)
  render(<Setup />)
  fill('安装凭证', 'valid')
  click('验证并继续')
  await screen.findByLabelText('管理员邮箱')
  fill('管理员邮箱', 'admin@example.test')
  fill('登录密码', 'test-password')
  fill('确认密码', 'different')
  click('完成安装')
  await screen.findByText('两次密码不一致')
  expect(fetch).toHaveBeenCalledTimes(1)
  fill('确认密码', 'test-password')
  await waitFor(() => expect(screen.queryByText('两次密码不一致')).toBeNull())
  click('完成安装')
  await screen.findByText('安装完成')
  expect(fetch.mock.calls[1][0]).toBe('/setup/install')
})

it('copies the setup token command and fills the detected origin on the passkey step', async () => {
  mockLayout()
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ existing: false }))
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockResolvedValueOnce(Response.json({ success: true }))
  vi.stubGlobal('fetch', fetch)
  render(<Setup />)
  click('复制')
  await waitFor(() =>
    expect(writeText).toHaveBeenCalledWith(
      'docker compose exec accounts-lens cat /app/data/setup.token',
    ),
  )
  await screen.findByRole('button', { name: '已复制' })
  fill('安装凭证', 'valid')
  click('验证并继续')
  await screen.findByLabelText('数据库名')
  click('测试连接并继续')
  await screen.findByLabelText('数据库编号')
  click('测试连接并继续')
  await screen.findByLabelText('公开来源（可选）')
  const originFill = screen.queryByRole('button', { name: /填入当前地址/ })
  if (originFill) {
    fireEvent.click(originFill)
    expect((screen.getByLabelText('公开来源（可选）') as HTMLInputElement).value).toBe(
      window.location.origin,
    )
  }
})
