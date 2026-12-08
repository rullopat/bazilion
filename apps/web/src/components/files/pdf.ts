// PDFs drawn in the page by pdf.js (BAZ-129), loaded the first time a PDF comes into sight. A PDF
// is read in the parts a page needs (`Range`), nothing ahead of them; one worker serves every PDF
// on the page. pdf.js draws pages and runs nothing of a PDF's own: its scripting lives in its
// viewer, which is not used here. It fetches only the PDF's address on this site: no fonts, maps
// or decoders from elsewhere, so a PDF that needs them draws with the fonts the browser has.

import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'

type PdfJs = typeof import('pdfjs-dist')

let library: Promise<{ lib: PdfJs; worker: InstanceType<PdfJs['PDFWorker']> }> | null = null

function load() {
  library ??= Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]).then(([lib, worker]) => {
    lib.GlobalWorkerOptions.workerSrc = worker.default
    return { lib, worker: new lib.PDFWorker({ verbosity: lib.VerbosityLevel.ERRORS }) }
  })
  // A failed load (the network went) is tried again the next time.
  library.catch(() => {
    library = null
  })
  return library
}

/** Open the PDF at `url`; the caller lets it go (`loadingTask.destroy()`) once done with it. */
export async function openPdf(url: string, signal: AbortSignal): Promise<PDFDocumentProxy> {
  const { lib, worker } = await load()
  signal.throwIfAborted()
  const task = lib.getDocument({
    url,
    worker,
    // Only the parts the pages drawn need.
    disableAutoFetch: true,
    disableStream: true,
    // Decoders in WebAssembly would need the page's policy to allow compiling code.
    useWasm: false,
    enableXfa: false,
    // Pages are drawn here; a worker of its own per PDF would be one more script to serve.
    disableWorkerRendering: true,
    verbosity: lib.VerbosityLevel.ERRORS,
  })
  const stop = () => void task.destroy()
  signal.addEventListener('abort', stop, { once: true })
  try {
    return await task.promise
  } catch (error) {
    stop()
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/**
 * Draw `page` into `canvas`, `width` CSS pixels wide, sharp on this screen. Resolves when it is
 * drawn; a draw stopped by `signal` rejects.
 */
export async function drawPage(
  page: PDFPageProxy,
  canvas: HTMLCanvasElement,
  width: number,
  signal: AbortSignal,
): Promise<void> {
  const base = page.getViewport({ scale: 1 })
  const ratio = window.devicePixelRatio || 1
  const viewport = page.getViewport({ scale: (width / base.width) * ratio })
  canvas.width = Math.max(1, Math.floor(viewport.width))
  canvas.height = Math.max(1, Math.floor(viewport.height))
  const task = page.render({ canvas, viewport })
  const stop = () => task.cancel()
  signal.addEventListener('abort', stop, { once: true })
  try {
    await task.promise
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** A draw or a load stopped because its view went: nothing to tell the reader. */
export function wasStopped(error: unknown, signal: AbortSignal): boolean {
  return (
    signal.aborted ||
    (error instanceof Error &&
      (error.name === 'RenderingCancelledException' || error.name === 'AbortException'))
  )
}
