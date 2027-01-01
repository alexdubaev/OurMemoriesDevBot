import type { PhotoBookPage } from '@web-app-demo/contracts'
import { photoBookLayout } from '@web-app-demo/contracts'
import { bookFonts } from './preview'
import { leaves } from './useSheetTurn'

// Paint only decoded, access-checked images already owned by the mounted editor.
export function texture(root: HTMLElement, page: PhotoBookPage, width: number, draft = false) {
  const sheet = root.querySelector<HTMLElement>('[data-sheet="' + page.number + '"]')
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = Math.round(width * page.height / page.width)
  const ctx = canvas.getContext('2d')
  if (!ctx || (!sheet && !draft)) return
  ctx.scale(width / page.width, canvas.height / page.height)
  ctx.fillStyle = page.background
  ctx.fillRect(0, 0, page.width, page.height)
  const complete = !draft && sheet?.querySelector<HTMLImageElement>(':scope > .book-image img')
  if (complete && complete.naturalWidth) {
    ctx.drawImage(complete, 0, 0, page.width, page.height)
    return canvas
  }
  const slots = Array.from((draft ? root : sheet!).querySelectorAll<HTMLElement>('[data-print]'))
  for (const { photoId, crop, x, y, width: w, height: h } of page.frames) {
    const img = slots.find(s => s.dataset.print === photoId)?.querySelector('img')
    if (!img?.naturalWidth) return
    const { naturalWidth: iw, naturalHeight: ih } = img
    ctx.drawImage(img, crop.x * iw, crop.y * ih, crop.width * iw, crop.height * ih, x, y, w, h)
  }
  for (const line of page.lines) {
    ctx.font = photoBookLayout.millimetres(line.sizePt) + 'px ' + bookFonts[line.font]
    ctx.fillStyle = line.color
    ctx.fillText(line.text, line.x, line.baseline)
  }
  return canvas
}

export function previewPaper(root: HTMLElement, pair: PhotoBookPage[]) {
  const sheets = pair.map(page => texture(root, page, 450, true))
  const [left, right] = sheets
  if (!left || !right) return
  const proof = document.createElement('div')
  proof.ariaHidden = 'true'
  proof.className = 'book-fold-proof'
  proof.append(left, right)
  root.appendChild(proof)
}

export function turnPaper(root: HTMLElement, pages: PhotoBookPage[], from: number, to: number) {
  root.querySelector('.book-curl')?.remove()
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
  const last = pages.length - 1
  const pair = leaves(from, last).length === 2 && leaves(to, last).length === 2
  const direction = to > from ? 1 : -1
  const w = Math.min(900, Math.ceil(root.clientWidth * devicePixelRatio / (pair ? 2 : 1)))
  if (!w) return
  if (!pair) {
    // Animate the outgoing paper independently. Geometry and hit targets
    // of the new sheet must be final on the very first frame.
    const sheet = texture(root, pages[from]!, w)
    if (!sheet) return
    sheet.ariaHidden = 'true'
    sheet.className = 'book-curl book-cover-turn'
    root.appendChild(sheet)
    const flip = sheet.animate([
      { transform: 'perspective(1100px) rotateY(0)' },
      { transform: 'perspective(1100px) rotateY(' + -90 * direction + 'deg)' },
    ], { duration: 260, easing: 'ease-in-out' })
    flip.onfinish = () => sheet.remove()
    return
  }
  const front = texture(root, pages[from + Number(direction > 0)]!, w)
  const back = texture(root, pages[to + Number(direction < 0)]!, w)
  const under = texture(root, pages[from + Number(direction < 0)]!, w)
  if (!front || !back || !under) return
  const h = front.height
  const canvas = document.createElement('canvas')
  canvas.className = 'book-curl'
  canvas.ariaHidden = 'true'
  canvas.width = 2 * w
  canvas.height = 2 * h
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  root.appendChild(canvas)
  ctx.translate(w, h)
  const start = performance.now()
  function paint(now: number) {
    if (!canvas.isConnected || !ctx || !front || !back || !under) return
    const t = Math.min(1, (now - start) / 420)
    if (t >= 1) { canvas.remove(); return }
    const angle = Math.PI * t * t * (3 - 2 * t)
    ctx.clearRect(-w, -h, 2 * w, 2 * h)
    ctx.drawImage(under, direction > 0 ? -w : 0, -h / 2)
    const shade = ctx.createLinearGradient(-w, 0, w, 0)
    shade.addColorStop(0, 'transparent')
    shade.addColorStop(.5, 'rgba(25,15,8,' + (.18 + .26 * Math.sin(angle)) + ')')
    shade.addColorStop(1, 'transparent')
    ctx.fillStyle = shade
    ctx.fillRect(-w, -h / 2, 2 * w, h)
    // Integrate a flexible sheet of constant arc length away from the binding.
    let x = 0, z = 0
    const strips = 96
    for (let i = 0; i < strips; i++) {
      const a = angle + Math.sin(angle) * ((i + .5) / strips - .5) * 1.12
      const dx = Math.cos(a) * w / strips
      const left = direction * x * (1 + z / w * .08)
      x += dx
      z += Math.sin(a) * w / strips
      const right = direction * x * (1 + z / w * .08)
      const height = h * (1 + z / w * .08)
      const sx = (dx * direction >= 0 ? i : strips - i - 1) * w / strips
      const dest: [number, number, number, number] = [Math.min(left, right), -height / 2 - z * .2, Math.abs(right - left) + 1, height]
      ctx.drawImage(dx > 0 ? front : back, sx, 0, w / strips, h, ...dest)
      ctx.fillStyle = 'rgba(34,20,11,' + (.24 * Math.sin(a) ** 2) + ')'
      ctx.fillRect(...dest)
    }
    requestAnimationFrame(paint)
  }
  paint(start)
}
