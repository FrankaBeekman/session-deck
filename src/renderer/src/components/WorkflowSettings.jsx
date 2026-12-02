import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import SkinFrame from './SkinFrame.jsx'
import { backdrop } from '../lib/backdrop.js'

// The same rule main applies before saving.
import {
  isBranchName as isBranch,
  allWorkflows,
  commitMessage,
  COMMIT_PLACEHOLDERS,
  DEFAULT_COMMIT_TEMPLATE,
  PRESETS
} from '../../../main/composer-core.js'

const describe = (w) =>
  w.environments ? w.environments.map((e) => e.branch).filter(Boolean).join(' · ') || 'no environments yet' : 'whatever the project repo has checked out'

const newId = () => `custom-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`

/**
 * Settings row: the default workflow, and a button to the editor. The editor
 * is its own dialog so Settings stays a list of short rows.
 */
export default function WorkflowSettings() {
  const [settings, setSettings] = useState(null)
  const [draft, setDraft] = useState({ custom: [], presets: {} })
  const [editing, setEditing] = useState(false)
  const draftRef = useRef(draft)
  draftRef.current = draft

  useEffect(() => {
    window.deck.workflow().then((s) => {
      setSettings(s)
      setDraft({ custom: s.custom, presets: s.presets ?? {} })
    })
  }, [])

  if (!settings) return null

  /**
   * Workflows are edited in a local draft and saved on blur, so a
   * half-typed row is not dropped as invalid while it is being typed. Main
   * drops whatever is still invalid; the draft keeps it to finish.
   */
  const save = async (patch = {}) => {
    const next = { defaultId: settings.defaultId, overrides: settings.overrides, ...draftRef.current, ...patch }
    setSettings(await window.deck.setWorkflow(next))
  }

  const all = allWorkflows(draft)
  const customCount = draft.custom.length
  const projectCount = Object.keys(settings.overrides).length

  return (
    <div className="approw">
      <div className="applabel">
        Workflow
        <span>
          which branches are a project’s environments
          {customCount + projectCount > 0 &&
            ` · ${[customCount && `${customCount} custom`, projectCount && `${projectCount} project${projectCount === 1 ? '' : 's'} with their own`]
              .filter(Boolean)
              .join(', ')}`}
        </span>
      </div>
      <div className="wfrow">
        <select className="wfselect" value={settings.defaultId} onChange={(e) => save({ defaultId: e.target.value })} aria-label="Default workflow">
          {all.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <button className="closeb" type="button" onClick={() => setEditing(true)}>
          Edit workflows…
        </button>
      </div>
      {editing && (
        <WorkflowsDialog
          settings={settings}
          draft={draft}
          setDraft={(d) => {
            setDraft(d)
            draftRef.current = d
          }}
          save={save}
          onClose={async () => {
            await save()
            setEditing(false)
          }}
        />
      )}
    </div>
  )
}

const SAMPLE = { ticket: 'ABC-123', packages: ['vendor/theme', 'vendor/plugin'], repo: 'project' }

/** The fields of one workflow. Typing saves on blur; adding or removing a row straight away. */
function WorkflowFields({ w, onChange, onStructural, onBlur }) {
  const setEnv = (i, patch) => onChange({ environments: w.environments.map((e, j) => (j === i ? { ...e, ...patch } : e)) })
  const first = w.environments?.[0] ?? { label: 'develop', branch: 'develop' }
  const hintId = `wf-hint-${w.id}`
  return (
    <div className="wfenvs">
      {w.environments?.length > 0 && (
        <div className="wfenv wfenvhead" aria-hidden="true">
          <span>Label</span>
          <span>Project branch</span>
        </div>
      )}
      {w.environments?.map((env, i) => (
        <div key={i} className="wfenv">
          <input
            className="filter wfinput"
            placeholder="Test"
            aria-label={`Environment ${i + 1} label`}
            value={env.label}
            onChange={(e) => setEnv(i, { label: e.target.value })}
            onBlur={onBlur}
          />
          <input
            className="filter wfinput"
            placeholder="develop"
            aria-label={`Environment ${i + 1} branch`}
            aria-invalid={env.branch !== '' && !isBranch(env.branch)}
            value={env.branch}
            onChange={(e) => setEnv(i, { branch: e.target.value.trim() })}
            onBlur={onBlur}
          />
          <button
            className="closeb"
            type="button"
            aria-label={`Remove environment ${env.label || i + 1}`}
            onClick={() => onStructural({ environments: w.environments.filter((_, j) => j !== i) })}
          >
            ×
          </button>
        </div>
      ))}
      {w.environments && (
        <button className="closeb wfadd" type="button" onClick={() => onChange({ environments: [...w.environments, { label: '', branch: '' }] })}>
          + Environment
        </button>
      )}
      <label className="wfmessage">
        <span>Default commit message</span>
        <input
          className="filter wfinput"
          placeholder={DEFAULT_COMMIT_TEMPLATE}
          value={w.commitMessage ?? ''}
          maxLength={200}
          spellCheck={false}
          aria-describedby={hintId}
          onChange={(e) => onChange({ commitMessage: e.target.value })}
          onBlur={onBlur}
        />
      </label>
      <p className="wfhint" id={hintId}>
        Placeholders: {COMMIT_PLACEHOLDERS.map((p) => `{${p}}`).join(' ')}
        <br />
        Example: <code>{commitMessage(w.commitMessage, { ...SAMPLE, env: first.label || first.branch, branch: first.branch })}</code>
      </p>
    </div>
  )
}

function WorkflowsDialog({ settings, draft, setDraft, save, onClose }) {
  const all = allWorkflows(draft)
  const presets = all.filter((w) => w.preset)
  const firstNew = useRef(null)
  const [focusId, setFocusId] = useState(null)
  const [openId, setOpenId] = useState(null) // the built-in being edited

  // Esc closes this dialog only, not Settings underneath: capture runs before
  // the app's own Esc handler, and stopping it there keeps Settings open.
  useEffect(() => {
    const onKey = (e) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => {
    if (focusId) firstNew.current?.focus()
  }, [focusId])

  const patched = (w, patch) =>
    w.preset
      ? { ...draft, presets: { ...draft.presets, [w.id]: { ...draft.presets[w.id], ...patch } } }
      : { ...draft, custom: draft.custom.map((x) => (x.id === w.id ? { ...x, ...patch } : x)) }
  const change = (w) => (patch) => setDraft(patched(w, patch))

  // Adding or removing saves straight away; typing saves on blur.
  const structural = (next) => {
    setDraft(next)
    save(next)
  }
  const add = (from) => {
    const id = newId()
    setFocusId(id)
    const created = from
      ? { id, name: `${from.name} (copy)`, environments: (from.environments ?? []).map((e) => ({ ...e })), commitMessage: from.commitMessage ?? '' }
      : { id, name: 'New workflow', environments: [{ label: '', branch: '' }], commitMessage: '' }
    structural({ ...draft, custom: [...draft.custom, created] })
  }
  const reset = (id) => {
    const { [id]: _, ...rest } = draft.presets
    structural({ ...draft, presets: rest })
  }
  const fields = (w) => (
    <WorkflowFields w={w} onChange={change(w)} onStructural={(patch) => structural(patched(w, patch))} onBlur={() => save()} />
  )

  // Portalled: inside Settings it would be clipped by that dialog's box.
  return createPortal(
    <div className="overlay" {...backdrop(onClose)}>
      <div className="picker settings wfdialog" role="dialog" aria-modal="true" aria-labelledby="wf-title">
        <SkinFrame kind="dialog" />
        <div className="fhead">
          <div>
            <div className="sname" id="wf-title">
              Workflows
            </div>
            <div className="pname">a project’s environments and commit message</div>
          </div>
          <button className="closeb" type="button" onClick={onClose}>
            Esc · close
          </button>
        </div>

        <div className="appbody">
          <h3 className="wfhead">Built in</h3>
          <ul className="wflist">
            {presets.map((w) => (
              <li key={w.id} className="wfitem">
                <div className="wfline">
                  {openId === w.id ? (
                    <input
                      className="filter wfinput"
                      aria-label="Workflow name"
                      value={draft.presets[w.id]?.name ?? w.name}
                      onChange={(e) => change(w)({ name: e.target.value })}
                      onBlur={(e) => {
                        if (!e.target.value.trim()) change(w)({ name: PRESETS.find((p) => p.id === w.id).name })
                        save()
                      }}
                    />
                  ) : (
                    <>
                      <span className="wfname">{w.name}</span>
                      <span className="muted wfdesc">{describe(w)}</span>
                    </>
                  )}
                  <span className="wfactions">
                    {settings.presets?.[w.id] && (
                      <button className="closeb" type="button" onClick={() => reset(w.id)} aria-label={`Reset ${w.name}`} title="Back to how it was built in">
                        Reset
                      </button>
                    )}
                    <button className="closeb" type="button" onClick={() => add(w)} aria-label={`Copy ${w.name}`} title="Make a copy of your own">
                      Copy
                    </button>
                    <button
                      className="closeb"
                      type="button"
                      aria-expanded={openId === w.id}
                      aria-label={`Edit ${w.name}`}
                      onClick={() => setOpenId(openId === w.id ? null : w.id)}
                    >
                      {openId === w.id ? 'Done' : 'Edit'}
                    </button>
                  </span>
                </div>
                {openId === w.id && fields(w)}
              </li>
            ))}
          </ul>

          <h3 className="wfhead">
            Your workflows
            <button className="closeb" type="button" onClick={() => add(null)}>
              + New workflow
            </button>
          </h3>
          {draft.custom.length === 0 && <p className="none none--flush">None yet. Start a new one, or copy a built-in one.</p>}
          <ul className="wflist">
            {draft.custom.map((w) => (
              <li key={w.id} className="wfitem wfitem--custom">
                <div className="wfline">
                  <input
                    ref={w.id === focusId ? firstNew : null}
                    className="filter wfinput"
                    aria-label="Workflow name"
                    value={w.name}
                    onChange={(e) => change(w)({ name: e.target.value })}
                    onFocus={(e) => w.id === focusId && e.target.select()}
                    onBlur={() => save()}
                  />
                  <button
                    className="closeb"
                    type="button"
                    onClick={() => structural({ ...draft, custom: draft.custom.filter((x) => x.id !== w.id) })}
                    title="Delete this workflow; projects using it go back to the default"
                  >
                    Delete
                  </button>
                </div>
                {fields(w)}
              </li>
            ))}
          </ul>

          {Object.keys(settings.overrides).length > 0 && (
            <>
              <h3 className="wfhead">Projects with their own workflow</h3>
              <ul className="wflist">
                {Object.entries(settings.overrides).map(([key, id]) => {
                  const name = settings.projectNames?.[key] ?? key
                  return (
                    <li key={key} className="wfline wfproject">
                      <span className="wfname">{name}</span>
                      <span className="muted wfdesc">{all.find((w) => w.id === id)?.name ?? id}</span>
                      <button
                        className="closeb"
                        type="button"
                        aria-label={`Use the default workflow for ${name}`}
                        title="Use the default workflow"
                        onClick={() => {
                          const overrides = { ...settings.overrides }
                          delete overrides[key]
                          save({ overrides })
                        }}
                      >
                        ×
                      </button>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
          <p className="panelnote wfnote">A project picks its own workflow from the Composer dialog.</p>
        </div>
      </div>
    </div>,
    document.body
  )
}
