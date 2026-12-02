import { useEffect, useRef, useState } from 'react'

const WIDTHS = [
  { key: 0, label: 'Fit' },
  { key: 390, label: '390' },
  { key: 768, label: '768' },
  { key: 1280, label: '1280' }
]

/**
 * The controls around a session's browser. The page itself is a native view
 * main lays over `.bview`: it draws over all HTML, so it is taken away whenever
 * something has to appear on top (`covered`).
 */
export default function BrowserPane({ session, covered, onClose }) {
  const { uid } = session
  const [state, setState] = useState(null)
  const [address, setAddress] = useState('')
  const [bad, setBad] = useState(false)
  const editing = useRef(false)
  const addressRef = useRef(null)
  const viewRef = useRef(null)
  const activeRef = useRef(null)
  const shown = useRef(null) // the tab the address belongs to

  const take = (s) => {
    if (!s) return
    setState(s)
    // Another tab: what was being typed was for the previous one.
    if (!editing.current || shown.current !== s.active) setAddress(s.url)
    shown.current = s.active
  }

  useEffect(() => {
    const offState = window.deck.onBrowser((s) => s.uid === uid && take(s))
    const offAddress = window.deck.onBrowserAddress((id) => id === uid && addressRef.current?.select())
    return () => {
      offState()
      offAddress()
    }
  }, [uid])

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [state?.active])

  // Follow the pane: the dialog is resizable, the divider moves, and a banner
  // above can push everything down without changing any size.
  useEffect(() => {
    if (covered) return
    let frame
    let last = ''
    let alive = true
    const follow = () => {
      const r = viewRef.current?.getBoundingClientRect()
      const bounds = r && { x: r.x, y: r.y, width: r.width, height: r.height }
      const key = JSON.stringify(bounds)
      if (bounds && key !== last) {
        last = key
        window.deck.browserShow(uid, bounds).then((s) => alive && take(s))
      }
      frame = requestAnimationFrame(follow)
    }
    follow()
    return () => {
      alive = false
      cancelAnimationFrame(frame)
      window.deck.browserHide(uid)
    }
  }, [uid, covered])

  const submit = async (e) => {
    e.preventDefault()
    const ok = await window.deck.browserGo(uid, address)
    setBad(!ok)
    if (!ok) return
    editing.current = false
    addressRef.current?.blur()
  }
  const act = (action) => () => window.deck.browserAct(uid, action)

  return (
    <section className="bpane" aria-label="Browser">
      <div className="btabs">
        <div className="btablist" role="tablist" aria-label="Pages">
          {state?.tabs.map((t) => (
            <div key={t.id} className={t.id === state.active ? 'btab btab--on' : 'btab'} onAuxClick={(e) => e.button === 1 && window.deck.browserCloseTab(uid, t.id)}>
              <button
                type="button"
                role="tab"
                className="btabname"
                aria-selected={t.id === state.active}
                title={t.url || 'New tab'}
                ref={t.id === state.active ? activeRef : null}
                onClick={() => window.deck.browserTab(uid, t.id)}
              >
                {t.loading && '… '}
                {t.url ? t.title || t.url.replace(/^https?:\/\//, '') : 'New tab'}
              </button>
              <button type="button" className="btabclose" aria-label={`Close ${t.title || 'tab'}`} onClick={() => window.deck.browserCloseTab(uid, t.id)}>
                ×
              </button>
            </div>
          ))}
        </div>
        <button className="closeb" type="button" aria-label="New tab" disabled={state?.tabs.length >= state?.max} onClick={act('new-tab')}>
          +
        </button>
      </div>
      <form className="bbar" onSubmit={submit}>
        <button className="closeb" type="button" aria-label="Back" disabled={!state?.canBack} onClick={act('back')}>
          ‹
        </button>
        <button className="closeb" type="button" aria-label="Forward" disabled={!state?.canForward} onClick={act('forward')}>
          ›
        </button>
        <button className="closeb" type="button" aria-label={state?.loading ? 'Stop' : 'Reload'} onClick={act(state?.loading ? 'stop' : 'reload')}>
          {state?.loading ? '×' : '↻'}
        </button>
        <input
          ref={addressRef}
          className="filter baddress"
          aria-label="Address"
          aria-invalid={bad}
          placeholder="http://…"
          spellCheck={false}
          value={address}
          onFocus={(e) => {
            editing.current = true
            e.target.select()
          }}
          onBlur={() => {
            editing.current = false
            setBad(false)
            setAddress(state?.url ?? '')
          }}
          onChange={(e) => {
            setBad(false)
            setAddress(e.target.value)
          }}
        />
        <button className="closeb" type="button" aria-label="Close browser" onClick={onClose}>
          ×
        </button>
      </form>
      <div className="bbar bbar--tools">
        <div className="density" role="group" aria-label="Page width">
          {WIDTHS.map((w) => (
            <button key={w.key} type="button" aria-pressed={(state?.width ?? 0) === w.key} onClick={() => window.deck.browserWidth(uid, w.key)}>
              {w.label}
            </button>
          ))}
        </div>
        {state && state.scale < 1 && <span className="muted">{Math.round(state.scale * 100)}%</span>}
        <button className="closeb bright" type="button" onClick={act('devtools')}>
          DevTools
        </button>
        <button className="closeb" type="button" disabled={!state?.url} onClick={() => window.deck.browserExternal(uid)} title="Open this page in your default browser">
          Open in browser ↗
        </button>
      </div>
      <div className="bview" ref={viewRef}>
        {state?.error ? (
          <div className="bnote" role="alert">
            <p>Could not load {state.error.url}</p>
            <p className="muted">{state.error.message}</p>
            <button className="closeb" type="button" onClick={act('reload')}>
              Try again
            </button>
          </div>
        ) : (
          covered && <p className="bnote muted">The page is back when you close what is on top.</p>
        )}
      </div>
    </section>
  )
}
