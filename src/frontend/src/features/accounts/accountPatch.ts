import type { Account, AccountChanges, SshKeyPair, WebsiteFields } from '@/lib/api/accounts'

export type CredentialMode = 'keep' | 'replace' | 'remove'

export type AccountFormValues = Partial<WebsiteFields> & {
  displayName: string
  note?: string
  sshKey?: SshKeyPair
}

export type MetadataPatch = Pick<AccountChanges, 'displayName' | 'provider' | 'note'>

export function extractMetadataPatch(account: Account, values: AccountFormValues): MetadataPatch {
  const patch: MetadataPatch = {}
  const displayName = values.displayName?.trim()
  if (displayName !== undefined && displayName !== account.displayName) {
    patch.displayName = displayName
  }
  if (values.provider !== account.provider) patch.provider = values.provider
  const note = values.note?.trim() ?? ''
  if (note !== (account.note ?? '')) patch.note = note
  return patch
}

export interface CredentialEditModes {
  isSsh: boolean
  replaceSsh: boolean
  loginMode: CredentialMode
  passwordMode: CredentialMode
  otpMode: CredentialMode
}

export function buildAccountChanges(
  account: Account,
  values: AccountFormValues,
  modes: CredentialEditModes,
): AccountChanges {
  const patch: AccountChanges = {
    expectedRevision: account.revision,
    ...extractMetadataPatch(account, values),
  }
  if (modes.isSsh) {
    if (modes.replaceSsh) patch.sshKey = values.sshKey
    return patch
  }
  if (modes.loginMode === 'replace' && values.loginName) patch.loginName = values.loginName
  if (modes.passwordMode !== 'keep') {
    patch.password = { value: modes.passwordMode === 'remove' ? null : values.password! }
  }
  if (modes.otpMode !== 'keep') {
    patch.totp = { value: modes.otpMode === 'remove' ? null : values.totp! }
  }
  return patch
}
