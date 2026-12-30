import type { PhotoBookCrop } from '@web-app-demo/contracts'
import sharp from 'sharp'
import { type Box, type Frame, type ReadPhoto, PhotoBookRenderError } from './common'

export type Photo = {
  id: string
  width: number
  height: number
  crop: PhotoBookCrop
  scale: number
}
const full = { x: 0, y: 0, width: 1, height: 1 }
function pixels(crop: PhotoBookCrop, width: number, height: number) {
  const left = Math.min(width - 1, Math.round(crop.x * width))
  const top = Math.min(height - 1, Math.round(crop.y * height))
  return {
    left, top,
    width: Math.max(1, Math.round((crop.x + crop.width) * width) - left),
    height: Math.max(1, Math.round((crop.y + crop.height) * height) - top),
  }
}

async function source(id: string, read: ReadPhoto) {
  const image = sharp(await read(id), { failOn: 'error' })
  const info = await image.metadata()
  if (!['jpeg', 'png', 'webp', 'heif', 'avif'].includes(info.format) || (info.pages ?? 1) !== 1) {
    throw new PhotoBookRenderError('unavailable')
  }
  return { image, ...info.autoOrient }
}

export async function inspect(id: string, read: ReadPhoto, crop = full, scale = 1): Promise<Photo> {
  const info = await source(id, read)
  const { width, height } = pixels(crop, info.width, info.height)
  return { id, width, height, crop, scale }
}

export function fit(photo: Photo, box: Box): Frame {
  const ratio = Math.min(box.width / photo.width, box.height / photo.height) * photo.scale
  const width = ratio * photo.width
  const height = ratio * photo.height
  const ppi = Math.min(photo.width * 25.4 / width, photo.height * 25.4 / height)
  return {
    photoId: photo.id, crop: photo.crop, x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2, width, height, ppi: Math.round(ppi * 1e8) / 1e8,
  }
}

export async function jpeg(frame: Frame, read: ReadPhoto, ppi: number) {
  const { image, width, height } = await source(frame.photoId, read)
  const area = pixels(frame.crop, width, height)
  // A stored plan is valid only for the same oriented source dimensions. The
  // repository also revalidates the source revision, including same-size edits.
  if (area.width !== Math.round(frame.width * frame.ppi / 25.4)
    || area.height !== Math.round(frame.height * frame.ppi / 25.4)) {
    throw new PhotoBookRenderError('unavailable')
  }
  return image.autoOrient().extract(area).resize({
    width: Math.max(1, Math.round(frame.width * ppi / 25.4)), withoutEnlargement: true,
  }).flatten({ background: 'white' }).toColourspace('srgb').jpeg({ quality: 92 }).toBuffer()
}
