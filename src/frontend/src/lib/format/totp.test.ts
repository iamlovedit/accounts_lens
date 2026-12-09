import { expect, it } from 'vitest'
import { normalizeTotpInput, splitBase32Secret, splitTotpCode } from '@/lib/format/totp'

it('splits 6-digit and 8-digit TOTP codes into visual groups', () => {
  expect(splitTotpCode('001234')).toEqual(['001', '234'])
  expect(splitTotpCode('00234567')).toEqual(['0023', '4567'])
  expect(splitTotpCode('12345')).toEqual(['12345'])
})

it('splits Base32 secrets into 4-character groups', () => {
  expect(splitBase32Secret('JBSWY3DPEHPK3PXP')).toEqual(['JBSW', 'Y3DP', 'EHPK', '3PXP'])
  expect(splitBase32Secret('  ')).toEqual([])
})

it('strips whitespace and caps login TOTP input at 6 characters', () => {
  expect(normalizeTotpInput(' 012 345 ')).toBe('012345')
  expect(normalizeTotpInput('123 456 789')).toBe('123456')
})
