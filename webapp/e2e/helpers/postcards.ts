import jsQR from 'jsqr'

export async function inspectExport(blob: Blob) {
  const img = new Image()
  const src = URL.createObjectURL(blob)
  try {
    img.src = src
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = Math.round(canvas.width * img.naturalHeight / img.naturalWidth)
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    const jpeg = new Image()
    jpeg.src = canvas.toDataURL('image/jpeg', 0.72)
    await jpeg.decode()
    ctx.drawImage(jpeg, 0, 0)
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height)
    return {
      width: img.naturalWidth, height: img.naturalHeight,
      decoded: jsQR(data, width, height, { inversionAttempts: 'dontInvert' })?.data ?? null,
    }
  } finally {
    URL.revokeObjectURL(src)
  }
}
