import { createContext, useContext, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'

/** `openLink(uid, url, event)`: straight out, or through the menu when the session has a browser. */
export const OpenLink = createContext((_uid, url) => window.deck.openExternal(url))
export const useOpenLink = () => useContext(OpenLink)

const MENU = { inline: 230, block: 84 }

/** Where to open a link, asked at the link. */
export default function LinkMenu({ menu, onSession, onExternal, onClose }) {
  const ref = useRef(null)
  useEffect(() => {
    const before = document.activeElement
    ref.current?.querySelector('button')?.focus()
    return () => before?.focus?.()
  }, [])

  const onKeyDown = (e) => {
    const items = [...ref.current.querySelectorAll('button')]
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      items[(items.indexOf(document.activeElement) + 1) % items.length].focus()
    } else if (e.key === 'Tab') {
      e.preventDefault()
      onClose()
    }
  }
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - MENU.inline - 8))
  const top = menu.y + MENU.block + 8 > window.innerHeight ? Math.max(8, menu.y - MENU.block) : menu.y + 6

  return createPortal(
    <div className="linkmenuwrap" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="linkmenu" role="menu" aria-label="Open link" title={menu.url} style={{ insetInlineStart: left, insetBlockStart: top, inlineSize: MENU.inline }} onKeyDown={onKeyDown}>
        <button type="button" role="menuitem" onClick={onSession}>
          Open in session
        </button>
        <button type="button" role="menuitem" onClick={onExternal}>
          Open in default browser ↗
        </button>
      </div>
    </div>,
    document.body
  )
}
