import { app, BrowserWindow, ipcMain, Notification, shell, Menu, nativeImage, dialog } from 'electron'
import { join } from 'path'
import { existsSync } from 'fs'
import { listProjects, getProject, projectForDirectory, tildify } from './local.js'
import { statSync } from 'fs'
import { registry } from './registry.js'
import { startHookServer, HOOK_LOG } from './hooks.js'
import { installBridgeCopy } from './bridge-copy.js'
import { IS_MAC, IS_WIN, isInside } from './platform.js'
import { listBackgrounds, chooseBackground, registerScheme, serveBackgrounds, urlFor, bundledDir } from './backgrounds.js'
import { reposForSession, fileDiff } from './git.js'
import { composerState, composerOutdated, findProjectRoot, git as gitRun } from './composer.js'
import { environmentsFor } from './composer-core.js'
import * as composerOps from './composer-update.js'
import { updater } from './updater.js'
import { media } from './media.js'
import { isHttpUrl } from './urls.js'
import * as browser from './browser.js'
import { startUrl } from './browser-core.js'
import { PAGE_MODES } from './session-settings.js'
import { setPageMode } from './launcher.js'

// Must run before `ready`, or the menu bar and About panel say "Electron".
app.setName('Session Deck')
// Windows shows toast notifications only for an app with an AppUserModelID,
// and it must match the installer's appId.
if (IS_WIN) app.setAppUserModelId('io.github.frankabeekman.session-deck')
// Must happen before `ready`: privileged schemes cannot be registered later.
registerScheme()

let win = null
const notified = new Set()
// Repositories the renderer has been shown: the only ones it may ask a diff for.
const shownRepos = new Set()

/** A window can be destroyed between an event firing and this running. */
function send(channel, payload) {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
  win.webContents.send(channel, payload)
}

/** In dev we run Electron's own binary, so the dock icon needs setting by hand. */
function applyDevIcon() {
  if (app.isPackaged || process.platform !== 'darwin') return
  const icon = join(__dirname, '../../build/icon.png')
  if (existsSync(icon)) app.dock.setIcon(nativeImage.createFromPath(icon))
}

/**
 * Electron's default menu is labelled "Electron" and omits Edit, so the focused
 * terminal has no copy/paste. This replaces it with a minimal correct one.
 */
function applyMenu() {
  const template = [
    {
      label: 'Session Deck',
      submenu: [
        { role: 'about', label: 'About Session Deck' },
        { label: 'Settings…', accelerator: 'CmdOrCtrl+,', click: () => send('deck:settings-open') },
        {
          label: 'Check for Updates…',
          click: () => {
            send('deck:update-open')
            updater.check()
          }
        },
        // hide / hideOthers / unhide exist only on macOS.
        ...(IS_MAC
          ? [{ type: 'separator' }, { role: 'hide', label: 'Hide Session Deck' }, { role: 'hideOthers' }, { role: 'unhide' }]
          : []),
        { type: 'separator' },
        { role: 'quit', label: IS_MAC ? 'Quit Session Deck' : 'Exit' }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        // Left in packaged builds on purpose: this is a developer tool, and the
        // console is how a problem on someone else's machine gets diagnosed.
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 720,
    show: false,
    title: 'Session Deck',
    // macOS: content runs under the traffic lights. Windows: a normal frame,
    // with the menu bar tucked away until Alt is pressed.
    ...(IS_MAC ? { titleBarStyle: 'hiddenInset' } : { autoHideMenuBar: true }),
    webPreferences: {
      // The preload is one bundled file that only uses contextBridge and
      // ipcRenderer, which is all a sandboxed preload may do.
      preload: join(__dirname, '../preload/index.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  // The deck is one page. Nothing in it opens a window or goes anywhere else —
  // links leave through deck:open-external — so both are refused outright. A
  // reload of the page itself stays allowed: Vite does that in development.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win?.webContents.getURL()) e.preventDefault()
  })
  win.webContents.once('did-finish-load', adoptSavedBackground)
  browser.setBrowserWindow(win, send)

  win.once('ready-to-show', () => win.show())

  // The now playing widget polls only while someone can see it.
  win.on('hide', () => media.setVisible(false))
  win.on('minimize', () => media.setVisible(false))
  win.on('show', () => media.setVisible(true))
  win.on('restore', () => media.setVisible(true))

  // Without this, `win` stays a live reference to a destroyed object and every
  // later send throws "Object has been destroyed".
  win.on('closed', () => {
    win = null
    media.setVisible(false)
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    win.loadFile(join(__dirname, '../renderer/index.html'))
  }
}

/**
 * One-off, for installs from before picked backgrounds were recorded in the
 * store: the chosen image lived only in the renderer's saved settings, and
 * would stop loading now that deckbg:// serves known images only. Main asks for
 * it once and never again, so this is not a way to add paths later.
 *
 * "Once" is per origin: `npm run dev` and the packaged app keep separate
 * settings, and a dev run must not use up the packaged app's turn. A read that
 * fails uses up nothing either; it is tried again on the next start.
 */
async function adoptSavedBackground() {
  const origin = app.isPackaged ? 'packaged' : 'dev'
  if (registry.backgroundsAdopted(origin)) return
  let path = null
  try {
    path = await win.webContents.executeJavaScript(
      `(() => { try { return JSON.parse(localStorage.getItem('deck.appearance') ?? '{}').background?.path ?? null } catch { return null } })()`
    )
  } catch {
    return
  }
  // Bundled images are served anyway; only a picked one needs recording.
  const picked = typeof path === 'string' && path && !isInside(bundledDir(), path) ? path : null
  // The page asked for the image before it was known; load it again.
  if (registry.adoptBackground(origin, picked) && win && !win.isDestroyed()) win.webContents.reload()
}

/**
 * Notify for every blocked session, per the v1 decision. If this turns noisy,
 * the first thing to cut is notifying for a session already visible on screen.
 */
function notifyBlocked(sessions) {
  for (const s of sessions) {
    if (s.status === 'needs-you' && !notified.has(s.id)) {
      notified.add(s.id)
      new Notification({
        title: s.name ?? s.project.name,
        body: s.question ?? 'Needs your input',
        silent: false
      }).show()
    }
    if (s.status !== 'needs-you') notified.delete(s.id)
  }
}

app.whenReady().then(() => {
  serveBackgrounds(() => registry.pickedBackgrounds())
  // Keep the globally installed MCP bridge (if any) in step with this app version.
  installBridgeCopy()
  // One-off: build the hours list from hook history that predates it.
  setTimeout(() => registry.backfillWorklog(HOOK_LOG), 1500)
  applyDevIcon()
  applyMenu()
  startHookServer(() => {
    dialog.showMessageBox({
      type: 'warning',
      title: 'Session Deck is already running',
      message: 'Another Session Deck has the status port.',
      detail:
        'This window can still launch and drive sessions, but status pills and ' +
        'notifications will go to the other instance. Both also save to the same ' +
        'store, so an older copy can overwrite what this one saves — ticket ' +
        'changes, summaries. Quit it, then reopen this one.',
      buttons: ['OK']
    })
  })
  createWindow()

  registry.on('change', (sessions) => {
    notifyBlocked(sessions)
    browser.keepOnly(new Set(sessions.filter((s) => s.status !== 'closed').map((s) => s.uid)))
    send('deck:sessions', sessions)
  })

  registry.on('data', (sessionId, chunk) => {
    send('deck:data', { sessionId, chunk })
  })

  updater.on('change', (state) => send('deck:update', state))
  updater.start()
  ipcMain.handle('deck:update-state', () => updater.state)
  ipcMain.handle('deck:update-check', () => updater.check())
  ipcMain.handle('deck:update-download', () => updater.download())
  ipcMain.handle('deck:update-install', () => updater.install())

  media.on('change', (state) => send('deck:media', state))
  ipcMain.handle('deck:media-state', () => media.state)
  ipcMain.on('deck:media-enabled', (_e, on) => media.setEnabled(on === true))
  ipcMain.on('deck:media-command', (_e, verb) => media.command(verb))
  ipcMain.on('deck:media-retry', () => media.retry())
  // Not through deck:open-external: this is the one non-http(s) URL the deck
  // opens, and it is fixed here rather than passed in.
  ipcMain.on('deck:open-automation-settings', () => {
    if (IS_MAC) shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Automation')
  })

  ipcMain.handle('deck:projects', () => listProjects())
  ipcMain.handle('deck:sessions', () => registry.serialize())
  ipcMain.handle('deck:pty-size', (_e, uid) => registry.ptySize(uid))
  ipcMain.on('deck:resize', (_e, { uid, cols, rows }) => registry.resize(uid, cols, rows))
  ipcMain.handle('deck:stop-process', (_e, { uid, pid }) => registry.stopProcess(uid, pid))
  ipcMain.handle('deck:focus-app', (_e, uid) => registry.focusApp(uid))
  ipcMain.on('deck:todo-add', (_e, { uid, text }) => registry.addTodo(uid, text, 'user'))
  ipcMain.on('deck:todo-toggle', (_e, { projectKey, todoId }) => registry.toggleTodo(projectKey, todoId))
  ipcMain.on('deck:todo-remove', (_e, { projectKey, todoId }) => registry.removeTodo(projectKey, todoId))
  ipcMain.handle('deck:backgrounds', () => {
    const { dir, images } = listBackgrounds()
    return { dir, images: images.map((i) => ({ ...i, url: urlFor(i.path) })) }
  })
  ipcMain.handle('deck:choose-background', async () => {
    const picked = await chooseBackground(win)
    if (picked) registry.rememberBackground(picked.path)
    return picked ? { ...picked, url: urlFor(picked.path) } : null
  })
  ipcMain.handle('deck:ticket-base', () => registry.ticketBase())
  ipcMain.handle('deck:set-ticket-base', (_e, url) => registry.setTicketBase(url))
  ipcMain.handle('deck:worklog-days', () => registry.worklogDays())
  ipcMain.handle('deck:worklog', (_e, day) => registry.worklogFor(day))
  // The session browser. The renderer names a session; what its browser may be,
  // and where it starts, is worked out here.
  let browserOn = false
  const browserTarget = (uid) => {
    const s = registry.resolve(uid)
    if (!browserOn || !s || s.status === 'closed') return null
    const projectKey = registry.projectKey(s.project)
    // Without a site, `domain` is the directory's path.
    const domain = s.project.id ? s.project.domain : null
    const url = startUrl({ pages: registry.store.testPages[projectKey], sessionId: s.id, domain })
    return { uid: s.deckId ?? s.id, projectKey, domain, url }
  }
  const openInSession = (uid, url) => {
    const target = browserTarget(uid)
    return Boolean(target) && browser.openPage(target, url)
  }
  ipcMain.handle('deck:browser-show', (_e, { uid, bounds }) => {
    const target = browserTarget(uid)
    return target && browser.show(target, bounds)
  })
  ipcMain.handle('deck:browser-open', (_e, { uid, url }) => openInSession(uid, url))
  // From Claude, through the MCP bridge. It opens the pane, never the session:
  // what you are looking at stays.
  registry.openPage = (id, url) => {
    if (!openInSession(id, url)) return false
    const s = registry.resolve(id)
    send('deck:browser-opened', s.deckId ?? s.id)
    return true
  }
  ipcMain.on('deck:browser-tab', (_e, { uid, id }) => browser.selectTab(uid, id))
  ipcMain.on('deck:browser-close-tab', (_e, { uid, id }) => browser.closeTab(uid, id))
  ipcMain.on('deck:browser-hide', (_e, uid) => browser.hide(uid))
  ipcMain.handle('deck:browser-go', (_e, { uid, address }) => browser.go(uid, address))
  ipcMain.on('deck:browser-act', (_e, { uid, action }) => browser.act(uid, action))
  ipcMain.on('deck:browser-width', (_e, { uid, width }) => browser.setWidth(uid, width))
  ipcMain.on('deck:browser-external', (_e, uid) => {
    const url = browser.currentUrl(uid)
    if (url) shell.openExternal(url)
  })
  ipcMain.on('deck:browser-enabled', (_e, { enabled, pages }) => {
    browserOn = enabled === true
    // Rules for the sessions started from now on.
    setPageMode(browserOn && PAGE_MODES.includes(pages) ? pages : 'any')
    if (!browserOn) browser.closeAll()
  })
  ipcMain.on('deck:tile-messages', (_e, enabled) => registry.setTileMessages(enabled === true))
  ipcMain.handle('deck:reply', (_e, uid) => registry.replyFor(uid))
  ipcMain.handle('deck:summary', (_e, uid) => registry.summaryFor(uid))
  ipcMain.handle('deck:summarize', (_e, uid) => registry.summarize(uid))
  ipcMain.handle('deck:set-ticket', (_e, { key, ticket }) => registry.setTicket(key, ticket))

  ipcMain.handle('deck:resume', (_e, sessionId) => registry.reopen(sessionId)?.id ?? null)
  ipcMain.on('deck:rename', (_e, { sessionId, name }) => registry.setName(sessionId, name, 'user'))

  ipcMain.handle('deck:choose-directory', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(win, {
      title: 'Start a session in a directory',
      buttonLabel: 'Start session here',
      properties: ['openDirectory', 'createDirectory']
    })
    return canceled ? null : (filePaths[0] ?? null)
  })

  ipcMain.handle('deck:launch-directory', (_e, dir) => {
    let ok = false
    try {
      ok = statSync(dir).isDirectory()
    } catch {}
    if (!ok) throw new Error(`Not a directory: ${dir}`)
    return registry.launchDirectory(dir).deckId
  })

  ipcMain.handle('deck:recent-directories', () =>
    registry.recentDirectories().map((dir) => {
      const project = projectForDirectory(dir)
      return { path: dir, display: tildify(dir), name: project.name, site: project.id ? project.name : null }
    })
  )

  ipcMain.handle('deck:conversations', () =>
    registry.conversations().map((c) => {
      const project = projectForDirectory(c.cwd)
      return { ...c, display: tildify(c.cwd), site: project.id ? project.name : null }
    })
  )

  ipcMain.handle('deck:resume-conversation', (_e, input) => {
    const s = registry.resumeConversation(input)
    return s.deckId ?? s.id
  })

  ipcMain.handle('deck:launch', (_e, projectId) => {
    const project = getProject(projectId)
    if (!project) throw new Error(`Unknown project: ${projectId}`)
    return registry.launch(project).id
  })

  ipcMain.handle('deck:git-repos', async (_e, sessionId) => {
    const s = registry.resolve(sessionId)
    if (!s) return []
    const repos = await reposForSession(s.cwd ?? s.project.path, s.touched ?? [])
    for (const repo of repos) shownRepos.add(repo.root)
    return repos
  })

  ipcMain.handle('deck:git-diff', (_e, { root, path, group }) =>
    shownRepos.has(root) ? fileDiff(root, path, { group }) : { text: '', truncated: false, error: 'Unknown repository' }
  )

  // Composer updates. The renderer names a session and a branch, never a path:
  // the project repo is worked out here, from the session.
  ipcMain.handle('deck:composer-state', async (_e, { uid, branch }) => {
    const ctx = registry.composerContext(uid)
    if (!ctx) return { ok: false, error: 'Session not found.' }
    const root = findProjectRoot(ctx.startDirs)
    const remote = root ? await composerOps.remoteOf(root) : null
    const state = await composerState({
      ...ctx,
      ticketKey: ctx.ticket,
      only: branch ? String(branch) : null,
      pending: root && remote ? await composerOps.pendingBranches({ root, remote }) : [],
      outdatedFor: (root, branch) => registry.outdatedFor(root, branch)
    })
    const settings = registry.workflowSettings()
    return {
      ...state,
      workflow: { id: ctx.workflow.id, name: ctx.workflow.name, source: ctx.workflow.source },
      workflows: settings.workflows.map((w) => ({ id: w.id, name: w.name })),
      defaultWorkflowId: settings.defaultId
    }
  })
  ipcMain.handle('deck:composer-outdated', async (_e, { uid, branch }) => {
    const ctx = registry.composerContext(uid)
    const root = ctx && findProjectRoot(ctx.startDirs)
    if (!root) return { ok: false, error: 'Project repository not found.' }
    const result = await composerOutdated({ root, branch, projectId: ctx.projectId })
    if (result.ok) registry.rememberOutdated(root, branch, result)
    return result
  })
  /**
   * Every write goes through here: the project repo comes from the session,
   * and the branch must be one of that project's environments. The renderer
   * cannot name a path, a remote, or any other branch.
   */
  const composerTarget = async (uid, branch) => {
    const ctx = registry.composerContext(uid)
    const root = ctx && findProjectRoot(ctx.startDirs)
    if (!root) throw new Error('Project repository not found.')
    const remote = await composerOps.remoteOf(root)
    if (!remote) throw new Error('The project repository has no remote to push to.')
    const current = (await gitRun(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim()
    // An environment of this project — or a branch with deck work still pending,
    // so switching branches never strands an unpushed commit.
    const envs = environmentsFor(ctx.workflow, current)
    const allowed =
      envs.some((e) => e.branch === branch) ||
      (await composerOps.pendingBranches({ root, remote })).includes(branch)
    if (!allowed) throw new Error(`${branch} is not one of this project's environments.`)
    return { ctx, root, remote, branch, env: envs.find((e) => e.branch === branch)?.label ?? branch }
  }
  composerOps.onOpChange((state) => send('deck:composer-op', state))
  ipcMain.handle('deck:composer-op', async (_e, { uid, branch }) => {
    const t = await composerTarget(uid, branch)
    return composerOps.opState(t)
  })
  ipcMain.handle('deck:composer-update', async (_e, { uid, branch, packages }) => {
    const t = await composerTarget(uid, branch)
    return composerOps.startUpdate({
      ...t,
      packages: Array.isArray(packages) ? packages.map(String).slice(0, 100) : [],
      ticket: t.ctx.ticket,
      projectId: t.ctx.projectId,
      naming: { template: t.ctx.workflow.commitMessage ?? '', repo: await composerOps.repoName(t.root), env: t.env }
    })
  })
  ipcMain.handle('deck:composer-commit', async (_e, { uid, branch, message }) =>
    composerOps.commit({ ...(await composerTarget(uid, branch)), message: String(message ?? '') })
  )
  for (const action of ['push', 'undoCommit', 'discard', 'retry']) {
    ipcMain.handle(`deck:composer-${action}`, async (_e, { uid, branch }) => composerOps[action](await composerTarget(uid, branch)))
  }
  ipcMain.handle('deck:composer-diff', async (_e, { uid, branch }) => composerOps.diff(await composerTarget(uid, branch)))
  ipcMain.handle('deck:composer-prompt', async (_e, { uid, branch }) => composerOps.promptFor(await composerTarget(uid, branch)))
  // Typed into the session's terminal as a bracketed paste: Claude Code takes it
  // as pasted text, so its newlines do not send it. You read it, then press Enter.
  ipcMain.handle('deck:composer-paste', async (_e, { uid, branch }) => {
    const prompt = composerOps.promptFor(await composerTarget(uid, branch))
    const session = registry.resolve(uid)
    if (!prompt || !session?.pty) return false
    // Step output is cleaned as it is logged; this is the last line of defence
    // before a terminal: nothing in the paste may end it early.
    const safe = prompt.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
    registry.write(uid, `\x1b[200~${safe}\x1b[201~`)
    return true
  })

  ipcMain.handle('deck:workflow', () => registry.workflowSettings())
  ipcMain.handle('deck:set-workflow', (_e, settings) => registry.setWorkflowSettings(settings))
  ipcMain.handle('deck:set-project-workflow', (_e, { uid, id }) => {
    const ctx = registry.composerContext(uid)
    return ctx ? registry.setProjectWorkflow(ctx.projectKey, id || null) : null
  })

  ipcMain.handle('deck:buffer', (_e, sessionId) => registry.replayFor(sessionId))
  ipcMain.on('deck:write', (_e, { sessionId, data }) => registry.write(sessionId, data))
  ipcMain.on('deck:close', (_e, sessionId) => registry.close(sessionId))
  ipcMain.on('deck:remove', (_e, sessionId) => registry.remove(sessionId))
  ipcMain.on('deck:forget-test-page', (_e, { projectKey, pageId }) =>
    registry.forgetTestPage(projectKey, pageId)
  )
  ipcMain.on('deck:forget-pull-request', (_e, { projectKey, prId }) => registry.forgetPullRequest(projectKey, prId))
  // The last check before the OS gets a URL, whatever stored it and whenever.
  ipcMain.on('deck:open-external', (_e, url) => {
    if (isHttpUrl(url)) shell.openExternal(url)
    else console.error('[open-external] refused a non-http(s) URL')
  })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

// Closing the window must not kill the sessions -- watching long-running work is
// the entire point of the app. On macOS the app stays in the dock with its
// sessions alive and the window reopens showing them; elsewhere, closing quits.
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

// Sessions are children of this process, so quitting really does take them with
// it. Their UUIDs survive, so v1.5 can offer `claude --resume <uuid>`.
let browserFlushed = false
app.on('before-quit', (e) => {
  // The session browsers' logins first: quitting waits for them once, then
  // starts over with this done.
  if (!browserFlushed) {
    e.preventDefault()
    browserFlushed = true
    browser.flush().finally(() => app.quit())
    return
  }
  // Kills every PTY without marking it ended (so it returns as Interrupted),
  // then writes the store synchronously — a debounced write never fires here.
  registry.shutdown()
})
