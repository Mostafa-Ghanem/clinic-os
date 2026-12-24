// A dialog opened from a card menu or a plain button has no trigger of its own,
// so the keyboard's place is given back by hand once it has closed.
export function focusAfterClose(...selectors: readonly string[]): void {
  setTimeout(() => {
    for (const selector of selectors) {
      const found = document.querySelector<HTMLElement>(selector)
      if (found !== null && found.offsetParent !== null) {
        found.focus({ preventScroll: true })
        return
      }
    }
  }, 50)
}

// The card's menu or button, or on a phone its column's tab.
export function focusCard(appointmentId: string): void {
  const card = `[data-board-card="${appointmentId}"]`
  focusAfterClose(
    `${card} [aria-haspopup="menu"]`,
    `${card} button`,
    `${card} a`,
    '[data-board-tab][aria-pressed="true"]',
  )
}
