import { useEffect } from 'react'

const count = (n: number) => n > 99 ? '99+' : String(n)
const icons = () => [...document.querySelectorAll<HTMLLinkElement>('link[rel~=icon]')]
let originals: string[] | undefined

async function badge(source: string, n: number) {
  const image = new Image()
  image.src = source
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 64
  const draw = canvas.getContext('2d')!
  draw.drawImage(image, 0, 0, 64, 64)
  const label = count(n), long = label.length > 2
  const radius = long ? 20 : 17, middle = 63 - radius
  draw.beginPath()
  draw.arc(middle, middle, radius, 0, Math.PI * 2)
  draw.fillStyle = '#e5484d'
  draw.fill()
  draw.lineWidth = 3
  draw.strokeStyle = draw.fillStyle = '#ffffff'
  draw.stroke()
  draw.font = `bold ${long ? 18 : 22}px -apple-system, "Segoe UI", Helvetica, Arial, sans-serif`
  draw.textAlign = 'center'
  draw.textBaseline = 'middle'
  draw.fillText(label, middle, middle + 1)
  return canvas.toDataURL('image/png')
}

/** Show the unread count on the browser tab. Zero puts everything back. */
export function useTabCount(n: number) {
  useEffect(() => {
    originals ??= icons().map(link => link.href)
    document.title = (n ? `(${count(n)}) ` : '') + document.title.replace(/^\(\d+\+?\) /, '')
    if (!n) {
      icons().forEach((link, i) => { if (originals![i]) link.href = originals![i] })
      return
    }
    let current = true
    const source = originals.find(href => /\.png(\?|$)/.test(href)) ?? originals[0]
    if (source) badge(source, n).then(data => {
      if (current) icons().forEach(link => { link.href = data })
    }).catch(() => { /* The title still says it. */ })
    return () => { current = false }
  }, [n])
}
