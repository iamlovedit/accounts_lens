import { expect, it } from 'vitest'
import { buildAccountChanges, extractMetadataPatch } from '@/features/accounts/accountPatch'
import { TotpAlgorithm, VaultAccountKind } from '@/generated/enums.generated'
import type { Account } from '@/lib/api/accounts'

const baseAccount: Account = {
  id: 'acc-1',
  kind: VaultAccountKind.Website,
  provider: 'google',
  displayName: '工作邮箱',
  note: '旧备注',
  maskedLoginName: 'a***@gmail.com',
  isStarred: false,
  hasPassword: true,
  hasTotp: false,
  revision: 4,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
}

it('extracts only modified trimmed metadata fields', () => {
  expect(
    extractMetadataPatch(baseAccount, {
      displayName: '  工作邮箱  ',
      provider: 'google',
      note: '  旧备注 ',
    }),
  ).toEqual({})

  expect(
    extractMetadataPatch(baseAccount, {
      displayName: ' 新名称 ',
      provider: 'github',
      note: '   ',
    }),
  ).toEqual({
    displayName: '新名称',
    provider: 'github',
    note: '',
  })
})

it('builds website and SSH credential patches according to edit modes', () => {
  const webPatch = buildAccountChanges(
    baseAccount,
    {
      displayName: '工作邮箱',
      provider: 'google',
      note: '旧备注',
      loginName: 'next@example.test',
      totp: { secret: 'A'.repeat(32), algorithm: TotpAlgorithm.Sha1, digits: 6, periodSeconds: 30 },
    },
    {
      isSsh: false,
      replaceSsh: false,
      loginMode: 'replace',
      passwordMode: 'remove',
      otpMode: 'replace',
    },
  )
  expect(webPatch).toEqual({
    expectedRevision: 4,
    loginName: 'next@example.test',
    password: { value: null },
    totp: {
      value: {
        secret: 'A'.repeat(32),
        algorithm: TotpAlgorithm.Sha1,
        digits: 6,
        periodSeconds: 30,
      },
    },
  })

  const sshAccount: Account = {
    ...baseAccount,
    kind: VaultAccountKind.SshKey,
    provider: undefined,
  }
  const sshPatch = buildAccountChanges(
    sshAccount,
    {
      displayName: '工作邮箱',
      note: '旧备注',
      sshKey: { publicKey: 'ssh-ed25519 AAA', privateKey: 'PRIVATE' },
    },
    {
      isSsh: true,
      replaceSsh: true,
      loginMode: 'keep',
      passwordMode: 'keep',
      otpMode: 'keep',
    },
  )
  expect(sshPatch).toEqual({
    expectedRevision: 4,
    sshKey: { publicKey: 'ssh-ed25519 AAA', privateKey: 'PRIVATE' },
  })
})
