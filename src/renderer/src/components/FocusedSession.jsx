import { useEffect, useRef, useState } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import StatusPill from './StatusPill.jsx'
import SessionMeta from './SessionMeta.jsx'
import EditableName from './EditableName.jsx'
import BrowserPane from './BrowserPane.jsx'
import { useOpenLink } from './LinkMenu.jsx'
import SkinFrame from './SkinFrame.jsx'
import { alertLabel, detachedNote } from './SessionTile.jsx'
import { typedPath } from '../lib/typed-path.js'
import { backdrop } from '../lib/backdrop.js'

const SIZE_KEY = 'deck.focusedSize'

function savedSize() {
  try {
    return JSON.parse(localStorage.getItem(SIZE_KEY)) ?? null
  } catch {
    return null
  }
}

const SPLIT_KEY = 'deck.browserSplit'
const clampSplit = (v) => Math.min(0.8, Math.max(0.2, v))
const savedSplit = () => clampSplit(Number(localStorage.getItem(SPLIT_KEY)) || 0.5)

const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files')

/**
 * The only real terminal emulator in the app, mounted on focus and disposed on
 * close. The dialog is large by default and drag-resizable from its corner; the
 * terminal refits to it and the PTY is resized only when the grid actually
 * changes, so Claude's TUI re-flows on a deliberate resize, never on open.
 * Everything the tile shows is shown here too.
 *
 * The terminal keys on `uid`, not `id`: Claude's session id can change while the
 * terminal is open (resume fallback, /clear), and remounting would flicker and
 * drop scroll position.
 */
export default function FocusedSession({ session, fontSize = 12.5, theme, browser = false, covered = false, browserOpen = false, onBrowserOpen, onClose, onShowPages, onShowPrs, onShowDiff, onShowComposer, onShowSummary, onReadAloud, onReopen, onShowTodos, onShowProcesses }) {
  const hostRef = useRef(null)
  const termRef = useRef(null)
  const refitRef = useRef(null)
  const dialogRef = useRef(null)
  const initialSize = useRef(savedSize())
  const [dropping, setDropping] = useState(false)
  const [split, setSplit] = useState(savedSplit) // the browser's share of the width
  const [dragging, setDragging] = useState(false)
  const splitRef = useRef(null)
  const showBrowser = browser && browserOpen && session.status !== 'closed'

  const openLink = useOpenLink()
  // The terminal outlives renders; its link handler needs the current one.
  const openLinkRef = useRef(openLink)
  openLinkRef.current = openLink
  const moveSplit = (value) => {
    const next = clampSplit(value)
    setSplit(next)
    localStorage.setItem(SPLIT_KEY, String(next))
  }

  // Dropping files on the terminal types their paths at the cursor, as any
  // terminal does — which is how an image gets into a Claude prompt. It goes
  // through xterm's paste, so it arrives as one bracketed paste, not keystrokes.
  const onDrop = (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setDropping(false)
    const paths = [...e.dataTransfer.files].map((f) => window.deck.pathForFile(f)).filter(Boolean)
    const term = termRef.current
    if (!paths.length || !term) return
    term.paste(paths.map((p) => typedPath(p, window.deck.platform)).join(' ') + ' ')
    term.focus()
  }
  const onDragOver = (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setDropping(true)
  }
  // Leaving for a child fires dragleave too; only leaving the box counts.
  const onDragLeave = (e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) setDropping(false)
  }

  // Remember the size the user dragged the dialog to.
  useEffect(() => {
    const el = dialogRef.current
    if (!el) return
    let t
    const ro = new ResizeObserver(() => {
      clearTimeout(t)
      t = setTimeout(() => {
        try {
          localStorage.setItem(SIZE_KEY, JSON.stringify({ width: el.offsetWidth, height: el.offsetHeight }))
        } catch {}
      }, 250)
    })
    ro.observe(el)
    return () => {
      clearTimeout(t)
      ro.disconnect()
    }
  }, [])
  const detached = !session.attached
  const blocked = session.status === 'needs-you'

  useEffect(() => {
    if (detached) return
    let term
    let offData
    let ro
    let timer
    let disposed = false

    ;(async () => {
      const { cols, rows } = await window.deck.ptySize(session.uid)
      if (disposed) return
      // The terminal follows the theme: its colours are the same tokens the
      // tiles use, read once from the document.
      const css = getComputedStyle(document.documentElement)
      const token = (name, fallback) => css.getPropertyValue(name).trim() || fallback
      term = new Terminal({
        cols,
        rows,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, "Cascadia Mono", Consolas, monospace',
        fontSize,
        theme: {
          background: token('--term', '#100e0f'),
          foreground: token('--term-ink', '#cdc4c9'),
          cursor: token('--accent', '#cdc4c9')
        },
        cursorBlink: true,
        // Enough to hold a long conversation's full reprint.
        scrollback: 25000,
        // xterm's own handler goes through window.open, which the deck denies.
        // A link's label can hide where it leads, so hovering shows the URL.
        linkHandler: {
          activate: (e, url) => {
            // Only a plain click: not a right click, nor a drag that selects text.
            if (e.button === 0 && !term.hasSelection()) openLinkRef.current(session.uid, url, { clientX: e.clientX, clientY: e.clientY, metaKey: e.metaKey, ctrlKey: e.ctrlKey })
          },
          hover: (_e, url) => {
            if (hostRef.current) hostRef.current.title = url
          },
          leave: () => hostRef.current?.removeAttribute('title')
        }
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(hostRef.current)
      // Subscribe before asking for the replay, and drop what arrives until it
      // lands: those chunks are already in it. Subscribing after lost them.
      let live = false
      offData = window.deck.onData(({ sessionId, chunk }) => {
        if (live && sessionId === session.uid) term.write(chunk)
      })
      const replay = await window.deck.buffer(session.uid)
      if (disposed) return
      term.write(replay)
      live = true
      term.focus()

      const refit = () => {
        if (disposed) return
        const dims = fit.proposeDimensions()
        if (!dims?.cols || !dims?.rows) return
        if (dims.cols === term.cols && dims.rows === term.rows) return
        term.resize(dims.cols, dims.rows)
        window.deck.resize(session.uid, dims.cols, dims.rows)
      }
      termRef.current = term
      refitRef.current = refit
      requestAnimationFrame(refit)
      ro = new ResizeObserver(() => {
        clearTimeout(timer)
        timer = setTimeout(refit, 120)
      })
      ro.observe(hostRef.current)
      term.onData((data) => window.deck.write(session.uid, data))
    })()

    return () => {
      disposed = true
      clearTimeout(timer)
      ro?.disconnect()
      offData?.()
      term?.dispose()
      termRef.current = null
      refitRef.current = null
    }
  }, [session.uid, detached])

  // The terminal follows a theme change without being remounted.
  useEffect(() => {
    const term = termRef.current
    if (!term) return
    const css = getComputedStyle(document.documentElement)
    const token = (name, fallback) => css.getPropertyValue(name).trim() || fallback
    term.options.theme = {
      background: token('--term', '#100e0f'),
      foreground: token('--term-ink', '#cdc4c9'),
      cursor: token('--accent', '#cdc4c9')
    }
  }, [theme])

  // Changing the text size re-flows the same terminal rather than remounting it.
  useEffect(() => {
    const term = termRef.current
    if (!term || term.options.fontSize === fontSize) return
    term.options.fontSize = fontSize
    refitRef.current?.()
  }, [fontSize])

  return (
    <div className="overlay" {...backdrop(onClose)}>
      <div
        className="focused"
        ref={dialogRef}
        style={initialSize.current ?? undefined}
        role="dialog"
        aria-modal="true"
        aria-label={session.name ?? 'Session'}
      >
        <SkinFrame kind="window" />
        <div className="fhead">
          <div className="fheadtext">
            <EditableName session={session} />
            <div className="pname">
              {session.project.name} <s>•</s> {session.project.domain}
              {session.external && <span className="badge">external</span>}
            </div>
          </div>
          {browser && session.status !== 'closed' && (
            <button className="closeb" type="button" aria-pressed={showBrowser} onClick={() => onBrowserOpen(!browserOpen)}>
              Browser
            </button>
          )}
          <button className={browser ? 'closeb closeb--next' : 'closeb'} type="button" onClick={onClose}>
            Esc · close
          </button>
        </div>

        {blocked && (
          <div className="alertbar alertbar--top">
            <div className="q">
              <b>{alertLabel(session.questionKind)}</b>
              {session.question}
            </div>
          </div>
        )}

        <div className="fsplit" ref={splitRef}>
        {detached ? (
          <div className="fterm fterm--note">
            {session.external ? (
              <>
                <p>
                  This session was started outside Session Deck, so there is no terminal to
                  attach to — the deck mirrors its status from hooks only.
                </p>
                <p>Switch to the terminal or editor it runs in to interact with it.</p>
              </>
            ) : (
              <>
                {detachedNote(session)
                  .split('\n')
                  .map((line) => (
                    <p key={line}>{line.charAt(0).toUpperCase() + line.slice(1)}.</p>
                  ))}
                {session.canReopen && (
                  <p>
                    <button className="newbtn" type="button" onClick={onReopen}>
                      {session.status === 'resumable' ? 'Resume session' : 'Reopen session'}
                    </button>
                  </p>
                )}
              </>
            )}
          </div>
        ) : (
          // xterm mounts in an unpadded inner box: FitAddon measures its parent's
          // border-box height, so padding there made it plan a row too many and
          // the bottom line — Claude's prompt — was clipped.
          <div
            className={dropping ? 'fterm fterm--drop' : 'fterm'}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <div className="ftermhost" ref={hostRef} />
          </div>
        )}
        {showBrowser && (
          <>
            <div
              className="fdivider"
              role="separator"
              aria-label="Resize the browser"
              aria-orientation="vertical"
              aria-valuenow={Math.round(split * 100)}
              aria-valuemin={20}
              aria-valuemax={80}
              tabIndex={0}
              onKeyDown={(e) => {
                const step = { ArrowLeft: 0.05, ArrowRight: -0.05 }[e.key]
                if (!step) return
                e.preventDefault()
                moveSplit(split + step)
              }}
              onPointerDown={(e) => {
                e.preventDefault()
                e.currentTarget.setPointerCapture(e.pointerId)
                setDragging(true)
              }}
              onPointerMove={(e) => {
                if (!dragging) return
                const r = splitRef.current.getBoundingClientRect()
                moveSplit((r.right - e.clientX) / r.width)
              }}
              onLostPointerCapture={() => setDragging(false)}
            />
            <div className="fbrowser" style={{ flexBasis: `${split * 100}%` }}>
              {/* Hidden while dragging: over the page, the pointer would be the page's. */}
              <BrowserPane key={session.uid} session={session} covered={covered || dragging} onClose={() => onBrowserOpen(false)} />
            </div>
          </>
        )}
        </div>

        <div className="ffoot">
          <StatusPill status={session.status} />
          <SessionMeta
            session={session}
            full
            onShowPages={onShowPages}
            onShowPrs={onShowPrs}
            onShowDiff={onShowDiff}
            onShowComposer={onShowComposer}
            onShowSummary={onShowSummary}
            onReadAloud={onReadAloud}
            onReopen={onReopen}
            onShowTodos={onShowTodos}
            onShowProcesses={onShowProcesses}
          />
          <button
            className="closeb"
            type="button"
            onClick={() => {
              // A live session gets ended; one with no terminal gets removed.
              if (session.attached) window.deck.close(session.uid)
              else window.deck.remove(session.uid)
              onClose()
            }}
          >
            {session.attached ? 'End session' : 'Remove from deck'}
          </button>
        </div>
      </div>
    </div>
  )
}
