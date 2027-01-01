import type { PhotoBookPage } from '@web-app-demo/contracts'
import { photoBookLayout } from '@web-app-demo/contracts'
import { bookFonts } from './preview'
import { leaves, sheetState } from './useSheetTurn'

// Paint only decoded, access-checked images already owned by the mounted editor.
export function texture(root: HTMLElement, page: PhotoBookPage, width: number, draft = false) {
  const sheet = root.querySelector<HTMLElement>('[data-sheet="' + page.number + '"]')
  if (!sheet && !draft) return
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = Math.round(width * page.height / page.width)
  const ctx = canvas.getContext('2d')
  if (!ctx) { release(canvas); return }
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
    if (!img?.naturalWidth) { release(canvas); return }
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

export function release(canvas?: HTMLCanvasElement) {
  if (!canvas) return
  canvas.width = canvas.height = 0
}

export function clearProof(root?: HTMLElement) {
  const proof = root?.querySelector('.book-fold-proof')
  proof?.querySelectorAll('canvas').forEach(release)
  proof?.remove()
}

export function previewPaper(root: HTMLElement, pair: PhotoBookPage[]) {
  clearProof(root)
  const sheets = pair.map(page => texture(root, page, 450, true))
  const [left, right] = sheets
  if (!left || !right) { sheets.forEach(release); return }
  const proof = document.createElement('div')
  proof.ariaHidden = 'true'
  proof.className = 'book-fold-proof'
  proof.append(left, right)
  root.appendChild(proof)
  return proof
}

// A detached canvas can keep its full pixel allocation until WebKit next runs GC.
// Each spread owns exactly one turn and frees every surface before starting another.
const turns = new WeakMap<HTMLElement, () => void>()
export function stopTurn(root: HTMLElement) { turns.get(root)?.() }

type Point = { x: number; y: number }
export function turnPaper(root: HTMLElement, pages: PhotoBookPage[], from: number, to: number,
  corner?: { top: boolean; done: (animate: boolean) => void }) {
  stopTurn(root)
  const last = pages.length - 1
  const next = leaves(to, last)
  const right = to > from
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (reduced && !corner) return
  const rect = root.getBoundingClientRect()
  const w = Math.min(512, Math.ceil(root.clientWidth * Math.min(devicePixelRatio, 2) / 2))
  if (!w || !rect.height) return
  const top = corner?.top ?? false
  let point = { x: 0, y: 0 }
  function track(clientX: number, clientY: number) {
    const x = (right ? rect.right - clientX : clientX - rect.left) * 2 / rect.width
    const y = (top ? clientY - rect.top : rect.bottom - clientY) / rect.height
    const reach = Math.max(1, Math.hypot(x - 1, y * rect.height * 2 / rect.width))
    point = { x: 1 + (x - 1) / reach, y: Math.max(0, Math.min(1, y / reach)) }
  }
  const commitDrag = () => point.x > .42 || point.y > .47
  // Keep the real spread visible when a corner is grabbed before its
  // neighbour is complete. A committed drag gets one normal turn once ready.
  if (corner && next.some(n => sheetState(root.querySelector('[data-sheet="' + n + '"]')) !== 'ready')) {
    const stop = () => { turns.delete(root) }
    turns.set(root, stop)
    return {
      move: track,
      end(cancel: boolean) {
        if (turns.get(root) !== stop) return
        stop()
        if (!cancel && commitDrag()) corner.done(true)
      },
    }
  }
  // Every studio view occupies two fixed slots. The facing endpaper is a
  // visual surface only and never acquires a page number or a print target.
  function side(index: number, rightSide: boolean) {
    const pair = leaves(index, last)
    if (pair.length === 2 || rightSide === (index <= 1)) {
      return texture(root, pages[rightSide ? pair.at(-1)! : index]!, w)
    }
    const page = pages[index]!
    return texture(root, { ...page, frames: [], lines: [] }, w, true)
  }
  const front = side(from, right)
  if (!front) return
  const reverse = side(to, !right)
  const underneath = side(to, right)
  const fixed = side(from, !right)
  const h = front.height
  const canvas = document.createElement('canvas')
  canvas.className = 'book-curl'
  canvas.ariaHidden = 'true'
  canvas.width = 2 * w
  canvas.height = h
  const ctx = canvas.getContext('2d')
  let frame = 0
  let disposed = false
  function dispose() {
    if (disposed) return
    disposed = true
    cancelAnimationFrame(frame)
    turns.delete(root)
    canvas.remove()
    ;[canvas, front, reverse, underneath, fixed].forEach(release)
  }
  if (!ctx || !reverse || !underneath || !fixed) { dispose(); return }
  turns.set(root, dispose)
  root.appendChild(canvas)
  const origin = right ? canvas.width : 0
  const sign = right ? -1 : 1
  // Local coordinates start at the grabbed corner, pointing into the page.
  // Reflect the turned portion across the perpendicular bisector of the drag.
  const draw = ({ x, y }: Point) => {
    ctx.setTransform(sign, 0, 0, top ? 1 : -1, origin, top ? 0 : h)
    const image = (sheet: HTMLCanvasElement | undefined, at: number, back = false) => {
      ctx.save()
      ctx.translate(at, 0)
      if (right !== back) { ctx.translate(w, 0); ctx.scale(-1, 1) }
      if (!top) { ctx.translate(0, h); ctx.scale(1, -1) }
      if (sheet) ctx.drawImage(sheet, 0, 0, w, h)
      else { ctx.fillStyle = pages[to]!.background; ctx.fillRect(0, 0, w, h) }
      ctx.restore()
    }
    image(underneath, 0)
    image(fixed, w)
    const d = Math.max(.001, Math.hypot(x, y))
    const a = Math.atan2(y, x)
    const radius = Math.max(w, h) * 3
    const clip = (fold: boolean) => {
      ctx.translate(x / 2, y / 2)
      ctx.rotate(a)
      ctx.beginPath()
      ctx.rect(fold ? -radius : 0, -radius, radius, 2 * radius)
      ctx.clip()
      ctx.rotate(-a)
      ctx.translate(-x / 2, -y / 2)
    }
    ctx.save()
    clip(false)
    image(front, 0)
    ctx.restore()
    const shade = Math.min(w * .14, d * .36, (2 * w - x) * .35)
    if (shade < .2) {
      // At full extension the shadow vanishes, but the reverse still covers
      // the old stationary page until the editor takes over.
      if (x > w) image(reverse, w)
      return
    }
    ctx.save()
    ctx.translate(x / 2, y / 2)
    ctx.rotate(a)
    const shadow = ctx.createLinearGradient(-shade, 0, shade, 0)
    shadow.addColorStop(0, 'transparent')
    shadow.addColorStop(.52, 'rgba(24,16,10,.32)')
    shadow.addColorStop(1, 'transparent')
    ctx.fillStyle = shadow
    ctx.fillRect(-shade, -radius, 2 * shade, 2 * radius)
    ctx.restore()
    ctx.save()
    ctx.translate(x, y)
    ctx.rotate(2 * a)
    ctx.scale(-1, 1)
    clip(true)
    ctx.beginPath()
    ctx.rect(0, 0, w, h)
    ctx.clip()
    image(reverse, 0, true)
    ctx.translate(x / 2, y / 2)
    ctx.rotate(a)
    const curl = ctx.createLinearGradient(-shade * 2, 0, 0, 0)
    curl.addColorStop(0, 'transparent')
    curl.addColorStop(.58, 'rgba(255,253,241,.34)')
    curl.addColorStop(1, 'rgba(46,27,15,.27)')
    ctx.fillStyle = curl
    ctx.fillRect(-shade * 2, -radius, shade * 2, radius * 2)
    ctx.restore()
  }
  const settle = (commit: boolean) => {
    cancelAnimationFrame(frame)
    const start = performance.now()
    const duration = reduced ? 0 : corner ? 220 : 420
    const paint = (now: number) => {
      if (disposed) return
      const t = duration ? Math.min(1, Math.max(0, (now - start) / duration)) : 1
      if (t >= 1 || !canvas.isConnected) {
        const finish = commit && canvas.isConnected
        dispose()
        if (finish) corner?.done(false)
        return
      }
      const s = corner ? 1 - (1 - t) ** 3 : t * t * (3 - 2 * t)
      draw({ x: point.x * w * (1 - s) + (commit ? 2 * w * s : 0),
        y: point.y * h * (1 - s) + (corner ? 0 : Math.sin(s * Math.PI) * h * .31) })
      frame = requestAnimationFrame(paint)
    }
    paint(start)
  }
  if (!corner) settle(true)
  return {
    move(clientX: number, clientY: number) {
      if (disposed) return
      track(clientX, clientY)
      draw({ x: point.x * w, y: point.y * h })
    },
    end(cancel: boolean) {
      if (!disposed) settle(!cancel && commitDrag())
    },
  }
}
