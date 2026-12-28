import { QRCodeMinimal } from '@liquid-js/qrcode-generator/lib/qrcode/QRCodeMinimal.js'

export function groupUrl(url: string) {
  if (!/^https:\/\/test\.memoly\.ru\/api\/v1\/auth\/preview\?wishlist#event=[A-Za-z0-9_-]{43}$/.test(url)) {
    throw new Error('Для QR нужна действующая групповая ссылка на событие.')
  }
  return url
}

function matrix(url: string) {
  const qr = new QRCodeMinimal(0, 'M')
  qr.addData(groupUrl(url))
  qr.make()
  const side = qr.getModuleCount()
  const dots: [number, number][] = []
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) if (qr.isDark(y, x)) dots.push([x + 4, y + 4])
  }
  return { dots, size: side + 8 }
}

export function paintQr(ctx: CanvasRenderingContext2D, url: string, x: number, y: number, width: number) {
  const { dots, size } = matrix(url)
  const pitch = Math.floor(width / size)
  const inset = Math.round((width - pitch * size) / 2)
  ctx.fillStyle = '#fff'
  ctx.fillRect(x, y, width, width)
  ctx.fillStyle = '#000'
  for (const [col, row] of dots) ctx.fillRect(x + inset + pitch * col, y + inset + pitch * row, pitch, pitch)
}

export function png(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) =>
    blob ? resolve(blob) : reject(new Error('Не удалось создать файл. Попробуйте ещё раз.')), 'image/png'))
}

export async function exportQr(url: string, format: 'png' | 'svg' = 'png') {
  if (format === 'svg') {
    // A standalone printable document. No active content, external references or URL metadata.
    const { dots, size } = matrix(url)
    const modules = dots.map(([x, y]) => 'M' + x + ' ' + y + 'h1v1h-1z').join('')
    const xml = '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 ' +
      size + ' ' + size + '" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="' +
      modules + '"/></svg>'
    return new Blob([xml], { type: 'image/svg+xml' })
  }
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1200
  paintQr(canvas.getContext('2d')!, url, 0, 0, canvas.width)
  return png(canvas)
}
