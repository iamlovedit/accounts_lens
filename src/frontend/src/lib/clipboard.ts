export type CopyResult = 'copied' | 'selected' | 'failed'

/**
 * Copies text that is already visible to the user (codes, revealed plaintext,
 * setup commands, or freshly generated passwords). Falls back to execCommand
 * on local HTTP origins where navigator.clipboard is unavailable.
 */
export async function copyVisibleText(
  text: string,
  selectElement?: HTMLElement | null,
): Promise<CopyResult> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return 'copied'
    } catch {
      // Clipboard API may be unavailable or denied on a non-HTTPS LAN origin.
    }
  }

  const selection = window.getSelection?.()
  if (selectElement && selection) {
    const range = document.createRange()
    range.selectNodeContents(selectElement)
    selection.removeAllRanges()
    selection.addRange(range)
    if (document.execCommand?.('copy')) {
      selection.removeAllRanges()
      return 'copied'
    }
    return 'selected'
  }

  if (typeof document !== 'undefined' && document.body && document.execCommand) {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    textarea.style.pointerEvents = 'none'
    document.body.appendChild(textarea)
    textarea.select()
    try {
      const ok = document.execCommand('copy')
      return ok ? 'copied' : 'failed'
    } finally {
      textarea.remove()
    }
  }

  return 'failed'
}
