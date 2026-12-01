/**
 * Markdown made to fit a tile: what LightMarkdown doesn't know would otherwise
 * show as syntax and eat the few lines there are.
 */
export function tileText(text) {
  return String(text ?? '')
    .split(/\r?\n/)
    .filter((line) => !/^\s*(```|~~~)/.test(line) && !/^\s*([-*_]\s*){3,}$/.test(line) && !/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line))
    .map((line) => {
      const row = line.match(/^\s*\|(.*)\|\s*$/)
      if (row) return row[1].split('|').map((cell) => cell.trim()).filter(Boolean).join(' · ')
      return line
        .replace(/^\s*>\s?/, '')
        .replace(/^(\s*[-*]\s+)\[ \]\s+/, '$1☐ ')
        .replace(/^(\s*[-*]\s+)\[x\]\s+/i, '$1☑ ')
    })
    .join('\n')
}
