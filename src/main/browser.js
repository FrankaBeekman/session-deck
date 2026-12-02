import { WebContentsView, session as electronSession } from 'electron'
import { createHash } from 'crypto'
import { addressUrl, cleanBounds, fit, isLocalUrl, MAX_TABS, mayLoad, ownCertificate } from './browser-core.js'
import { isHttpUrl } from './urls.js'

/**
 * A browser per session, beside its terminal: tabs of native views laid over
 * the window. A view has no preload and no Node, so a page can reach nothing of
 * the deck. At most one is on screen — the active tab of the focused session.
 */
const browsers = new Map() // uid -> { uid, projectKey, domain, start, tabs, active, width, pane }
const prepared = new Set() // partitions whose permissions are set
let win = null
let send = () => {}
let nextId = 1

const WIDTHS = new Set([0, 390, 768, 1280])

export function setBrowserWindow(window, sender) {
  win = window
  send = sender
  // Reloading the deck's page forgets which browser it was showing.
  window.webContents.on('did-start-navigation', (e) => e.isMainFrame && !e.isSameDocument && hideAll())
  window.on('closed', () => {
    closeAll()
    win = null
  })
}

/**
 * Logins to sites on this machine are kept per project. Everything else (the
 * ticket tracker, the repository host) is one login for all projects. Both are
 * apart from the deck's own storage.
 */
function partitionFor(projectKey, local) {
  const key = local ? createHash('sha1').update(String(projectKey)).digest('hex').slice(0, 16) : 'shared'
  const name = `persist:browser-${key}`
  if (!prepared.has(name)) {
    prepared.add(name)
    const s = electronSession.fromPartition(name)
    // Camera, location, notifications, opening other apps: a test page needs none.
    s.setPermissionRequestHandler((_wc, _permission, done) => done(false))
    s.setPermissionCheckHandler(() => false)
    s.setUserAgent(s.getUserAgent().replace(/\s(?:Electron|session-deck|Session ?Deck[^/]*)\/\S+/gi, ''))
  }
  return name
}

const urlOf = (tab) => {
  const url = tab.error?.url ?? tab.view.webContents.getURL()
  return url === 'about:blank' ? '' : url
}
const activeTab = (b) => b.tabs.find((t) => t.id === b.active) ?? null

function state(b) {
  const tab = activeTab(b)
  const wc = tab?.view.webContents
  return {
    uid: b.uid,
    tabs: b.tabs.map((t) => ({ id: t.id, title: t.view.webContents.getTitle(), url: urlOf(t), loading: t.view.webContents.isLoading() })),
    active: b.active,
    max: MAX_TABS,
    url: tab ? urlOf(tab) : '',
    loading: wc?.isLoading() ?? false,
    canBack: wc?.navigationHistory.canGoBack() ?? false,
    canForward: wc?.navigationHistory.canGoForward() ?? false,
    width: b.width,
    scale: tab?.scale ?? 1,
    error: tab?.error ?? null
  }
}

const report = (b) => browsers.get(b.uid) === b && send('deck:browser', state(b))

function load(tab, url) {
  if (!mayLoad(url)) return
  tab.error = null
  // Failures are reported by did-fail-load.
  tab.view.webContents.loadURL(url).catch(() => {})
}

function addTab(b, url, { at = b.tabs.length, activate = true } = {}) {
  if (b.tabs.length >= MAX_TABS) return null
  const local = isLocalUrl(url)
  const view = new WebContentsView({
    webPreferences: { partition: partitionFor(b.projectKey, local), sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false }
  })
  const tab = { id: nextId++, view, local, scale: 1, error: null }
  b.tabs.splice(at, 0, tab)
  view.setBackgroundColor('#ffffff')
  view.setVisible(false)
  win.contentView.addChildView(view)
  listen(b, tab)
  load(tab, url)
  if (activate || !b.active) activateTab(b, tab.id)
  else report(b)
  return tab
}

function listen(b, tab) {
  const wc = tab.view.webContents
  const guard = (e) => !mayLoad(e.url) && e.preventDefault()
  wc.on('will-navigate', guard)
  wc.on('will-redirect', guard)
  wc.setWindowOpenHandler(({ url, disposition }) => {
    if (isHttpUrl(url)) addTab(b, url, { at: b.tabs.indexOf(tab) + 1, activate: disposition !== 'background-tab' })
    return { action: 'deny' }
  })
  wc.on('certificate-error', (e, target, _error, _cert, done) => {
    e.preventDefault()
    done(ownCertificate(target, b.domain))
  })
  // "Leave site?" would block the pane with no dialog to answer it in.
  wc.on('will-prevent-unload', (e) => e.preventDefault())
  wc.on('before-input-event', (e, input) => onKey(b, e, input))
  wc.on('did-start-navigation', (e) => {
    if (e.isMainFrame && !e.isSameDocument) tab.error = null
  })
  const failed = (url, message) => {
    tab.error = { url, message }
    place(b)
    report(b)
  }
  wc.on('did-fail-load', (_e, code, description, target, isMainFrame) => {
    if (isMainFrame && code !== -3) failed(target, description || `error ${code}`) // -3: replaced by another navigation
  })
  wc.on('render-process-gone', () => b.tabs.includes(tab) && failed(wc.getURL(), 'the page crashed'))
  for (const event of ['did-start-loading', 'did-stop-loading', 'did-navigate', 'did-navigate-in-page', 'page-title-updated']) {
    wc.on(event, () => {
      if (!b.tabs.includes(tab)) return
      place(b)
      report(b)
    })
  }
}

/** Without this, Cmd+R reloads the deck and Cmd+W closes its window. */
function onKey(b, e, input) {
  if (input.type !== 'keyDown' || input.alt) return
  const key = input.key.toLowerCase()
  if (key === 'tab' && input.control) {
    e.preventDefault()
    const i = b.tabs.findIndex((t) => t.id === b.active) + (input.shift ? -1 : 1)
    activateTab(b, b.tabs.at(i % b.tabs.length).id, true)
    return
  }
  if (!(process.platform === 'darwin' ? input.meta : input.control)) return
  const action = { r: input.shift ? 'hard-reload' : 'reload', '[': 'back', ']': 'forward', t: 'new-tab', l: 'address' }[key]
  if (key === 'w') {
    e.preventDefault()
    closeTab(b.uid, b.active)
  } else if (action) {
    e.preventDefault()
    act(b.uid, action)
  }
}

function askAddress(uid) {
  win?.webContents.focus()
  send('deck:browser-address', uid)
}

function activateTab(b, id, focus = false) {
  if (!b.tabs.some((t) => t.id === id)) return
  b.active = id
  place(b)
  if (focus && b.pane) activeTab(b).view.webContents.focus()
  report(b)
}

/** The active tab is on screen when the pane is, unless there is an error to read underneath. */
function place(b) {
  for (const tab of b.tabs) {
    const visible = Boolean(b.pane) && tab.id === b.active && !tab.error
    if (visible) {
      const { bounds, scale } = fit(b.pane, b.width)
      const wc = tab.view.webContents
      tab.view.setBounds(bounds)
      if (scale !== tab.scale && scale === 1) wc.disableDeviceEmulation()
      tab.scale = scale
      if (scale !== 1) {
        const size = { width: b.width, height: Math.round(bounds.height / scale) }
        wc.enableDeviceEmulation({
          screenPosition: 'desktop', screenSize: size, viewSize: size, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: 0, scale
        })
      }
    }
    tab.view.setVisible(visible)
  }
}

function ensure(target) {
  let b = browsers.get(target.uid)
  if (!b) {
    b = { uid: target.uid, projectKey: target.projectKey, domain: target.domain, start: target.url, tabs: [], active: null, width: 0, pane: null }
    browsers.set(target.uid, b)
  }
  return b
}

/** Show a session's browser, made on first use. */
export function show(target, bounds) {
  if (!win) return null
  const pane = cleanBounds(bounds)
  for (const other of browsers.values()) {
    if (other.uid === target.uid || !other.pane) continue
    other.pane = null
    place(other)
  }
  const b = ensure(target)
  b.pane = pane
  if (!b.tabs.length) addTab(b, b.start)
  place(b)
  return state(b)
}

export function hide(uid) {
  const b = browsers.get(uid)
  if (!b) return
  const focused = b.tabs.some((t) => t.view.webContents.isFocused())
  b.pane = null
  place(b)
  // A hidden view would keep taking the keys.
  if (focused) win?.webContents.focus()
}

function hideAll() {
  for (const uid of browsers.keys()) hide(uid)
}

/** Open a link in a session's browser: the tab that has it already, else a new one. */
export function openPage(target, url) {
  if (!win || !isHttpUrl(url)) return false
  const b = ensure(target)
  const same = b.tabs.find((t) => urlOf(t) === new URL(url).href)
  if (same) {
    if (same.error) load(same, url)
    activateTab(b, same.id)
    return true
  }
  return Boolean(addTab(b, url))
}

/** Returns false for an address that isn't one. */
export function go(uid, address) {
  const b = browsers.get(uid)
  const url = addressUrl(address)
  if (!b || !url) return false
  const tab = activeTab(b)
  // A view's logins are fixed when it is made, so crossing over takes a new one.
  if (!tab || tab.local !== isLocalUrl(url)) {
    const at = tab ? b.tabs.indexOf(tab) : 0
    if (tab) removeTab(b, tab)
    addTab(b, url, { at })
  } else load(tab, url)
  return true
}

export function act(uid, action) {
  const b = browsers.get(uid)
  if (!b) return
  if (action === 'new-tab') {
    if (addTab(b, 'about:blank')) askAddress(uid)
    return
  }
  if (action === 'address') return askAddress(uid)
  const tab = activeTab(b)
  if (!tab) return
  const wc = tab.view.webContents
  if (action === 'back') wc.navigationHistory.goBack()
  else if (action === 'forward') wc.navigationHistory.goForward()
  else if (action === 'stop') wc.stop()
  else if (action === 'devtools') wc.isDevToolsOpened() ? wc.closeDevTools() : wc.openDevTools({ mode: 'detach' })
  else if (action === 'reload' || action === 'hard-reload') {
    if (tab.error) load(tab, tab.error.url)
    else if (action === 'reload') wc.reload()
    else wc.reloadIgnoringCache()
  }
}

export function selectTab(uid, id) {
  const b = browsers.get(uid)
  if (b) activateTab(b, id)
}

/** Closing the last tab leaves an empty one, as the pane itself has its own close. */
export function closeTab(uid, id) {
  const b = browsers.get(uid)
  const tab = b?.tabs.find((t) => t.id === id)
  if (!tab) return
  const focused = tab.view.webContents.isFocused()
  const i = b.tabs.indexOf(tab)
  removeTab(b, tab)
  if (!b.tabs.length) addTab(b, 'about:blank')
  else if (b.active === id) activateTab(b, b.tabs[Math.min(i, b.tabs.length - 1)].id, focused)
  else report(b)
}

export function setWidth(uid, width) {
  const b = browsers.get(uid)
  if (!b || !WIDTHS.has(width)) return
  b.width = width
  place(b)
  report(b)
}

export function currentUrl(uid) {
  const b = browsers.get(uid)
  const tab = b && activeTab(b)
  const url = tab && urlOf(tab)
  return isHttpUrl(url) ? url : null
}

function removeTab(b, tab) {
  b.tabs = b.tabs.filter((t) => t !== tab)
  if (win && !win.isDestroyed()) win.contentView.removeChildView(tab.view)
  if (!tab.view.webContents.isDestroyed()) tab.view.webContents.close()
}

function destroy(b) {
  browsers.delete(b.uid)
  for (const tab of [...b.tabs]) removeTab(b, tab)
}

/** A browser goes when its session does. */
export function keepOnly(uids) {
  for (const b of [...browsers.values()]) if (!uids.has(b.uid)) destroy(b)
}

/**
 * Cookies and storage are written to disk lazily; what a page set just before
 * quitting could otherwise be lost. Bounded, so quitting never hangs on it.
 */
export function flush(timeout = 2000) {
  const writes = [...prepared].map((name) => {
    const s = electronSession.fromPartition(name)
    s.flushStorageData()
    return s.cookies.flushStore().catch(() => {})
  })
  return Promise.race([Promise.all(writes), new Promise((done) => setTimeout(done, timeout))])
}

export function closeAll() {
  for (const b of [...browsers.values()]) destroy(b)
}
