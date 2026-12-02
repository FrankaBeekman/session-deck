/**
 * Props for a dialog's backdrop: a click on it closes the dialog. A click lands
 * on the nearest element holding both the press and the release, so resizing a
 * dialog from its corner, or selecting text in it, and letting go outside also
 * "clicks" the backdrop. Only a press and a release both on the backdrop count.
 *
 * Kept on the element, not in a closure: the deck re-renders while you click.
 */
export function backdrop(onClose) {
  const on = (e) => e.target === e.currentTarget
  return {
    onPointerDown: (e) => {
      e.currentTarget.dataset.pressed = on(e) ? '1' : ''
    },
    onPointerUp: (e) => {
      e.currentTarget.dataset.released = on(e) ? '1' : ''
    },
    onClick: (e) => {
      const { pressed, released } = e.currentTarget.dataset
      e.currentTarget.dataset.pressed = ''
      if (on(e) && pressed && released) onClose()
    }
  }
}
