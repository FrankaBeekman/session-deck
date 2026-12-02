import { useEffect, useState } from 'react'

import { THEMES, swatchFor } from '../themes.js'
import { SKINS } from '../skins.js'
import SkinFrame from './SkinFrame.jsx'
import WorkflowSettings from './WorkflowSettings.jsx'
import { findVoice } from './ReadAloud.jsx'
import { RATES } from '../lib/speech.js'
import { backdrop } from '../lib/backdrop.js'

export const bgUrl = (path) => `deckbg://img/${encodeURIComponent(path)}`

const DIMS = [
  { key: 'subtle', label: 'Subtle' },
  { key: 'medium', label: 'Medium' },
  { key: 'strong', label: 'Strong' }
]

const ON_OFF = [
  { key: 'on', label: 'Show' },
  { key: 'off', label: 'Hide' }
]

const ENABLED = [
  { key: 'on', label: 'On' },
  { key: 'off', label: 'Off' }
]

const MODES = [
  { key: 'system', label: 'Auto' },
  { key: 'light', label: 'Light' },
  { key: 'dark', label: 'Dark' }
]

export const SIZES = [
  { key: 'small', label: 'S' },
  { key: 'medium', label: 'M' },
  { key: 'large', label: 'L' }
]

function Row({ label, hint, children }) {
  return (
    <div className="approw">
      <div className="applabel">
        {label}
        {hint && <span>{hint}</span>}
      </div>
      {children}
    </div>
  )
}

function Segmented({ value, onChange, options, name }) {
  return (
    <div className="density" role="group" aria-label={name}>
      {options.map((o) => (
        <button
          key={o.key}
          type="button"
          aria-pressed={value === o.key}
          onClick={() => onChange(o.key)}
          title={o.title ?? o.label}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/** The system's voices; they arrive a moment after the first ask. */
function useVoices() {
  const [voices, setVoices] = useState(() => window.speechSynthesis?.getVoices() ?? [])
  useEffect(() => {
    const synth = window.speechSynthesis
    if (!synth) return
    const update = () => setVoices(synth.getVoices())
    synth.addEventListener('voiceschanged', update)
    update()
    return () => synth.removeEventListener('voiceschanged', update)
  }, [])
  return voices
}

function VoicePicker({ value, rate, onChange }) {
  const voices = useVoices()
  const sorted = [...voices].sort((a, b) => a.lang.localeCompare(b.lang) || a.name.localeCompare(b.name))
  const tryIt = () => {
    const synth = window.speechSynthesis
    if (!synth) return
    synth.cancel()
    const u = new SpeechSynthesisUtterance('This is how Claude’s replies will sound.')
    const v = findVoice(value)
    if (v) {
      u.voice = v
      u.lang = v.lang
    }
    u.rate = rate
    synth.speak(u)
  }
  return (
    <div className="wfrow">
      <select className="wfselect" value={value} onChange={(e) => onChange(e.target.value)} aria-label="Voice">
        <option value="">System default</option>
        {sorted.map((v) => (
          <option key={v.voiceURI} value={v.voiceURI}>
            {v.name} ({v.lang})
          </option>
        ))}
      </select>
      <button className="closeb" type="button" onClick={tryIt}>
        Try
      </button>
    </div>
  )
}

/** Settings: theme and skin, sizes, Worked on times, where ticket links point, and updates. */
export default function Settings({ settings, onChange, onClose, version, onCheckUpdates }) {
  const [ticketBase, setTicketBase] = useState('')
  const [saved, setSaved] = useState(false)
  const [backgrounds, setBackgrounds] = useState({ dir: null, images: [] })

  useEffect(() => {
    window.deck.ticketBase().then((v) => setTicketBase(v ?? ''))
    window.deck.backgrounds().then(setBackgrounds)
  }, [])

  const chosen = settings.background?.path ?? null
  // A picked file lives outside the folder, so it gets its own tile.
  const custom = chosen && !backgrounds.images.some((i) => i.path === chosen) ? chosen : null

  const pickFile = async () => {
    const picked = await window.deck.chooseBackground()
    if (picked) onChange({ background: { ...settings.background, path: picked.path } })
  }
  const setBackground = (path) => onChange({ background: { ...settings.background, path } })

  const saveTicketBase = async (e) => {
    e.preventDefault()
    // Main refuses anything that is not an http(s) link, and says so.
    const { ok, value } = await window.deck.setTicketBase(ticketBase)
    if (ok) setTicketBase(value ?? '')
    setSaved(ok ? 'saved' : 'refused')
    setTimeout(() => setSaved(false), 1600)
  }

  return (
    <div className="overlay" {...backdrop(onClose)}>
      <div className="picker settings" role="dialog" aria-modal="true" aria-labelledby="settings-title">
        <SkinFrame kind="dialog" />
        <div className="fhead">
          <div className="sname" id="settings-title">
            Settings
          </div>
          <button className="closeb" type="button" onClick={onClose}>
            Esc · close
          </button>
        </div>

        <div className="appbody">
          <Row label="Theme">
            <div className="themes" role="group" aria-label="Theme">
              {THEMES.map((t) => {
                const [bg, accent, need] = swatchFor(t.key, settings.mode === 'system' ? 'dark' : settings.mode)
                return (
                  <button
                    key={t.key}
                    type="button"
                    className={settings.theme === t.key ? 'current' : ''}
                    aria-pressed={settings.theme === t.key}
                    onClick={() => onChange({ theme: t.key })}
                  >
                    <span className="swatch" aria-hidden="true">
                      {[bg, accent, need].map((c, i) => (
                        <i key={i} style={{ background: c }} />
                      ))}
                    </span>
                    {t.label}
                  </button>
                )
              })}
            </div>
          </Row>

          <Row label="Light or dark" hint="every theme has both; Auto follows the system">
            <Segmented name="Light or dark" value={settings.mode} options={MODES} onChange={(v) => onChange({ mode: v })} />
          </Row>

          <Row label="Skin" hint="shapes and frames; works with every theme">
            <Segmented name="Skin" value={settings.skin ?? 'plain'} options={SKINS} onChange={(v) => onChange({ skin: v })} />
          </Row>

          <Row label="Background" hint="included with Session Deck, or choose your own image">
            <div className="bgs" role="group" aria-label="Background">
              <button
                type="button"
                className={`bgtile bgtile--none ${chosen ? '' : 'current'}`}
                aria-pressed={!chosen}
                onClick={() => setBackground(null)}
                title="No background"
              >
                None
              </button>
              {backgrounds.images.map((img) => (
                <button
                  key={img.path}
                  type="button"
                  className={`bgtile ${chosen === img.path ? 'current' : ''}`}
                  aria-pressed={chosen === img.path}
                  onClick={() => setBackground(img.path)}
                  title={img.file}
                >
                  {img.thumb && <img src={img.thumb} alt="" />}
                  <span className="bgname">{img.label}</span>
                </button>
              ))}
              {custom && (
                <button type="button" className="bgtile current" aria-pressed title={custom}>
                  <img src={bgUrl(custom)} alt="" />
                  <span className="bgname">Custom</span>
                </button>
              )}
              <button type="button" className="bgtile bgtile--pick" onClick={pickFile}>
                Choose…
              </button>
            </div>
          </Row>

          <Row label="Background dim" hint="how much the background is toned down behind the tiles">
            <Segmented
              name="Background dim"
              value={settings.background?.dim ?? 'medium'}
              options={DIMS}
              onChange={(v) => onChange({ background: { ...settings.background, dim: v } })}
            />
          </Row>

          <Row label="Tile opacity" hint="how much of the background shows through the tiles">
            <div className="slider">
              <input
                id="tile-opacity"
                type="range"
                min="35"
                max="100"
                step="5"
                aria-label="Tile opacity"
                value={Math.round((settings.tileOpacity ?? 1) * 100)}
                onChange={(e) => onChange({ tileOpacity: Number(e.target.value) / 100 })}
              />
              <span className="slidervalue">{Math.round((settings.tileOpacity ?? 1) * 100)}%</span>
            </div>
          </Row>

          <Row label="Tile content" hint="its latest tool calls, or what Claude says while working and when done">
            <Segmented
              name="Tile content"
              value={settings.tileContent ?? 'activity'}
              options={[
                { key: 'activity', label: 'Activity' },
                { key: 'messages', label: 'Messages', title: 'What Claude says' }
              ]}
              onChange={(v) => onChange({ tileContent: v })}
            />
          </Row>

          <Row label="Tile height" hint="how many lines a tile shows">
            <Segmented name="Tile height" value={settings.density} options={SIZES} onChange={(v) => onChange({ density: v })} />
          </Row>

          <Row label="Tile text" hint="size of the text on a tile">
            <Segmented name="Tile text size" value={settings.tileFont} options={SIZES} onChange={(v) => onChange({ tileFont: v })} />
          </Row>

          <Row label="Terminal text" hint="size in the focused session">
            <Segmented name="Terminal text size" value={settings.termFont} options={SIZES} onChange={(v) => onChange({ termFont: v })} />
          </Row>

          <Row label="Worked on times" hint="only the time a session was active — not testing or other work outside Claude">
            <Segmented
              name="Worked on times"
              value={settings.worklogTimes ? 'on' : 'off'}
              options={ON_OFF}
              onChange={(v) => onChange({ worklogTimes: v === 'on' })}
            />
          </Row>

          {window.deck.platform !== 'win32' && (
            <Row label="Shell profile" hint="new sessions get the PATH and variables your ~/.zshrc or ~/.bashrc sets up">
              <Segmented
                name="Shell profile"
                value={settings.shellEnv ? 'on' : 'off'}
                options={ENABLED}
                onChange={(v) => onChange({ shellEnv: v === 'on' })}
              />
            </Row>
          )}

          {window.deck.platform === 'darwin' && (
            <Row label="Now playing" hint="Spotify or Apple Music in the title bar; macOS asks permission per app">
              <Segmented
                name="Now playing"
                value={settings.nowPlaying ? 'on' : 'off'}
                options={ON_OFF}
                onChange={(v) => onChange({ nowPlaying: v === 'on' })}
              />
            </Row>
          )}

          <Row label="Read aloud" hint="a ▶ per session that reads Claude’s latest reply aloud, with the text to read along">
            <Segmented
              name="Read aloud"
              value={settings.readAloud ? 'on' : 'off'}
              options={ENABLED}
              onChange={(v) => onChange({ readAloud: v === 'on' })}
            />
          </Row>
          {settings.readAloud && (
            <>
              <Row label="Voice" hint="the voices installed on this computer">
                <VoicePicker value={settings.readAloudVoice ?? ''} rate={settings.readAloudRate ?? 1} onChange={(v) => onChange({ readAloudVoice: v })} />
              </Row>
              <Row label="Speed" hint="also changeable while it reads">
                <Segmented
                  name="Speed"
                  value={String(settings.readAloudRate ?? 1)}
                  options={RATES.map((r) => ({ key: String(r), label: `${r}×` }))}
                  onChange={(v) => onChange({ readAloudRate: Number(v) })}
                />
              </Row>
              {window.deck.platform === 'darwin' && (
                <Row label="Pause music" hint={settings.nowPlaying ? 'while it reads; plays again when done' : 'needs Now playing to be on'}>
                  <Segmented
                    name="Pause music while reading"
                    value={settings.readAloudPauseMusic !== false ? 'on' : 'off'}
                    options={ENABLED}
                    onChange={(v) => onChange({ readAloudPauseMusic: v === 'on' })}
                  />
                </Row>
              )}
            </>
          )}

          <Row label="Browser" hint="per session, beside the terminal; logins to local sites are kept per project">
            <Segmented
              name="Browser"
              value={settings.browser ? 'on' : 'off'}
              options={ENABLED}
              onChange={(v) => onChange({ browser: v === 'on' })}
            />
          </Row>
          {settings.browser && (
            <Row label="Claude opens pages" hint="for sessions started or resumed from now on">
              <Segmented
                name="Claude opens pages"
                value={settings.browserPages ?? 'any'}
                options={[
                  { key: 'any', label: 'Anywhere', title: 'No rules: Claude asks as it normally does' },
                  { key: 'prefer', label: 'In session', title: 'Commands that open your browser are denied; Claude in Chrome stays allowed' },
                  { key: 'only', label: 'Only in session', title: 'Claude in Chrome is denied too. Claude can open pages for you, but not see or test them' }
                ]}
                onChange={(v) => onChange({ browserPages: v })}
              />
            </Row>
          )}

          <Row label="Composer updates" hint="per session: update composer.lock on each environment branch">
            <Segmented
              name="Composer updates"
              value={settings.composerUpdates ? 'on' : 'off'}
              options={ENABLED}
              onChange={(v) => onChange({ composerUpdates: v === 'on' })}
            />
          </Row>
          {settings.composerUpdates && <WorkflowSettings />}

          <form className="approw appticket" onSubmit={saveTicketBase}>
            <div className="applabel">
              Ticket links
              <span>learned from ticket URLs you paste; tickets are only linked, never changed</span>
            </div>
            <div className="appticketfield">
              <input
                id="ticket-base"
                className="filter"
                placeholder="https://your-org.atlassian.net/browse"
                aria-label="Ticket link base URL"
                value={ticketBase}
                onChange={(e) => setTicketBase(e.target.value)}
              />
              <button className="newbtn" type="submit">
                {saved === 'saved' ? 'Saved' : saved === 'refused' ? 'Needs http(s)' : 'Save'}
              </button>
            </div>
          </form>

          <Row label="Updates" hint={version ? `this is Session Deck ${version}` : 'Session Deck'}>
            <button className="closeb appupdate" type="button" onClick={onCheckUpdates}>
              Check for updates
            </button>
          </Row>
        </div>
      </div>
    </div>
  )
}
