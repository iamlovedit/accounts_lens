import { apiRequest } from '@/lib/api/request'
import type {
  CredentialChange,
  CredentialKind,
  TotpAlgorithm,
  VaultAccountKind,
} from '@/generated/enums.generated'

export interface Account {
  id: string
  kind?: VaultAccountKind
  provider?: string
  displayName: string
  note?: string
  maskedLoginName?: string
  sshFingerprint?: string
  isStarred: boolean
  hasPassword: boolean
  hasTotp: boolean
  revision: number
  createdAt: string
  updatedAt: string
}
export interface SshKeyPair {
  publicKey: string
  privateKey: string
}
export interface WebsiteFields {
  provider: string
  loginName: string
  password?: string
  totp?: { secret: string; algorithm: TotpAlgorithm; digits: number; periodSeconds: number }
}
export type NewAccount = { displayName: string; note?: string } & (
  | (WebsiteFields & { kind?: typeof VaultAccountKind.Website })
  | { kind: typeof VaultAccountKind.SshKey; sshKey: SshKeyPair }
)
const path = '/api/v1/accounts'
export async function listAccounts(signal: AbortSignal) {
  const accounts = new Map<string, Account>()
  for (let page = 1; ; page++) {
    const result = await apiRequest<{ items: Account[]; hasNextPage: boolean }>(
      path + '?page=' + page + '&pageSize=100',
      { signal, cache: 'no-store' },
    )
    for (const item of result.items) accounts.set(item.id, item)
    if (!result.hasNextPage) return [...accounts.values()]
  }
}
export function getAccount(id: string, signal: AbortSignal) {
  return apiRequest<Account>(path + '/' + encodeURIComponent(id), { signal, cache: 'no-store' })
}
export function createAccount(json: NewAccount, key: string) {
  return apiRequest<{ id: string; revision: number }>(path, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Idempotency-Key': key },
    json,
  })
}

export interface AccountChanges {
  expectedRevision: number
  provider?: string
  displayName?: string
  note?: string
  loginName?: string
  isStarred?: boolean
  password?: { value: string | null }
  totp?: { value: NonNullable<WebsiteFields['totp']> | null }
  sshKey?: SshKeyPair
}
export interface Version {
  id: string
  kind: CredentialKind
  change: CredentialChange
  revision: number
  changedAt: string
  changedByUserId: string
  isCurrent: boolean
}
export interface Credential {
  kind: CredentialKind
  value?: string
  totp?: WebsiteFields['totp']
}
export function accountPath(id: string) {
  return path + '/' + encodeURIComponent(id)
}
export function updateAccount(id: string, json: AccountChanges, key: string) {
  return apiRequest<{ id: string; revision: number }>(accountPath(id), {
    method: 'PATCH',
    cache: 'no-store',
    json,
    headers: { 'Idempotency-Key': key },
  })
}
export function deleteAccount(id: string, expectedRevision: number, currentPassword: string) {
  return apiRequest(accountPath(id), {
    method: 'DELETE',
    json: { expectedRevision, currentPassword },
    cache: 'no-store',
    response: 'void',
  })
}
export function history(
  id: string,
  page: number,
  currentOnly: boolean,
  signal: AbortSignal,
  kind?: CredentialKind,
) {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: '8',
    currentOnly: String(currentOnly),
  })
  if (kind) params.set('kind', kind)
  return apiRequest<{ items: Version[]; totalCount: number; pageSize: number }>(
    accountPath(id) + '/history?' + params,
    { signal, cache: 'no-store' },
  )
}
export function unlock(password: string, signal: AbortSignal) {
  return apiRequest<{ expiresAt?: string }>(path + '/unlock', {
    method: 'POST',
    json: { password },
    signal,
    cache: 'no-store',
    response: 'optional',
  })
}
export function reveal(id: string, version: string, signal: AbortSignal) {
  return apiRequest<Credential>(
    accountPath(id) + '/credentials/' + encodeURIComponent(version) + '/reveal',
    { method: 'POST', signal, cache: 'no-store' },
  )
}
export function getSshPublicKey(id: string, version: string, signal: AbortSignal) {
  return apiRequest<Credential>(
    accountPath(id) + '/credentials/' + encodeURIComponent(version) + '/ssh-public-key',
    { signal, cache: 'no-store' },
  )
}
export function getTotpCode(id: string, signal: AbortSignal) {
  return apiRequest<{ code: string; expiresAt: string; periodSeconds: number }>(
    accountPath(id) + '/totp/code',
    {
      method: 'POST',
      signal,
      cache: 'no-store',
    },
  )
}
export function purge(id: string, version: string, key: string, signal: AbortSignal) {
  return apiRequest(accountPath(id) + '/history/' + encodeURIComponent(version), {
    method: 'DELETE',
    cache: 'no-store',
    signal,
    headers: { 'Idempotency-Key': key },
    response: 'void',
  })
}
