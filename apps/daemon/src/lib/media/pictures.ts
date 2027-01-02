// A picture an Agent names for a model to read: taken up to the largest one sent, and refused
// past it, or as another kind of file, in words the Agent can act on.

import { ContainedFileError } from '../../runtime/safe-files.ts'
import { MAX_PICTURE_BYTES, type PictureType, pictureType } from '../../runtime/tools/pictures.ts'

/**
 * The picture at `path` as the image models take one: PNG, JPEG or WebP, up to 25 MiB. `read`
 * is given that limit, and a reader that refuses the file past it is worded here, so that the
 * Agent reads the same whether its files are on the host or in a container.
 */
export function modelPicture(
  path: string,
  read: (maxBytes: number) => Buffer,
): { bytes: Buffer; type: PictureType } {
  const tooLarge = () => new Error(`${path} is larger than 25 MiB`)
  let bytes: Buffer
  try {
    bytes = read(MAX_PICTURE_BYTES)
  } catch (error) {
    if (error instanceof ContainedFileError && error.reason === 'too_large') throw tooLarge()
    throw error
  }
  if (bytes.length > MAX_PICTURE_BYTES) throw tooLarge()
  const type = pictureType(bytes)
  // The image models take these three; a GIF is not one of them.
  if (!type || type.mimeType === 'image/gif')
    throw new Error(`${path} is not a PNG, JPEG or WebP picture`)
  return { bytes, type }
}
