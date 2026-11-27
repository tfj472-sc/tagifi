export interface PreparedPhoto {
  base64: string
  mimeType: string
  previewUrl: string
}

const blobToBase64 = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '')
    r.onerror = () => reject(r.error ?? new Error('Could not read the photo'))
    r.readAsDataURL(blob)
  })

/** Downscale big phone photos (max 1600px, JPEG) so uploads and vision calls stay small. */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  const previewUrl = URL.createObjectURL(file)
  try {
    const bmp = await createImageBitmap(file)
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
    if (scale < 1 || file.size > 1_500_000 || !/^image\/(jpeg|png|webp)$/.test(file.type)) {
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(bmp.width * scale)
      canvas.height = Math.round(bmp.height * scale)
      canvas.getContext('2d')!.drawImage(bmp, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/jpeg', 0.85))
      if (blob) return { base64: await blobToBase64(blob), mimeType: 'image/jpeg', previewUrl }
    }
  } catch {
    /* fall through to the raw file */
  }
  return { base64: await blobToBase64(file), mimeType: file.type || 'image/jpeg', previewUrl }
}
