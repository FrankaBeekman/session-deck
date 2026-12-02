import LightMarkdown from './LightMarkdown.jsx'
import { tileText } from '../lib/tile-text.js'

/** What a session's tile has to say, or null: then it shows its activity instead. */
export function tileMessage({ message, status }) {
  if (!message) return null
  if (status === 'needs-you' && message.question) return message.question
  // A thought is newer than the text, but only a conclusion counts once it is done.
  const open = status === 'working' || status === 'needs-you'
  return (open && message.thought) || message.text || message.thought || null
}

/**
 * Claude's own words in place of the activity lines: the latest message or
 * thought while it works, the question it waits on, the conclusion when it is done — from the
 * first line, since that is where the outcome is.
 */
export default function TileMessage({ session, note = null }) {
  const { message, status, activity } = session
  const text = tileMessage(session)
  const working = status === 'working'
  const last = activity.at(-1)
  // The prompt is in the activity too; as "what it is doing now" it says nothing.
  const step = working && last && !last.startsWith('> ') ? last : null
  return (
    <>
      <div className="tmsg">
        {text ? <LightMarkdown text={tileText(text)} /> : <p className="tprompt">{`> ${message?.prompt ?? ''}`}</p>}
      </div>
      {(note ?? step) && <div className={note ? 'tstep tstep--note' : 'tstep'}>{note ?? step}</div>}
    </>
  )
}
