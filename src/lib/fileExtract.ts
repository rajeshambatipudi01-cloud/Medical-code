export interface FileExtractResult {
  text: string;
  sourceType: 'text' | 'pdf' | 'ocr';
  pageCount: number;
}

export async function extractTextFromFile(
  file: File,
  onProgress?: (label: string, percent: number) => void,
): Promise<FileExtractResult> {
  const nameLower = file.name.toLowerCase();

  if (file.type === 'text/plain' || nameLower.endsWith('.txt') || nameLower.endsWith('.md')) {
    onProgress?.('Reading text file', 100);
    return { text: await file.text(), sourceType: 'text', pageCount: 1 };
  }

  if (file.type === 'application/pdf' || nameLower.endsWith('.pdf')) {
    onProgress?.('Loading PDF parser', 15);
    const [pdfjs, workerMod] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
    const buf = await file.arrayBuffer();
    const doc = await pdfjs.getDocument({ data: buf }).promise;
    const pages: string[] = [];

    for (let i = 1; i <= doc.numPages; i += 1) {
      onProgress?.(`Extracting PDF page ${i} of ${doc.numPages}`, Math.round((i / doc.numPages) * 100));
      const page = await doc.getPage(i);
      const tc = await page.getTextContent();
      const lines: string[] = [];
      let lastY: number | null = null;
      let currentLine = '';

      for (const item of tc.items) {
        if (!('str' in item)) continue;
        const y = Array.isArray(item.transform) ? Math.round(item.transform[5]) : null;
        if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = item.str;
        } else {
          currentLine += (currentLine ? ' ' : '') + item.str;
        }
        lastY = y;
      }
      if (currentLine.trim()) lines.push(currentLine.trim());
      pages.push(`[Page ${i}]\n${lines.join('\n')}`);
    }

    return {
      text: pages.join('\n\n'),
      sourceType: 'pdf',
      pageCount: doc.numPages,
    };
  }

  if (file.type.startsWith('image/')) {
    onProgress?.('Starting local OCR', 10);
    const { createWorker } = await import('tesseract.js');
    const worker = await createWorker('eng', 1, {
      logger: (m: { status?: string; progress?: number }) => {
        if (typeof m.progress === 'number') {
          onProgress?.(m.status ? `OCR: ${m.status}` : 'Recognizing text', Math.round(m.progress * 100));
        }
      },
    });
    try {
      const res = await worker.recognize(file);
      return {
        text: `[Page 1]\n${res.data.text.trim()}`,
        sourceType: 'ocr',
        pageCount: 1,
      };
    } finally {
      await worker.terminate();
    }
  }

  throw new Error('Unsupported file type. Upload a .txt, .pdf, or image (.png/.jpg) file.');
}
