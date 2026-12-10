import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { Form, Input, type InputProps } from 'antd'
import { Icon } from '@/components/Brand'
import {
  manualSetup,
  parseSetup,
  readSetup,
  validSecret,
  type Setup,
} from '@/features/accounts/totpSetup'

type Props = Omit<InputProps, 'value' | 'onChange'> & {
  value?: Setup
  onChange?: (value?: Setup) => void
  report: (message: string) => void
}

type HintState = { kind: 'ok' | 'busy'; text: string } | null

function SetupInput({ value, onChange, report, ...props }: Props) {
  const sequence = useRef(0)
  const [hint, setHint] = useState<HintState>(null)
  useEffect(
    () => () => {
      sequence.current++
    },
    [],
  )

  async function paste(event: ClipboardEvent<HTMLInputElement>) {
    const image = Array.from(event.clipboardData.files).find((file) =>
      file.type.startsWith('image/'),
    )
    if (!image) {
      const text = event.clipboardData.getData('text/plain').trim()
      if (!/^otpauth:/i.test(text)) return
      event.preventDefault()
      sequence.current++
      const setup = parseSetup(text)
      report(setup ? '' : '无法识别此链接，请粘贴有效的 TOTP 设置链接或输入设置密钥')
      setHint(setup ? { kind: 'ok', text: '已识别设置链接' } : null)
      onChange?.(setup ?? undefined)
      return
    }
    event.preventDefault()
    const current = ++sequence.current
    setHint({ kind: 'busy', text: '正在识别二维码…' })
    report('请等待二维码识别完成')
    onChange?.(undefined)
    const setup = await readSetup(image).catch(() => null)
    if (sequence.current !== current) return
    report(setup ? '' : '未识别到支持的验证器二维码，请重新粘贴或输入设置密钥')
    setHint(setup ? { kind: 'ok', text: '已识别二维码' } : null)
    onChange?.(setup ?? undefined)
  }

  return (
    <>
      <Input.Password
        {...props}
        value={value?.secret ?? ''}
        autoComplete="new-password"
        placeholder="输入密钥，或粘贴二维码或链接"
        onPaste={paste}
        onChange={(event) => {
          sequence.current++
          report('')
          setHint(null)
          onChange?.(manualSetup(event.target.value))
        }}
      />
      <span role="status" className={hint ? `totp-setup-hint ${hint.kind}` : undefined}>
        {hint?.kind === 'ok' && <Icon name="check" />}
        {hint?.text ?? ''}
      </span>
    </>
  )
}

export function TotpField({ autoFocus = false }: { autoFocus?: boolean }) {
  const error = useRef('')
  return (
    <Form.Item
      label="2FA 设置密钥"
      name="totp"
      preserve={false}
      required
      extra="支持粘贴二维码图片或 otpauth:// 链接。请使用设置密钥，不能使用动态验证码。"
      rules={[
        {
          validator: async (_, value?: Setup) => {
            if (error.current) throw new Error(error.current)
            if (!value || !validSecret(value.secret))
              throw new Error('请输入完整的 Base32 设置密钥（至少 16 字节）')
          },
        },
      ]}
    >
      <SetupInput
        autoFocus={autoFocus}
        report={(message) => {
          error.current = message
        }}
      />
    </Form.Item>
  )
}
