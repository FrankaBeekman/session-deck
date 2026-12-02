import { openSync, readSync, closeSync, fstatSync } from 'fs'
import { isPrompt, questionsText } from './transcript.js'
import { redact } from './redact.js'

/**
 * What Claude last said in a session, for its tile. Follows the transcript as
 * it grows: the tail once, then only the lines appended since — this runs on
 * every hook. Kept free of Electron so it can be exercised directly.
 */
const TAIL = 4 * 1024 * 1024
const MAX_TEXT = 1500 // the tallest tile shows less

export function createMessages(path = null) {
  return {
    path,
    offset: 0,
    prompt: null, // what started this turn
    text: null, // everything said since the last tool call; else the last thing said
    thought: null, // readable thinking newer than `text`: often where the words between tool calls are
    afterTool: false,
    question: null // { id, text }: an AskUserQuestion still waiting for an answer
  }
}

/** Secrets go before the cut, so half of one can't slip through. */
const shown = (text) => {
  const clean = redact(text.length > 20_000 ? text.slice(0, 20_000) : text)
  return clean.length > MAX_TEXT ? `${clean.slice(0, MAX_TEXT).trimEnd()}…` : clean
}

function promptText(entry) {
  const c = entry.message.content
  return (typeof c === 'string' ? c : c.filter((b) => b?.type === 'text').map((b) => b.text).join(' ')).trim()
}

function take(state, entry) {
  if (entry.isSidechain) return
  const content = entry.message?.content
  if (isPrompt(entry)) {
    const text = promptText(entry)
    // Pressing Esc is logged as if it were typed; it starts no new turn.
    if (text.startsWith('[Request interrupted')) {
      state.question = null
      return
    }
    Object.assign(state, { prompt: text, text: null, thought: null, afterTool: false, question: null })
    return
  }
  if (entry.type === 'user') {
    for (const b of Array.isArray(content) ? content : []) {
      if (b?.type === 'tool_result' && b.tool_use_id === state.question?.id) state.question = null
    }
    return
  }
  if (entry.type !== 'assistant') return
  for (const b of typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []) {
    if (b?.type === 'text' && b.text?.trim()) {
      state.text = state.text && !state.afterTool ? `${state.text}\n\n${b.text.trim()}` : b.text.trim()
      state.thought = null
      state.afterTool = false
    } else if (b?.type === 'thinking' && b.thinking?.trim()) {
      // Most thinking is stored empty; the last one that isn't stays.
      state.thought = b.thinking.trim()
    } else if (b?.type === 'tool_use') {
      state.afterTool = true
      if (b.name === 'AskUserQuestion') state.question = { id: b.id, text: questionsText(b.input) }
    }
  }
}

/** Take in whatever was appended. Leaves an unfinished last line for next time. */
export function readMessages(state) {
  let fd
  try {
    fd = openSync(state.path, 'r')
    const size = fstatSync(fd).size
    if (size < state.offset) Object.assign(state, createMessages(state.path)) // replaced; start over
    if (size === state.offset) return
    // Far behind (or just started): the latest turn is in the tail.
    const start = Math.max(state.offset, size - TAIL)
    const buf = Buffer.alloc(size - start)
    const n = readSync(fd, buf, 0, buf.length, start)
    const end = buf.lastIndexOf(10, n - 1)
    if (end < 0) return
    const lines = buf.subarray(0, end).toString('utf8').split('\n')
    if (start > state.offset) lines.shift() // starts mid-line
    state.offset = start + end + 1
    for (const line of lines) {
      if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"')) continue
      try {
        take(state, JSON.parse(line))
      } catch {} // not an entry this knows
    }
  } catch {
    // No transcript yet.
  } finally {
    if (fd !== undefined) try { closeSync(fd) } catch {}
  }
}

/** For the window: null until there is something to show. */
export function messageView({ prompt, text, thought, question }) {
  if (!prompt && !text && !thought && !question) return null
  return {
    prompt: prompt ? shown(prompt) : null,
    text: text ? shown(text) : null,
    thought: thought ? shown(thought) : null,
    question: question?.text ? shown(question.text) : null
  }
}
