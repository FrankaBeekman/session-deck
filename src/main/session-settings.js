/**
 * Settings for one session, passed with --settings: how Claude may open pages.
 * Nothing global is touched, and sessions started elsewhere are unaffected.
 *
 *   any     no rules; Claude opens pages as it always did
 *   prefer  shell commands that open a browser are denied, open_page is allowed
 *   only    the same, and Claude in Chrome is denied too
 *
 * Deny rules hold in every permission mode. They match commands, not intent: a
 * script that starts a browser by itself is not covered.
 */
export const PAGE_MODES = ['any', 'prefer', 'only']

const OPENERS = [
  // macOS: a URL, or a browser by name, bundle id or path. Plain files stay allowed.
  'open http*', 'open "http*', "open 'http*", 'open -a *', 'open -na *', 'open -n *', 'open -b *', 'open -g *', 'open -u *', 'open --url*',
  '/usr/bin/open *',
  // Linux and Windows
  'xdg-open *', 'start http*', 'explorer http*', 'cmd /c start *',
  // Commands that open a page as a side effect
  'gh browse*', 'gh * --web*', 'gh * -w', 'gh * -w *', 'python -m webbrowser*', 'python3 -m webbrowser*'
]

export function sessionSettings(mode) {
  if (mode !== 'prefer' && mode !== 'only') return null
  return {
    permissions: {
      allow: ['mcp__session-deck__open_page'],
      deny: [...OPENERS.map((c) => `Bash(${c})`), ...(mode === 'only' ? ['mcp__claude-in-chrome'] : [])]
    }
  }
}
