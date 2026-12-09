export function splitTotpCode(code: string): string[] {
  if (code.length === 6) return [code.slice(0, 3), code.slice(3)]
  if (code.length === 8) return [code.slice(0, 4), code.slice(4)]
  return [code]
}

export function splitBase32Secret(secret: string): string[] {
  const clean = secret.replace(/\s+/g, '')
  if (!clean) return []
  const chunks: string[] = []
  for (let i = 0; i < clean.length; i += 4) {
    chunks.push(clean.slice(i, i + 4))
  }
  return chunks
}

export function normalizeTotpInput(value: string): string {
  return value.replace(/\s+/g, '').slice(0, 6)
}
