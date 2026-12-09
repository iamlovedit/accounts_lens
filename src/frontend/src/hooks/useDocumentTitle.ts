import { useEffect } from 'react'

export const BRAND_NAME = '账号云'

export function useDocumentTitle(page?: string) {
  useEffect(() => {
    document.title = page ? `${page} · ${BRAND_NAME}` : BRAND_NAME
    return () => {
      document.title = BRAND_NAME
    }
  }, [page])
}
