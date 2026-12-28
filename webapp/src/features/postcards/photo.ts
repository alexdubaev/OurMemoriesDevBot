export interface Crop {
  zoom: number
  x: number
  y: number
}

export async function localImage(src: string) {
  if (!/^data:image\/(?:jpeg|png|webp);base64,/i.test(src) &&
      !(src.startsWith('blob:') && new URL(src).origin === location.origin)) {
    throw new Error('Выберите снимок на устройстве или в семейном архиве.')
  }
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

export async function preparePhoto(file: Blob, crop?: Crop): Promise<string> {
  if (file.size > 24 * 1024 * 1024 || !/^image\/(?:jpeg|png|webp)$/i.test(file.type)) {
    throw new Error('Выберите JPEG, PNG или WebP до 24 МБ.')
  }
  const src = URL.createObjectURL(file)
  try {
    const image = await localImage(src)
    const { naturalWidth: w, naturalHeight: h } = image
    const span = crop ? Math.min(w, h) / crop.zoom : 0
    const sw = span || w
    const sh = span || h
    const sx = crop ? (w - sw) * crop.x / 100 : 0
    const sy = crop ? (h - sh) * crop.y / 100 : 0
    const canvas = document.createElement('canvas')
    for (const bound of [1200, 960, 720, 540]) {
      const ratio = Math.min(1, bound / Math.max(sw, sh))
      canvas.width = Math.max(1, Math.round(sw * ratio))
      canvas.height = Math.max(1, Math.round(sh * ratio))
      const ctx = canvas.getContext('2d')!
      ctx.fillStyle = '#fff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
      const photo = canvas.toDataURL('image/jpeg', 0.87)
      if (photo.length <= 450 * 1024 * 4 / 3 + 'data:image/jpeg;base64,'.length) return photo
    }
    throw new Error('Выберите меньший снимок.')
  } finally {
    URL.revokeObjectURL(src)
  }
}
