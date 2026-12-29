import { getDocument, PDFWorker, PasswordResponses } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import { attachmentError, attachmentLimits as limits } from "@/lib/attachmentFrame";
import { encodeCanvas, releaseCanvas, type LocalAttachmentIssue } from "./prepareAttachment";

const assets = new URL(import.meta.env.BASE_URL + "pdfjs/", document.baseURI).href;

function needsSpace(previous: TextItem, next: TextItem) {
  if (previous.hasEOL || !previous.str || !next.str || /\s$/.test(previous.str) || /^\s/.test(next.str)) return false;
  const [a, b, , , x, y] = previous.transform;
  const [c, d, , , nextX, nextY] = next.transform;
  const scale = Math.hypot(a, b);
  const nextScale = Math.hypot(c, d);
  if (!scale || !nextScale || previous.dir === "ttb" || next.dir === "ttb"
    || (a * c + b * d) / (scale * nextScale) < 0.99) return false;
  const dx = nextX - x;
  const dy = nextY - y;
  const along = (dx * a + dy * b) / scale;
  const across = Math.abs(dx * b - dy * a) / scale;
  const fontHeight = Math.min(previous.height, next.height);
  return across <= fontHeight * 0.25
    && Math.max(along - previous.width, -along - next.width) > fontHeight * 0.2;
}

export async function readPdf(bytes: Uint8Array<ArrayBuffer>, availablePages: number, signal: AbortSignal) {
  signal.throwIfAborted();
  // Use the app's worker directly. pdf.js otherwise wraps custom-scheme URLs
  // in a blob worker, which requires a different CSP.
  let port: Worker;
  try {
    port = new Worker(assets + "pdf.worker.min.mjs", { type: "module" });
  } catch {
    throw { local: "broken_pdf" satisfies LocalAttachmentIssue };
  }
  const worker = PDFWorker.create({ port, verbosity: 0 });
  let interrupt!: (reason: unknown) => void;
  const stopped = new Promise<never>((_, reject) => { interrupt = reject; });
  const abort = () => interrupt(signal.reason);
  const workerError = () => interrupt({ local: "broken_pdf" satisfies LocalAttachmentIssue });
  const wait = <T,>(work: Promise<T>): Promise<T> => Promise.race([work, stopped]);
  port.addEventListener("error", workerError, { once: true });
  signal.addEventListener("abort", abort, { once: true });
  let task: ReturnType<typeof getDocument> | undefined;
  let opened = false;
  // pdf.js transfers ownership of this buffer to its worker.
  try {
    task = getDocument({
      data: bytes.slice(),
      worker,
      cMapUrl: assets + "cmaps/",
      standardFontDataUrl: assets + "standard_fonts/",
      wasmUrl: assets + "decoders/",
      // The main thread can use XHR for local assets on custom schemes.
      useWorkerFetch: false,
      useWasm: false,
      stopAtErrors: true,
      maxImageSize: 40_000_000,
      disableWorkerRendering: true,
      enableXfa: false,
      useSystemFonts: false,
      isOffscreenCanvasSupported: false,
      isImageDecoderSupported: false,
      verbosity: 0,
    });
    const pdf = await wait(task.promise);
    signal.throwIfAborted();
    if (pdf.numPages > limits.pdfPages || pdf.numPages > availablePages) throw attachmentError("too_many_pages");
    if (pdf.numPages < 1) throw { local: "broken_pdf" satisfies LocalAttachmentIssue };
    opened = true;
    const pictures: Uint8Array[] = [];
    const pieces: string[] = [];
    // Leave one extra code point so Rust records that it shortened the text.
    let remaining = limits.textCharacters + 1;
    function append(value: string) {
      let end = 0;
      for (const character of value) {
        if (remaining === 0) break;
        remaining--;
        end += character.length;
      }
      if (end) pieces.push(value.slice(0, end));
    }
    for (let index = 1; index <= pdf.numPages && (remaining > 0 || index <= limits.pictures); index++) {
      signal.throwIfAborted();
      const page = await wait(pdf.getPage(index));
      try {
        if (remaining > 0) {
          let previous: TextItem | undefined;
          for (const item of (await wait(page.getTextContent())).items) {
            if (remaining === 0) break;
            if (!("str" in item)) continue;
            if (previous && needsSpace(previous, item)) append(" ");
            append(item.str);
            if (item.hasEOL) append("\n");
            previous = item;
          }
          append("\n\n");
        }
        if (index <= limits.pictures) {
          signal.throwIfAborted();
          const canvas = document.createElement("canvas");
          try {
            const original = page.getViewport({ scale: 1 });
            const viewport = page.getViewport({ scale: 1500 / Math.max(original.width, original.height) });
            if (!Number.isFinite(viewport.width) || !Number.isFinite(viewport.height)) throw new Error("Invalid page size");
            canvas.width = Math.max(1, Math.min(1500, Math.ceil(viewport.width)));
            canvas.height = Math.max(1, Math.min(1500, Math.ceil(viewport.height)));
            const render = page.render({ canvas, viewport });
            const cancelRender = () => render.cancel();
            let rendered = false;
            signal.addEventListener("abort", cancelRender, { once: true });
            try {
              await wait(render.promise);
              rendered = true;
              pictures.push(await encodeCanvas(canvas, "image/jpeg", limits.pictureBytes, signal));
            } finally {
              if (!rendered && !signal.aborted) render.cancel();
              signal.removeEventListener("abort", cancelRender);
            }
          } finally {
            releaseCanvas(canvas);
          }
        }
      } finally {
        if (!signal.aborted) page.cleanup();
      }
    }
    return { count: pdf.numPages, text: pieces.join(""), pictures };
  } catch (error) {
    signal.throwIfAborted();
    if ((error as { code?: string } | null)?.code === "chat_attachment") throw error;
    const code = (error as { code?: number } | null)?.code;
    const local: LocalAttachmentIssue = code === PasswordResponses.NEED_PASSWORD || code === PasswordResponses.INCORRECT_PASSWORD
      ? "encrypted_pdf" : opened ? "partial_pdf" : "broken_pdf";
    throw { local };
  } finally {
    signal.removeEventListener("abort", abort);
    port.removeEventListener("error", workerError);
    if (task) {
      // A broken or cancelled worker may never acknowledge destruction.
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        task.destroy().catch(() => {}),
        new Promise<void>(resolve => { timer = setTimeout(resolve, 200); }),
      ]);
      clearTimeout(timer);
    }
    worker.destroy();
    port.terminate();
  }
}
