import { useQuery } from '@tanstack/react-query'
import { accountPath } from '@/lib/api/accounts'
import { apiRequest } from '@/lib/api/request'
import { AppError } from '@/lib/api/app-error'
import type { User } from '@/lib/api/auth'

const path = '/api/v1/auth/passkeys'
export type Passkey = { id: string; name: string; createdAt: string; lastUsedAt?: string }
type Options<T> = { flowId: string; publicKey: T }

export function usePasskeysStatus() {
  const supported =
    typeof PublicKeyCredential !== 'undefined' &&
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === 'function' &&
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === 'function' &&
    typeof PublicKeyCredential.prototype.toJSON === 'function'
  const status = useQuery({
    queryKey: ['passkeys', 'status'],
    enabled: supported,
    retry: false,
    staleTime: 60000,
    meta: { errorPresentation: 'local' },
    queryFn: ({ signal }) =>
      apiRequest<{ enabled: boolean }>(path + '/status', {
        auth: 'public',
        cache: 'no-store',
        signal,
      }),
  })
  return { supported, status }
}

export function usePasskeysEnabled() {
  const { supported, status } = usePasskeysStatus()
  return supported && status.data?.enabled === true
}

async function select(operation: () => Promise<Credential | null>, signal: AbortSignal) {
  try {
    const credential = await operation()
    signal.throwIfAborted()
    if (credential instanceof PublicKeyCredential) return credential.toJSON()
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof DOMException && error.name === 'InvalidStateError')
      throw new AppError('business', '此通行密钥已绑定')
  }
  throw new AppError('business', '未完成通行密钥验证，请重试或使用密码')
}

async function getAssertion(
  { flowId, publicKey }: Options<PublicKeyCredentialRequestOptionsJSON>,
  signal: AbortSignal,
  conditional = false,
) {
  const credential = await select(
    () =>
      navigator.credentials.get({
        publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(publicKey),
        mediation: conditional ? 'conditional' : 'optional',
        signal,
      }),
    signal,
  )
  return { flowId, credential }
}

async function assert<T>(
  purpose: 'login' | 'unlock',
  signal: AbortSignal,
  conditional = false,
  selected?: () => void,
) {
  const base = path + '/' + purpose
  const options = {
    method: 'POST',
    auth: purpose === 'login' ? 'public' : 'required',
    cache: 'no-store',
    signal,
  } as const
  const challenge = await apiRequest<Options<PublicKeyCredentialRequestOptionsJSON>>(
    base + '/options',
    options,
  )
  const assertion = await getAssertion(challenge, signal, conditional)
  selected?.()
  return apiRequest<T>(base + '/finish', { ...options, json: assertion })
}
export const passkeyLogin = (signal: AbortSignal, conditional = false, selected?: () => void) =>
  assert<User>('login', signal, conditional, selected)
export const passkeyUnlock = (signal: AbortSignal) =>
  assert<{ expiresAt: string }>('unlock', signal)
export async function passkeyDeleteAccount(
  id: string,
  expectedRevision: number,
  signal: AbortSignal,
  selected: () => void,
) {
  const base = accountPath(id) + '/delete/passkey'
  const options = { method: 'POST', cache: 'no-store', signal } as const
  const challenge = await apiRequest<Options<PublicKeyCredentialRequestOptionsJSON>>(
    base + '/options',
    { ...options, json: { expectedRevision } },
  )
  const assertion = await getAssertion(challenge, signal)
  selected()
  await apiRequest(base + '/finish', { ...options, json: assertion, response: 'void' })
}
export const listPasskeys = (signal: AbortSignal) =>
  apiRequest<Passkey[]>(path, { signal, cache: 'no-store' })
export const renamePasskey = (id: string, name: string, signal: AbortSignal) =>
  apiRequest(path + '/' + id, {
    method: 'PATCH',
    cache: 'no-store',
    json: { name },
    signal,
    response: 'void',
  })
export const deletePasskey = (id: string, password: string, signal: AbortSignal) =>
  apiRequest(path + '/' + id + '/delete', {
    method: 'POST',
    cache: 'no-store',
    json: { password },
    signal,
    response: 'void',
  })
export async function registerPasskey(name: string, password: string, signal: AbortSignal) {
  const { flowId, publicKey } = await apiRequest<Options<PublicKeyCredentialCreationOptionsJSON>>(
    path + '/register/options',
    { method: 'POST', cache: 'no-store', json: { name, password }, signal },
  )
  const credential = await select(
    () =>
      navigator.credentials.create({
        publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(publicKey),
        signal,
      }),
    signal,
  )
  await apiRequest(path + '/register/finish', {
    method: 'POST',
    cache: 'no-store',
    json: { flowId, credential },
    signal,
    response: 'void',
  })
}
