const dateFormatter = new Intl.DateTimeFormat('sv-SE', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

const timeFormatter = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

export function splitDateTime(value: string): { day: string; clock: string } {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return { day: '时间未知', clock: '' }
  return { day: dateFormatter.format(d), clock: timeFormatter.format(d) }
}

export function formatDate(value: string): string {
  return splitDateTime(value).day
}

export function formatDateTime(value: string): string {
  const { day, clock } = splitDateTime(value)
  return clock ? `${day} ${clock}` : day
}

export function formatRelativeTime(value: string, now = Date.now()): string {
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return '时间未知'
  const diffSeconds = Math.floor((now - ms) / 1000)
  if (diffSeconds < 0) return formatDateTime(value)
  if (diffSeconds < 60) return '刚刚'
  const diffMinutes = Math.floor(diffSeconds / 60)
  if (diffMinutes < 60) return `${diffMinutes} 分钟前`
  const diffHours = Math.floor(diffMinutes / 60)
  if (diffHours < 24) return `${diffHours} 小时前`
  const diffDays = Math.floor(diffHours / 24)
  if (diffDays < 7) return `${diffDays} 天前`
  return formatDateTime(value)
}
