import { execFileSync } from 'child_process'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { basename } from 'path'
import { IS_WIN } from './platform.js'

const MARKER = '__DECK_ENV__'

/** Per-shell values that would only describe the throwaway shell we asked. */
const SKIP = new Set(['PWD', 'OLDPWD', 'SHLVL', '_'])

/**
 * The command the shell runs once its startup files are read. A login bash reads
 * .bash_profile but not .bashrc, where most users keep their PATH changes, so
 * bash sources it explicitly; zsh reads .zshrc on its own when interactive.
 * Startup files may print to stdout, so the environment is fenced by a marker.
 */
export function envCommand(shell) {
  const bashrc = basename(shell) === 'bash' ? '[ -f ~/.bashrc ] && . ~/.bashrc >/dev/null 2>&1; ' : ''
  return `${bashrc}printf '\\n${MARKER}\\n'; command env -0`
}

/** Parses `env -0` output that follows the marker into a plain object. */
export function parseEnv(out) {
  const at = out.lastIndexOf(`\n${MARKER}\n`)
  if (at === -1) return null
  const env = {}
  for (const entry of out.slice(at + MARKER.length + 2).split('\0')) {
    const eq = entry.indexOf('=')
    if (eq <= 0) continue
    const key = entry.slice(0, eq)
    if (!SKIP.has(key)) env[key] = entry.slice(eq + 1)
  }
  return env
}

/** Asks the user's shell, as an interactive login shell, for its environment. */
function readShellEnv() {
  const shell = process.env.SHELL && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/zsh'
  try {
    const out = execFileSync(shell, ['-ilc', envCommand(shell)], {
      cwd: homedir(),
      encoding: 'utf8',
      timeout: 10000,
      stdio: ['ignore', 'pipe', 'ignore']
    })
    const env = parseEnv(out)
    return env?.PATH ? env : null
  } catch {
    return null
  }
}

const startEnv = { ...process.env }
let shellEnv = null

/**
 * A GUI app started from Finder or the Dock gets launchd's minimal environment
 * (PATH=/usr/bin:/bin:/usr/sbin:/sbin) instead of the one the user's shell sets
 * up. Sessions started from a Local site never pass through a login shell, so
 * they — and every tool Claude runs — would miss ~/.local/bin, Homebrew, nvm and
 * the like. When on, the shell's environment is adopted for everything started
 * from then on, so sessions match a terminal; off puts back the one we got.
 * Opt-in: it runs the user's startup files, which may print, prompt or be slow.
 */
export function setShellEnv(enabled) {
  if (IS_WIN) return false
  if (enabled) {
    shellEnv ??= readShellEnv()
    if (!shellEnv) return false
    Object.assign(process.env, shellEnv)
    return true
  }
  for (const key of Object.keys(process.env)) {
    if (!(key in startEnv)) delete process.env[key]
  }
  Object.assign(process.env, startEnv)
  return false
}
