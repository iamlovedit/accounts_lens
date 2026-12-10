import type { Ref } from 'react'
import { Form, Input, type InputRef } from 'antd'
import { normalizeTotpInput } from '@/lib/format/totp'

export function TotpCodeField({
  autoFocus = false,
  inputRef,
}: {
  autoFocus?: boolean
  inputRef?: Ref<InputRef>
}) {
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
        ref={inputRef}
        className="totp-input"
        autoFocus={autoFocus}
        autoComplete="one-time-code"
        inputMode="numeric"
        placeholder="000000"
      />
    </Form.Item>
  )
}
