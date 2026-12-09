const LOWER = 'abcdefghijkmnopqrstuvwxyz'
const UPPER = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const DIGITS = '23456789'
const SYMBOLS = '!@#$%^&*-_=+?'
const ALL = LOWER + UPPER + DIGITS + SYMBOLS

function randomIndex(max: number): number {
  const limit = 256 - (256 % max)
  const buf = new Uint8Array(1)
  for (;;) {
    crypto.getRandomValues(buf)
    if (buf[0] < limit) return buf[0] % max
  }
}

export function generateStrongPassword(length = 20): string {
  const size = Math.max(12, Math.min(128, Math.floor(length)))
  const chars = [
    LOWER[randomIndex(LOWER.length)],
    UPPER[randomIndex(UPPER.length)],
    DIGITS[randomIndex(DIGITS.length)],
    SYMBOLS[randomIndex(SYMBOLS.length)],
  ]
  while (chars.length < size) {
    chars.push(ALL[randomIndex(ALL.length)])
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1)
    const tmp = chars[i]
    chars[i] = chars[j]
    chars[j] = tmp
  }
  return chars.join('')
}

export interface PasswordStrength {
  score: 0 | 1 | 2 | 3 | 4
  label: string
  tone: 'error' | 'warn' | 'info' | 'accent'
}

export function evaluatePasswordStrength(password: string): PasswordStrength {
  if (!password) return { score: 0, label: '', tone: 'error' }
  const classes = [
    /[a-z]/.test(password),
    /[A-Z]/.test(password),
    /[0-9]/.test(password),
    /[^a-zA-Z0-9]/.test(password),
  ].filter(Boolean).length

  if (password.length < 12) return { score: 1, label: '较弱（至少 12 位）', tone: 'error' }
  if (classes <= 1 || (password.length < 14 && classes === 2)) {
    return { score: 2, label: '一般（建议混合大小写、数字或符号）', tone: 'warn' }
  }
  if (password.length >= 16 && classes >= 3) {
    return { score: 4, label: '强', tone: 'accent' }
  }
  return { score: 3, label: '良好', tone: 'info' }
}
