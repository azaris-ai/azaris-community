import { useEffect, useState } from 'react'

// Below this the difference is the browser's own bars, not a keyboard.
const keyboardMin = 120

/** The height left above the on-screen keyboard, while it is up. iPhone
 * Safari keeps the page at full height and scrolls it, which hides the
 * message box behind the keys, so the frame takes this height instead. */
export function useKeyboardHeight() {
  const [height, setHeight] = useState<number>()
  useEffect(() => {
    const view = window.visualViewport
    if (!view) return
    let frame = 0
    function update() {
      // Zooming in also shrinks the visible area. That is not a keyboard.
      const open = view!.scale <= 1.01 && window.innerHeight - view!.height > keyboardMin
      setHeight(open ? Math.round(view!.height) : undefined)
      if (open && (window.scrollY || view!.offsetTop)) window.scrollTo(0, 0)
    }
    function schedule() {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(update)
    }
    view.addEventListener('resize', schedule)
    view.addEventListener('scroll', schedule)
    window.addEventListener('scroll', schedule)
    update()
    return () => {
      cancelAnimationFrame(frame)
      view.removeEventListener('resize', schedule)
      view.removeEventListener('scroll', schedule)
      window.removeEventListener('scroll', schedule)
    }
  }, [])
  return height
}
