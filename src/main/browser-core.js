import { isHttpUrl } from './urls.js'

/**
 * The session browser's rules, kept free of Electron so they can be exercised
 * directly.
 */

/** Hosts that live on this machine, where a missing scheme means http. */
const LOCAL = /^(localhost|127(\.\d{1,3}){3}|\[::1\]|.+\.(test|local|localhost))$/i

/** What was typed in the address bar as a URL to load, or null. */
export function addressUrl(input) {
  const text = String(input ?? '').trim()
  if (!text || /\s/.test(text)) return null
  // `localhost:3000` parses as a scheme, so only `//` counts as one.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return isHttpUrl(text) ? text : null
  // `javascript:…`, `data:…`: a colon that isn't a port.
  if (/^[^/?#]*:(?!\d{1,5}([/?#]|$))/.test(text) && !text.startsWith('[')) return null
  const host = text.match(/^(\[[^\]]+\]|[^/:?#]+)/)?.[1] ?? ''
  if (!host || !(LOCAL.test(host) || host.includes('.'))) return null
  const url = `${LOCAL.test(host) ? 'http' : 'https'}://${text}`
  return isHttpUrl(url) ? url : null
}

export const MAX_TABS = 20

/** On this machine: such a page's logins belong to one project. */
export function isLocalUrl(url) {
  try {
    return LOCAL.test(new URL(url).hostname)
  } catch {
    return false
  }
}

/** Pages may go anywhere on the web, and nowhere else. */
export const mayLoad = (url) => url === 'about:blank' || isHttpUrl(url)

/**
 * Local signs its own certificates. They are accepted for the session's own
 * site only; any other host has to be as valid as in a normal browser.
 */
export function ownCertificate(url, domain) {
  if (!domain) return false
  try {
    const { protocol, hostname } = new URL(url)
    return protocol === 'https:' && hostname === String(domain).toLowerCase()
  } catch {
    return false
  }
}

/** Where a session's browser starts: its newest test page, else its site. */
export function startUrl({ pages = [], sessionId, domain }) {
  const own = pages.filter((p) => p.sessionId === sessionId && isHttpUrl(p.url))
  const newest = own.reduce((a, b) => (!a || b.at > a.at ? b : a), null)
  return newest?.url ?? (domain ? `http://${domain}/` : 'about:blank')
}

const MIN_PX = 40

/** The renderer's rectangle, made safe to hand to a native view. */
export function cleanBounds(raw) {
  const n = (v) => (Number.isFinite(v) ? Math.max(0, Math.min(20_000, Math.round(v))) : 0)
  const b = { x: n(raw?.x), y: n(raw?.y), width: n(raw?.width), height: n(raw?.height) }
  return b.width >= MIN_PX && b.height >= MIN_PX ? b : null
}

/**
 * A preset width in a pane of another size: narrower ones are centred, wider
 * ones are laid out at full width and scaled down to fit.
 */
export function fit(bounds, preset) {
  if (!preset) return { bounds, scale: 1 }
  if (preset > bounds.width) return { bounds, scale: bounds.width / preset }
  return { bounds: { ...bounds, x: bounds.x + Math.floor((bounds.width - preset) / 2), width: preset }, scale: 1 }
}
