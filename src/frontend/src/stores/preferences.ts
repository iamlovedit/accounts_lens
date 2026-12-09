import { create } from 'zustand'

export type AccountView = '卡片' | '表格'
export type AccountSort = 'recent' | 'name'

export const VIEW_STORAGE_KEY = 'accounts-lens.view'
export const SORT_STORAGE_KEY = 'accounts-lens.sort'

function readView(): AccountView {
  try {
    const raw = globalThis.localStorage?.getItem(VIEW_STORAGE_KEY)
    return raw === '表格' ? '表格' : '卡片'
  } catch {
    return '卡片'
  }
}

function readSort(): AccountSort {
  try {
    const raw = globalThis.localStorage?.getItem(SORT_STORAGE_KEY)
    return raw === 'name' ? 'name' : 'recent'
  } catch {
    return 'recent'
  }
}

function writeStorage(key: string, value: string) {
  try {
    globalThis.localStorage?.setItem(key, value)
  } catch {
    // Ignore storage errors in restricted environments.
  }
}

interface PreferencesState {
  view: AccountView
  sort: AccountSort
  setView: (view: AccountView) => void
  setSort: (sort: AccountSort) => void
  syncFromStorage: () => void
}

export const usePreferencesStore = create<PreferencesState>((set) => ({
  view: readView(),
  sort: readSort(),
  setView: (view) => {
    writeStorage(VIEW_STORAGE_KEY, view)
    set({ view })
  },
  setSort: (sort) => {
    writeStorage(SORT_STORAGE_KEY, sort)
    set({ sort })
  },
  syncFromStorage: () => set({ view: readView(), sort: readSort() }),
}))
