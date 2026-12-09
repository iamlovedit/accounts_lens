import { expect, it } from 'vitest'
import {
  formatDate,
  formatDateTime,
  formatRelativeTime,
  splitDateTime,
} from '@/lib/format/datetime'

it('formats valid dates consistently and handles invalid strings safely', () => {
  const sample = '2026-12-09T08:05:09Z'
  const parts = splitDateTime(sample)
  expect(parts.day).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  expect(parts.clock).toMatch(/^\d{2}:\d{2}:\d{2}$/)
  expect(formatDate(sample)).toBe(parts.day)
  expect(formatDateTime(sample)).toBe(`${parts.day} ${parts.clock}`)

  expect(splitDateTime('not-a-date')).toEqual({ day: '时间未知', clock: '' })
  expect(formatDate('not-a-date')).toBe('时间未知')
  expect(formatDateTime('not-a-date')).toBe('时间未知')
})

it('formats relative timestamps across ranges', () => {
  const now = Date.parse('2026-12-09T12:00:00Z')
  expect(formatRelativeTime('invalid', now)).toBe('时间未知')
  expect(formatRelativeTime('2026-12-09T11:59:30Z', now)).toBe('刚刚')
  expect(formatRelativeTime('2026-12-09T11:45:00Z', now)).toBe('15 分钟前')
  expect(formatRelativeTime('2026-12-09T09:00:00Z', now)).toBe('3 小时前')
  expect(formatRelativeTime('2026-12-07T12:00:00Z', now)).toBe('2 天前')
  expect(formatRelativeTime('2026-11-01T12:00:00Z', now)).toBe(
    formatDateTime('2026-11-01T12:00:00Z'),
  )
  expect(formatRelativeTime('2026-12-10T12:00:00Z', now)).toBe(
    formatDateTime('2026-12-10T12:00:00Z'),
  )
})
