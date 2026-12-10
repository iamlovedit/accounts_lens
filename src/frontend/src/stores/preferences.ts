import { create } from 'zustand'
import { readStorage, writeStorage } from '@/lib/storage'

export type AccountView = '卡片' | '表格'
export type AccountSort = 'recent' | 'name'

export const VIEW_STORAGE_KEY = 'accounts-lens.view'
export const SORT_STORAGE_KEY = 'accounts-lens.sort'

function readView(): AccountView {
  return readStorage(VIEW_STORAGE_KEY) === '表格' ? '表格' : '卡片'
}

function readSort(): AccountSort {
  return readStorage(SORT_STORAGE_KEY) === 'name' ? 'name' : 'recent'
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
