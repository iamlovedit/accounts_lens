import { clearTransport } from '@/lib/api/transport'
import { apiRequest } from '@/lib/api/request'
import { AppError } from '@/lib/api/app-error'
import type { LoginMethod, UserRole } from '@/generated/enums.generated'

export interface User {
  id: string
  email: string
  displayName: string
  role: UserRole
}

export interface Profile extends User {
  createdAt: string
  recentLogins: { occurredAt: string; method?: LoginMethod; sourceNetwork?: string }[]
}

export interface ActiveSession {
  id: string
  createdAt: string
  expiresAt: string
  isCurrent: boolean
  method?: LoginMethod
  sourceNetwork?: string
  device?: string
  browser?: string
  lastActiveAt?: string
}

export function getProfile(signal: AbortSignal) {
  return apiRequest<Profile>('/api/v1/auth/profile', { signal, cache: 'no-store' })
}

export function listSessions(signal: AbortSignal) {
  return apiRequest<ActiveSession[]>('/api/v1/auth/sessions', { signal, cache: 'no-store' })
}

export function revokeSession(id: string) {
  return apiRequest('/api/v1/auth/sessions/revoke', {
    method: 'POST',
    json: { id },
    response: 'void',
  })
}

export function revokeOtherSessions() {
  return apiRequest<{ revokedCount: number }>('/api/v1/auth/sessions/revoke-others', {
    method: 'POST',
  })
}

export interface ChangePasswordRequest {
  currentPassword: string
  newPassword: string
  confirmNewPassword: string
}

export function changePassword(json: ChangePasswordRequest, signal: AbortSignal) {
  return apiRequest<{ revokedCount: number }>('/api/v1/auth/password', {
    method: 'POST',
    cache: 'no-store',
    json,
    signal,
  })
}

export async function restore(signal: AbortSignal) {
  try {
    return await apiRequest<User>('/api/v1/auth/me', { signal, auth: 'public', cache: 'no-store' })
  } catch (error) {
    if (error instanceof AppError && error.confirmedUnauthorized) return null
    throw error
  }
}
export type PasswordLoginResult = User | { challengeId: string }

export function login(json: { email: string; password: string }, signal: AbortSignal) {
  return apiRequest<PasswordLoginResult>('/api/v1/auth/login', {
    method: 'POST',
    auth: 'public',
    cache: 'no-store',
    json,
    signal,
  })
}

export function completeTotpLogin(challengeId: string, code: string, signal: AbortSignal) {
  return apiRequest<User>('/api/v1/auth/login/totp', {
    method: 'POST',
    auth: 'public',
    cache: 'no-store',
    json: { challengeId, code },
    signal,
  })
}

export interface LoginTotpStatus {
  enabled: boolean
}

export interface LoginTotpSetup {
  setupId: string
  secret: string
  otpauthUri: string
}

export function loginTotpStatus(signal: AbortSignal) {
  return apiRequest<LoginTotpStatus>('/api/v1/auth/totp', { cache: 'no-store', signal })
}

export function startLoginTotp(currentPassword: string, signal: AbortSignal) {
  return apiRequest<LoginTotpSetup>('/api/v1/auth/totp/setup', {
    method: 'POST',
    cache: 'no-store',
    json: { currentPassword },
    signal,
  })
}

export function enableLoginTotp(setupId: string, code: string, signal: AbortSignal) {
  return apiRequest<LoginTotpStatus>('/api/v1/auth/totp/enable', {
    method: 'POST',
    cache: 'no-store',
    json: { setupId, code },
    signal,
  })
}

export function disableLoginTotp(currentPassword: string, code: string, signal: AbortSignal) {
  return apiRequest<LoginTotpStatus>('/api/v1/auth/totp/disable', {
    method: 'POST',
    cache: 'no-store',
    json: { currentPassword, code },
    signal,
  })
}

export function logout() {
  return apiRequest('/api/v1/auth/logout', { method: 'POST', response: 'void' }).finally(
    clearTransport,
  )
}
