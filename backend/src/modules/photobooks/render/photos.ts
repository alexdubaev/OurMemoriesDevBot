import { photoBookLayout } from '@web-app-demo/contracts'
import sharp from 'sharp'
import { type Frame, type ReadPhoto, PhotoBookRenderError } from './common'

export type Photo = photoBookLayout.Photo
const { full, pixels } = photoBookLayout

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
  return { id, width, height, crop, scale, source: { width: info.width, height: info.height } }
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
