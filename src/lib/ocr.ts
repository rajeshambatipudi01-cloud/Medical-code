const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/bmp',
]);

const MAX_IMAGE_BYTES = 12 * 1024 * 1024; // 12 MB safety cap for mobile browsers

export function isSupportedImageFile(file: File): boolean {
  if (ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase())) return true;
  return /\.(png|jpe?g|webp|bmp)$/i.test(file.name);
}

export async function extractTextFromImageFile(
  file: File,
  onProgress?: (label: string, percent: number) => void,
): Promise<string> {
  if (!isSupportedImageFile(file)) {
    throw new Error('Upload a PNG, JPG, WebP, or BMP image for OCR.');
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error('Image is too large (max 12 MB). Crop or compress it and try again.');
  }

  onProgress?.('Loading OCR engine…', 5);
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', 1, {
    logger: (msg: { status?: string; progress?: number }) => {
      if (typeof msg.progress === 'number') {
        const pct = Math.min(99, Math.max(5, Math.round(msg.progress * 100)));
        const label =
          msg.status === 'recognizing text'
            ? 'Reading chart text…'
            : msg.status === 'loading language traineddata'
              ? 'Loading English OCR model…'
              : 'Preparing OCR…';
        onProgress?.(label, pct);
      }
    },
  });

  try {
    const result = await worker.recognize(file);
    const cleaned = (result.data.text ?? '').replace(/\r\n/g, '\n').trim();
    if (!cleaned) {
      throw new Error('No readable text detected in that image. Try a clearer, well-lit photo.');
    }
    onProgress?.('Done', 100);
    return cleaned;
  } finally {
    await worker.terminate();
  }
}
