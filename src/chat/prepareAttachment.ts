import { attachmentError, attachmentLimits as limits, attachmentName, attachmentType, checkText, packAttachment } from "@/lib/attachmentFrame";
import { currentMessages } from "@/lib/i18n/messages";

export type LocalAttachmentIssue = "unreadable_image" | "broken_pdf" | "partial_pdf" | "encrypted_pdf" | "read_failed";

export function readBytes(blob: Blob, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const abort = () => reader.abort();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.onabort = () => reject(signal.reason);
    reader.onloadend = () => signal.removeEventListener("abort", abort);
    signal.addEventListener("abort", abort, { once: true });
    reader.readAsArrayBuffer(blob);
  });
}

export function releaseCanvas(canvas: HTMLCanvasElement) {
  canvas.width = canvas.height = 0;
}

function encoded(canvas: HTMLCanvasElement, media: string, signal: AbortSignal, quality?: number) {
  signal.throwIfAborted();
  return new Promise<Blob>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    try {
      canvas.toBlob(blob => {
        signal.removeEventListener("abort", abort);
        if (blob?.type === media) resolve(blob);
        else reject(new Error("Canvas encoding failed"));
      }, media, quality);
    } catch (error) {
      signal.removeEventListener("abort", abort);
      reject(error);
    }
  });
}

export async function encodeCanvas(canvas: HTMLCanvasElement, media: string, limit: number, signal: AbortSignal) {
  let source = canvas;
  try {
    for (;;) {
      for (const quality of media === "image/jpeg" ? [0.88, 0.72, 0.56] : [undefined]) {
        signal.throwIfAborted();
        const blob = await encoded(source, media, signal, quality);
        if (blob.size <= limit) return await readBytes(blob, signal);
      }
      const smaller = document.createElement("canvas");
      smaller.width = Math.max(1, Math.floor(source.width * 0.75));
      smaller.height = Math.max(1, Math.floor(source.height * 0.75));
      if (smaller.width === source.width && smaller.height === source.height) throw attachmentError("too_large");
      try {
        const context = smaller.getContext("2d");
        if (!context) throw new Error("Canvas unavailable");
        context.drawImage(source, 0, 0, smaller.width, smaller.height);
      } catch (error) {
        releaseCanvas(smaller);
        throw error;
      }
      if (source !== canvas) releaseCanvas(source);
      source = smaller;
    }
  } finally {
    if (source !== canvas) releaseCanvas(source);
  }
}

async function imageSource(blob: Blob, signal: AbortSignal) {
  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" }).catch(() => undefined);
    if (bitmap) return { image: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  signal.throwIfAborted();
  const url = URL.createObjectURL(blob);
  const image = new Image();
  const close = () => { image.removeAttribute("src"); URL.revokeObjectURL(url); };
  const abort = () => image.removeAttribute("src");
  signal.addEventListener("abort", abort, { once: true });
  try {
    image.src = url;
    await image.decode();
    return { image, width: image.naturalWidth, height: image.naturalHeight, close };
  } catch (error) {
    close();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

async function redrawImage(file: Blob, media: string, signal: AbortSignal) {
  // Give WebKit the detected format even when the picker reported a misleading one.
  const source = await imageSource(file.slice(0, file.size, media), signal);
  const canvas = document.createElement("canvas");
  try {
    signal.throwIfAborted();
    if (!source.width || !source.height) throw new Error("Empty image");
    const scale = Math.min(1, 2000 / Math.max(source.width, source.height));
    canvas.width = Math.max(1, Math.round(source.width * scale));
    canvas.height = Math.max(1, Math.round(source.height * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Canvas unavailable");
    context.drawImage(source.image, 0, 0, canvas.width, canvas.height);
    let transparent = false;
    if (media !== "image/jpeg") {
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] !== 255) { transparent = true; break; }
      }
    }
    return await encodeCanvas(canvas, transparent ? "image/png" : "image/jpeg", limits.imageBytes, signal);
  } finally {
    source.close();
    releaseCanvas(canvas);
  }
}

export async function prepareAttachment(file: File, availableBytes: number, availablePages: number, signal: AbortSignal) {
  if (file.size > availableBytes) throw attachmentError("too_large");
  const name = attachmentName(file.name) || currentMessages().chatFiles.unnamed;
  const signature = await readBytes(file.slice(0, 16), signal);
  const type = attachmentType(signature);
  if (type.kind === "image") {
    let bytes;
    try {
      bytes = await redrawImage(file, type.media_type, signal);
    } catch (error) {
      signal.throwIfAborted();
      if ((error as { code?: string } | null)?.code === "chat_attachment") throw error;
      throw { local: "unreadable_image" satisfies LocalAttachmentIssue };
    }
    if (bytes.byteLength > availableBytes) throw attachmentError("too_large");
    return packAttachment(name, bytes);
  }

  const isoImage = new TextDecoder().decode(signature.subarray(4, 12));
  if (type.kind === "text" && ((file.type.startsWith("image/") && signature.includes(0))
    || /^ftyp(?:heic|heix|hevc|hevx|mif1|msf1|avif|avis)$/.test(isoImage))) {
    throw { local: "unreadable_image" satisfies LocalAttachmentIssue };
  }
  if (file.size > (type.kind === "text" ? limits.textBytes : limits.documentBytes)) throw attachmentError("too_large");
  const bytes = await readBytes(file, signal);
  let pdf;
  if (type.kind === "text") {
    try {
      checkText(bytes);
    } catch (error) {
      if (file.type.startsWith("image/")) throw { local: "unreadable_image" satisfies LocalAttachmentIssue };
      throw error;
    }
  } else if (type.kind === "pdf") {
    const { readPdf } = await import("./readPdf");
    pdf = await readPdf(bytes, availablePages, signal);
  }
  signal.throwIfAborted();
  return packAttachment(name, bytes, pdf);
}
