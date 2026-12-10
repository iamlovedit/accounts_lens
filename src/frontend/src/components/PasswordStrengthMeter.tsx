import { Form, type FormInstance } from 'antd'
import { evaluatePasswordStrength } from '@/lib/security/password'

const SEGMENTS = [1, 2, 3, 4] as const

export function PasswordStrengthMeter({ password }: { password?: string }) {
  const { score, label, tone } = evaluatePasswordStrength(password ?? '')
  if (!score) return null
  return (
    <div className="password-strength" role="status" aria-live="polite">
      <div className="password-strength-bars" aria-hidden>
        {SEGMENTS.map((step) => (
          <span
            key={step}
            className={'password-strength-bar' + (step <= score ? ` active tone-${tone}` : '')}
          />
        ))}
      </div>
      <span className={`password-strength-label tone-${tone}`}>密码强度：{label}</span>
    </div>
  )
}

export function FormPasswordStrength({ form, name }: { form: FormInstance; name: string }) {
  const password = Form.useWatch<string | undefined>(name, form)
  return <PasswordStrengthMeter password={password} />
}
