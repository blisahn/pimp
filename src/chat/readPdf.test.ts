import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { readPdf } from "./readPdf";
import { prepareAttachment } from "./prepareAttachment";
import { unpackAttachment } from "@/lib/attachmentFrame";

const pdfjs = vi.hoisted(() => ({
  getDocument: vi.fn(),
  createWorker: vi.fn(),
}));
vi.mock("pdfjs-dist/legacy/build/pdf.mjs", () => ({
  getDocument: pdfjs.getDocument,
  PDFWorker: { create: pdfjs.createWorker },
  PasswordResponses: { NEED_PASSWORD: 1, INCORRECT_PASSWORD: 2 },
}));

const terminate = vi.fn();
const destroyWorker = vi.fn();
const destroy = vi.fn(async () => {});
const workerURLs: string[] = [];
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xd9]);
const source = new TextEncoder().encode("%PDF-1.7\nfictional");
beforeEach(() => {
  vi.clearAllMocks();
  workerURLs.length = 0;
  vi.stubGlobal("Worker", class extends EventTarget {
    terminate = terminate;
    constructor(url: string) {
      super();
      workerURLs.push(url);
    }
  });
  pdfjs.createWorker.mockReturnValue({ destroy: destroyWorker });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function pdf(pages: number) {
  const canvases: HTMLCanvasElement[] = [];
  const getTextContent = vi.fn(async () => ({ items: [{ str: "Fictional page", hasEOL: true }] }));
  const render = vi.fn(({ canvas }: { canvas: HTMLCanvasElement }) => {
    expect(Math.max(canvas.width, canvas.height)).toBe(1500);
    canvases.push(canvas);
    return { promise: Promise.resolve(), cancel: vi.fn() };
  });
  const cleanup = vi.fn();
  const getPage = vi.fn(async () => ({
    getViewport: ({ scale }: { scale: number }) => ({ width: 720 * scale, height: 960 * scale }),
    getTextContent,
    render,
    cleanup,
  }));
  pdfjs.getDocument.mockReturnValue({ promise: Promise.resolve({ numPages: pages, getPage }), destroy });
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob([jpeg], { type: "image/jpeg" })));
  return { canvases, getTextContent, getPage, render, cleanup };
}

test("PDFs use local worker resources, carry original bytes and text, and release the first 20 pictures", async () => {
  const { canvases, getTextContent, render, cleanup } = pdf(21);
  const file = new File([source], "fictional guide.txt");
  const frame = await prepareAttachment(file, 20_000_000, 100, new AbortController().signal);
  const { header, data, pictures } = unpackAttachment(frame);
  expect([...data]).toEqual([...source]);
  expect(header.page_count).toBe(21);
  expect(header.text?.match(/Fictional page/g)).toHaveLength(21);
  expect(getTextContent).toHaveBeenCalledTimes(21);
  expect(render).toHaveBeenCalledTimes(20);
  expect(pictures).toHaveLength(20);
  expect(cleanup).toHaveBeenCalledTimes(21);
  expect(canvases.every(canvas => canvas.width === 0 && canvas.height === 0)).toBe(true);
  expect(workerURLs).toEqual([new URL("/pdfjs/pdf.worker.min.mjs", document.baseURI).href]);
  expect(pdfjs.getDocument).toHaveBeenCalledWith(expect.objectContaining({
    cMapUrl: new URL("/pdfjs/cmaps/", document.baseURI).href,
    standardFontDataUrl: new URL("/pdfjs/standard_fonts/", document.baseURI).href,
    wasmUrl: new URL("/pdfjs/decoders/", document.baseURI).href,
    useWasm: false, enableXfa: false, useWorkerFetch: false,
    maxImageSize: 40_000_000, stopAtErrors: true,
  }));
  expect(pdfjs.getDocument.mock.calls[0]![0]).not.toHaveProperty("url");
  expect(destroy).toHaveBeenCalledOnce();
  expect(destroyWorker).toHaveBeenCalledOnce();
  expect(terminate).toHaveBeenCalledOnce();
});

test.each([[51, 100], [20, 19]])("rejects a %i-page PDF before rendering when %i pages remain", async (count, remaining) => {
  const { getPage } = pdf(count);
  await expect(readPdf(source, remaining, new AbortController().signal)).rejects.toMatchObject({ reason: "too_many_pages" });
  expect(getPage).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
  expect(terminate).toHaveBeenCalledOnce();
});

test.each([
  [{ code: 1 }, "encrypted_pdf"],
  [{ name: "InvalidPDFException" }, "broken_pdf"],
])("distinguishes a password-protected PDF from a broken PDF", async (error, local) => {
  pdfjs.getDocument.mockImplementation(() => ({ promise: Promise.reject(error), destroy }));
  await expect(readPdf(source, 100, new AbortController().signal)).rejects.toEqual({ local });
  expect(destroy).toHaveBeenCalledOnce();
  expect(terminate).toHaveBeenCalledOnce();
});

test("removal during rendering cancels work and releases the canvas and worker", async () => {
  const { render } = pdf(1);
  const cancel = vi.fn();
  let began!: (canvas: HTMLCanvasElement) => void;
  const rendered = new Promise<HTMLCanvasElement>(resolve => { began = resolve; });
  render.mockImplementation(({ canvas }) => {
    began(canvas);
    return { promise: new Promise(() => {}), cancel };
  });
  const controller = new AbortController();
  const loading = readPdf(source, 100, controller.signal);
  const canvas = await rendered;
  controller.abort();
  await expect(loading).rejects.toHaveProperty("name", "AbortError");
  expect(cancel).toHaveBeenCalledOnce();
  expect(canvas.width).toBe(0);
  expect(destroy).toHaveBeenCalledOnce();
  expect(terminate).toHaveBeenCalledOnce();
});

test("a PDF with an unreadable page gives repair instructions and releases resources", async () => {
  const { render } = pdf(1);
  const canvasRelease = vi.fn();
  render.mockImplementation(({ canvas }) => {
    canvasRelease.mockImplementation(() => canvas.width);
    return { promise: Promise.reject(new Error("Image exceeded maximum allowed size")), cancel: vi.fn() };
  });
  await expect(readPdf(source, 100, new AbortController().signal)).rejects.toEqual({ local: "partial_pdf" });
  expect(canvasRelease()).toBe(0);
  expect(destroy).toHaveBeenCalledOnce();
  expect(terminate).toHaveBeenCalledOnce();
});

test("PDF text preserves adjacent fragments and separates columns without an explicit space", async () => {
  const { getTextContent } = pdf(1);
  const item = (str: string, x: number, y: number, width: number, hasEOL = false) => ({
    str, width, height: 12, dir: "ltr", transform: [12, 0, 0, 12, x, y], hasEOL,
  });
  getTextContent.mockResolvedValue({ items: [
    item("apply@", 72, 700, 41), item("example.org", 113, 700, 70),
    item("Deadline", 300, 700, 40, true),
    item("1 ", 72, 680, 9), item("May", 81, 680, 20),
  ] });
  const { text } = await readPdf(source, 100, new AbortController().signal);
  expect(text).toBe("apply@example.org Deadline\n1 May\n\n");
});

test("retains PNG transparency and detects false types and per-file limits", async () => {
  const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const close = vi.fn();
  vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 1, height: 1, close })));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage: vi.fn(), getImageData: () => ({ data: [0, 0, 0, 10] }),
  } as unknown as CanvasRenderingContext2D);
  const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new Blob([png], { type: "image/png" })));
  const signal = new AbortController().signal;
  const photo = await prepareAttachment(new File([png], "fake.txt"), 20_000_000, 100, signal);
  expect(toBlob).toHaveBeenCalledWith(expect.anything(), "image/png", undefined);
  expect(unpackAttachment(photo).data).toEqual(png);
  expect(close).toHaveBeenCalledOnce();
  const text = await prepareAttachment(new File(["fictional text"], "fake.pdf"), 20_000_000, 100, signal);
  expect(unpackAttachment(text).header.page_count).toBeUndefined();
  const oversized = new File([new Uint8Array(1_000_001).fill(97)], "large.txt");
  const slices = vi.spyOn(oversized, "slice");
  await expect(prepareAttachment(oversized, 20_000_000, 100, signal)).rejects.toMatchObject({ reason: "too_large" });
  expect(slices.mock.calls).toEqual([[0, 16]]);
  await expect(prepareAttachment(new File([new Uint8Array([1, 0, 2])], "fake.pdf"), 20_000_000, 100, signal))
    .rejects.toMatchObject({ reason: "unsupported_type" });
});
