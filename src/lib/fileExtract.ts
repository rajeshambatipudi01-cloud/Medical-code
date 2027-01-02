export interface FileExtractResult {
  text: string;
  sourceType: 'text' | 'pdf' | 'ocr';
  pageCount: number;
  ocrPages?: number;
}

export const ACCEPTED_DOC_EXTENSIONS = '.txt,.md,.csv,.json,.rtf,.pdf,image/*,.tif,.tiff,.bmp,.webp';

const MAX_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safety cap
const SCANNED_PDF_TEXT_THRESHOLD = 25;

function stripRtf(raw: string): string {
  return raw
    .replace(/\\par[d]?\b/gi, '\n')
    .replace(/\\line\b/gi, '\n')
    .replace(/\\tab\b/gi, '\t')
    .replace(/\\'([0-9a-f]{2})/gi, (_m, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\{\\(?:fonttbl|colortbl|stylesheet|info|pict|object)[^{}]*(?:\{[^{}]*\}[^{}]*)*\}/gi, '')
    .replace(/\\[a-z]+-?\d* ?/gi, '')
    .replace(/[{}]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(?:png|jpe?g|webp|bmp|gif|tiff?)$/i.test(file.name);
}

function isPdfFile(file: File): boolean {
  return file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
}

function isTextFile(file: File): boolean {
  if (
    file.type === 'text/plain' ||
    file.type === 'text/markdown' ||
    file.type === 'text/csv' ||
    file.type === 'application/json' ||
    file.type === 'application/rtf' ||
    file.type === 'text/rtf'
  ) {
    return true;
  }
  return /\.(?:txt|md|csv|json|rtf)$/i.test(file.name);
}

async function createOcrWorker(onProgress?: (label: string, percent: number) => void, basePct = 0, spanPct = 100) {
  const { createWorker } = await import('tesseract.js');
  return createWorker('eng', 1, {
    logger: (m: { status?: string; progress?: number }) => {
      if (typeof m.progress === 'number') {
        const pct = Math.min(99, Math.round(basePct + m.progress * spanPct));
        onProgress?.(m.status ? `OCR: ${m.status}` : 'Recognizing text', pct);
      }
    },
  });
}

export async function extractTextFromFile(
  file: File,
  onProgress?: (label: string, percent: number) => void,
  options?: { forceOcr?: boolean },
): Promise<FileExtractResult> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`"${file.name}" exceeds the 25 MB browser extraction limit.`);
  }

  const nameLower = file.name.toLowerCase();

  if (isTextFile(file)) {
    onProgress?.('Reading text file', 100);
    const raw = await file.text();
    const text = nameLower.endsWith('.rtf') ? stripRtf(raw) : raw;
    return { text: text.trim(), sourceType: 'text', pageCount: 1 };
  }

  if (isPdfFile(file)) {
    onProgress?.('Loading PDF parser', 10);
    const [pdfjs, workerMod] = await Promise.all([
      import('pdfjs-dist'),
      import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
    ]);
    pdfjs.GlobalWorkerOptions.workerSrc = workerMod.default;
    const buf = await file.arrayBuffer();
    const doc = await pdfjs.getDocument({ data: buf }).promise;
    const pages: string[] = [];
    let ocrPages = 0;
    let ocrWorker: Awaited<ReturnType<typeof createOcrWorker>> | null = null;

    try {
      for (let i = 1; i <= doc.numPages; i += 1) {
        const pageStartPct = Math.round(((i - 1) / doc.numPages) * 90) + 10;
        const pageSpanPct = Math.max(5, Math.round(90 / doc.numPages));
        onProgress?.(`Reading PDF page ${i} of ${doc.numPages}`, pageStartPct);

        const page = await doc.getPage(i);
        let embeddedText = '';

        if (!options?.forceOcr) {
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
          embeddedText = lines.join('\n').trim();
        }

        if (options?.forceOcr || embeddedText.length < SCANNED_PDF_TEXT_THRESHOLD) {
          onProgress?.(`Scanned PDF page ${i} of ${doc.numPages} — running local OCR`, pageStartPct);
          if (!ocrWorker) {
            ocrWorker = await createOcrWorker(undefined);
          }
          const viewport = page.getViewport({ scale: 2.0 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.ceil(viewport.width));
          canvas.height = Math.max(1, Math.ceil(viewport.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            pages.push(`[Page ${i}]\n${embeddedText}`);
            continue;
          }
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvas, canvasContext: ctx, viewport }).promise;
          const ocrRes = await ocrWorker.recognize(canvas);
          const ocrText = ocrRes.data.text.trim();
          ocrPages += 1;
          onProgress?.(`OCR complete for page ${i} of ${doc.numPages}`, Math.min(99, pageStartPct + pageSpanPct));
          pages.push(`[Page ${i}]\n${ocrText || embeddedText}`);
          canvas.width = 0;
          canvas.height = 0;
        } else {
          pages.push(`[Page ${i}]\n${embeddedText}`);
        }
      }
    } finally {
      if (ocrWorker) {
        await ocrWorker.terminate();
      }
    }

    onProgress?.('Done', 100);
    return {
      text: pages.join('\n\n'),
      sourceType: ocrPages > 0 ? 'ocr' : 'pdf',
      pageCount: doc.numPages,
      ocrPages,
    };
  }

  if (isImageFile(file)) {
    onProgress?.('Starting local OCR', 10);
    const worker = await createOcrWorker(onProgress, 10, 88);
    try {
      const res = await worker.recognize(file);
      onProgress?.('OCR complete', 100);
      return {
        text: `[Page 1]\n${res.data.text.trim()}`,
        sourceType: 'ocr',
        pageCount: 1,
        ocrPages: 1,
      };
    } finally {
      await worker.terminate();
    }
  }

  throw new Error('Unsupported file type. Upload a PDF, image (.png/.jpg/.webp/.tiff/.bmp), or text (.txt/.md/.csv/.json/.rtf) file.');
}

export async function extractTextFromFiles(
  files: File[],
  onProgress?: (label: string, percent: number) => void,
  options?: { forceOcr?: boolean },
): Promise<FileExtractResult> {
  if (files.length === 0) {
    throw new Error('No files selected.');
  }
  if (files.length === 1) {
    return extractTextFromFile(files[0], onProgress, options);
  }

  const chunks: string[] = [];
  let totalPages = 0;
  let totalOcrPages = 0;
  let anyPdf = false;
  let anyOcr = false;

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const basePct = Math.round((i / files.length) * 100);
    const spanPct = Math.max(10, Math.round(100 / files.length));
    const res = await extractTextFromFile(
      file,
      (label, pct) => {
        onProgress?.(`[${i + 1}/${files.length}] ${file.name}: ${label}`, Math.min(99, Math.round(basePct + (pct / 100) * spanPct)));
      },
      options,
    );
    chunks.push(`--- ${file.name} ---\n${res.text}`);
    totalPages += res.pageCount;
    totalOcrPages += res.ocrPages ?? 0;
    if (res.sourceType === 'pdf') anyPdf = true;
    if (res.sourceType === 'ocr') anyOcr = true;
  }

  onProgress?.('All files extracted', 100);
  return {
    text: chunks.join('\n\n'),
    sourceType: anyOcr ? 'ocr' : anyPdf ? 'pdf' : 'text',
    pageCount: totalPages,
    ocrPages: totalOcrPages,
  };
}
