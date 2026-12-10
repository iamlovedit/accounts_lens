import { useEffect, useRef } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { updateAccount, type Account } from '@/lib/api/accounts'
import { readStorage, removeStorage, writeStorage } from '@/lib/storage'

function legacyIds(key: string): string[] {
  try {
    const ids: unknown = JSON.parse(readStorage(key) ?? '[]')
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function useStars(userId: string, rows: Account[] | undefined) {
  const client = useQueryClient()
  const listKey = ['accounts', userId]
  const storageKey = 'accounts-lens.stars.' + userId
  const started = useRef(false)
  const refresh = () => client.invalidateQueries({ queryKey: listKey })
  const save = async (a: Account, isStarred: boolean) => {
    const updated = await updateAccount(
      a.id,
      { expectedRevision: a.revision, isStarred },
      crypto.randomUUID(),
    )
    return updated
  }
  const toggle = useMutation({
    mutationFn: (a: Account) => save(a, !a.isStarred),
    onMutate: async (a) => {
      const detailKey = ['account', a.id]
      await Promise.all([
        client.cancelQueries({ queryKey: listKey }),
        client.cancelQueries({ queryKey: detailKey }),
      ])
      const previousList = client.getQueryData<Account[]>(listKey)
      const previousDetail = client.getQueryData<Account>(detailKey)
      const nextStar = !a.isStarred
      client.setQueryData<Account[]>(listKey, (current) =>
        current?.map((item) => (item.id === a.id ? { ...item, isStarred: nextStar } : item)),
      )
      client.setQueryData<Account>(detailKey, (current) =>
        current ? { ...current, isStarred: nextStar } : current,
      )
      return { previousList, previousDetail, detailKey }
    },
    onSuccess: (result, a) => {
      const nextStar = !a.isStarred
      client.setQueryData<Account[]>(listKey, (current) =>
        current?.map((item) =>
          item.id === a.id ? { ...item, isStarred: nextStar, revision: result.revision } : item,
        ),
      )
      client.setQueryData<Account>(['account', a.id], (current) =>
        current ? { ...current, isStarred: nextStar, revision: result.revision } : current,
      )
    },
    onError: (_, __, context) => {
      if (!context) return
      if (context.previousList !== undefined) {
        client.setQueryData(listKey, context.previousList)
      }
      if (context.previousDetail !== undefined) {
        client.setQueryData(context.detailKey, context.previousDetail)
      }
    },
    onSettled: (_, __, a) => {
      void client.invalidateQueries({ queryKey: ['account', a.id] })
      return refresh()
    },
  })
  const migration = useMutation({
    meta: { errorPresentation: 'local' },
    mutationFn: async () => {
      const pending = new Set(legacyIds(storageKey))
      if (!pending.size) return
      for (const row of rows ?? []) {
        if (!pending.has(row.id)) continue
        if (!row.isStarred) {
          await save(row, true)
          await client.invalidateQueries({ queryKey: ['account', row.id] })
        }
        pending.delete(row.id)
        writeStorage(storageKey, JSON.stringify([...pending]))
      }
      removeStorage(storageKey)
    },
    onSettled: refresh,
  })
  const migrate = migration.mutate
  useEffect(() => {
    if (!rows || started.current) return
    started.current = true
    if (legacyIds(storageKey).length) migrate()
  }, [rows, storageKey, migrate])
  return { toggle, migration }
}
