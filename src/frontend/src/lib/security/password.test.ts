import { expect, it } from 'vitest'
import { evaluatePasswordStrength, generateStrongPassword } from '@/lib/security/password'

it('generates strong random passwords containing all four character classes', () => {
  const generated = generateStrongPassword()
  expect(generated).toHaveLength(20)
  expect(/[a-z]/.test(generated)).toBe(true)
  expect(/[A-Z]/.test(generated)).toBe(true)
  expect(/[0-9]/.test(generated)).toBe(true)
  expect(/[^a-zA-Z0-9]/.test(generated)).toBe(true)
  expect(generateStrongPassword(4)).toHaveLength(12)
  expect(generateStrongPassword(200)).toHaveLength(128)
})

it('evaluates password strength levels accurately', () => {
  expect(evaluatePasswordStrength('')).toEqual({ score: 0, label: '', tone: 'error' })
  expect(evaluatePasswordStrength('short123')).toMatchObject({ score: 1, tone: 'error' })
  expect(evaluatePasswordStrength('alllower1234')).toMatchObject({ score: 2, tone: 'warn' })
  expect(evaluatePasswordStrength('aaaaaaaaaaaa')).toMatchObject({ score: 2, tone: 'warn' })
  expect(evaluatePasswordStrength('GoodPass1234')).toMatchObject({ score: 3, tone: 'info' })
  expect(evaluatePasswordStrength('StrongPassphrase#2026')).toMatchObject({
    score: 4,
    tone: 'accent',
  })
})
