import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { App, Button, Progress, Spin, Tooltip } from 'antd'
import { Icon } from '@/components/Brand'
import { useTransientState } from '@/hooks/useTransientState'
import { copyVisibleText } from '@/lib/clipboard'
import { splitTotpCode } from '@/lib/format/totp'

export function TotpCode({
  code,
  expiresAt,
  periodSeconds,
  refresh,
}: {
  code: string
  expiresAt: number
  periodSeconds: number
  refresh: () => void
}) {
  const { message } = App.useApp()
  const display = useRef<HTMLElement>(null)
  const [seconds, setSeconds] = useState(() => Math.ceil((expiresAt - Date.now()) / 1000))
  const [copied, markCopied] = useTransientState<boolean>(1500)

  function showCopied() {
    if (!display.current) return
    markCopied(true)
  }

  const renew = useEffectEvent(refresh)

  useEffect(() => {
    let timer: number
    function tick() {
      const remaining = expiresAt - Date.now()
      if (remaining <= 0) {
        renew()
        return
      }
      setSeconds(Math.ceil(remaining / 1000))
      timer = window.setTimeout(tick, remaining % 1000 || 1000)
    }
    timer = window.setTimeout(tick, 0)
    return () => window.clearTimeout(timer)
  }, [expiresAt])

  async function copy() {
    if (Date.now() >= expiresAt) return
    const result = await copyVisibleText(code, display.current)
    if (Date.now() >= expiresAt) return
    if (result === 'copied') showCopied()
    else if (result === 'selected') void message.warning('已选中验证码，请手动复制')
    else void message.error('复制失败，请手动复制验证码')
  }

  if (seconds <= 0) return <Spin aria-label="正在刷新验证码" />
  const label = copied ? '已复制验证码' : '复制验证码'
  const color = seconds <= 5 ? 'var(--countdown-warning)' : 'var(--accent)'
  const groups = splitTotpCode(code)
  return (
    <div className="totp-row">
      <Tooltip title="点击复制验证码">
        <code className="totp-code" ref={display} aria-label={code} onClick={() => void copy()}>
          {groups.map((group, index) => (
            <span key={index} className="totp-code-group">
              {group}
            </span>
          ))}
        </code>
      </Tooltip>
      <Button
        type="text"
        size="large"
        aria-label={label}
        title={label}
        style={{ color: copied ? 'var(--accent)' : 'var(--muted)' }}
        icon={<Icon name={copied ? 'check' : 'copy'} />}
        onClick={() => void copy()}
      />
      <span className="sr" role="status">
        {copied ? label : ''}
      </span>
      <Progress
        type="circle"
        size={44}
        strokeWidth={8}
        strokeColor={color}
        railColor="var(--line)"
        percent={Math.min(100, (seconds / periodSeconds) * 100)}
        format={() => seconds}
        styles={{ root: { marginInlineStart: 'auto' }, indicator: { color, fontSize: 15 } }}
        aria-label="验证码剩余时间"
        aria-valuetext={`剩余 ${seconds} 秒`}
      />
    </div>
  )
}
