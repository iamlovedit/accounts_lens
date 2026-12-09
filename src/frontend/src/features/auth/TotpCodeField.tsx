import { Form, Input } from 'antd'
import { normalizeTotpInput } from '@/lib/format/totp'

export function TotpCodeField({ autoFocus = false }: { autoFocus?: boolean }) {
  return (
    <Form.Item
      name="code"
      label="动态验证码"
      normalize={(value: unknown) =>
        typeof value === 'string' ? normalizeTotpInput(value) : value
      }
      rules={[{ required: true, pattern: /^[0-9]{6}$/, message: '请输入六位动态验证码' }]}
    >
      <Input
        className="totp-input"
        autoFocus={autoFocus}
        autoComplete="one-time-code"
        inputMode="numeric"
        placeholder="000000"
      />
    </Form.Item>
  )
}
