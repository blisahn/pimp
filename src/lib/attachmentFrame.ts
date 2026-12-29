import type { AttachmentKind, AttachmentReason, ChatAttachmentError } from "./chat";

export const attachmentLimits = {
  files: 10,
  messageBytes: 20_000_000,
  messagePages: 100,
  imageBytes: 3_500_000,
  documentBytes: 10_000_000,
  textBytes: 1_000_000,
  pdfPages: 50,
  pictures: 20,
  pictureBytes: 1_000_000,
  textCharacters: 200_000,
};

export function attachmentError(reason: AttachmentReason): ChatAttachmentError {
  return { code: "chat_attachment", reason };
}

export function attachmentReason(error: unknown): AttachmentReason | undefined {
  if (error && typeof error === "object" && "code" in error) {
    if (error.code === "chat_attachment") return (error as ChatAttachmentError).reason;
  }
}

export function attachmentName(name: string) {
  const leaf = name.split(/[\\/]/).at(-1) ?? "";
  const trimmed = [...leaf.replace(/\p{Cc}/gu, "")].slice(0, 120).join("").trim();
  return trimmed && trimmed !== "." && trimmed !== ".." ? trimmed : "";
}

export function carriesFiles(data?: DataTransfer | null): boolean {
  return !!data && (Array.from(data.types ?? []).includes("Files") || !!data.files?.length);
}

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));

export function attachmentType(bytes: Uint8Array): { kind: AttachmentKind; media_type: string } {
  const image = (media_type: string) => ({ kind: "image" as const, media_type });
  if (bytes[0] === 0x89 && ascii(bytes, 1, "PNG\r\n\x1a\n") && ascii(bytes, 12, "IHDR")) return image("image/png");
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return image("image/jpeg");
  if (ascii(bytes, 0, "GIF87a") || ascii(bytes, 0, "GIF89a")) return image("image/gif");
  if (ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WEBP") && ["VP8 ", "VP8L", "VP8X"].some(tag => ascii(bytes, 12, tag))) {
    return image("image/webp");
  }
  if (ascii(bytes, 0, "%PDF-")) return { kind: "pdf", media_type: "application/pdf" };
  if (ascii(bytes, 0, "PK\x03\x04") || ascii(bytes, 0, "PK\x05\x06")) {
    return { kind: "document", media_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" };
  }
  return { kind: "text", media_type: "text/plain" };
}

export function checkText(bytes: Uint8Array) {
  if (bytes.includes(0)) throw attachmentError("unsupported_type");
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw attachmentError("unsupported_type");
  }
}

export interface AttachmentHeader {
  name: string;
  size: number;
  page_count?: number;
  text?: string;
  pages: number[];
}
const headerLimit = 2 * 1024 * 1024;
const frameLimit = 4 + headerLimit + attachmentLimits.documentBytes + attachmentLimits.pictures * attachmentLimits.pictureBytes;

export function packAttachment(name: string, data: Uint8Array, pdf?: { count: number; text: string; pictures: Uint8Array[] }) {
  const header: AttachmentHeader = {
    name, size: data.byteLength, page_count: pdf?.count, text: pdf?.text,
    pages: pdf?.pictures.map(picture => picture.byteLength) ?? [],
  };
  const encoded = new TextEncoder().encode(JSON.stringify(header));
  const total = 4 + encoded.byteLength + data.byteLength + header.pages.reduce((sum, size) => sum + size, 0);
  if (encoded.byteLength > headerLimit || total > frameLimit) throw attachmentError("too_large");
  const frame = new Uint8Array(total);
  new DataView(frame.buffer).setUint32(0, encoded.byteLength, true);
  frame.set(encoded, 4);
  let at = 4 + encoded.byteLength;
  for (const bytes of [data, ...pdf?.pictures ?? []]) {
    frame.set(bytes, at);
    at += bytes.byteLength;
  }
  return frame;
}

export function unpackAttachment(frame: Uint8Array) {
  if (frame.byteLength > frameLimit) throw attachmentError("too_large");
  if (frame.byteLength < 4) throw attachmentError("invalid_frame");
  const length = new DataView(frame.buffer, frame.byteOffset, 4).getUint32(0, true);
  if (length > headerLimit || 4 + length > frame.byteLength) throw attachmentError("invalid_frame");
  let header: AttachmentHeader;
  try {
    header = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(frame.subarray(4, 4 + length)));
  } catch {
    throw attachmentError("invalid_frame");
  }
  if (!header || typeof header.name !== "string" || !Array.isArray(header.pages)
    || [header.size, ...header.pages].some(size => !Number.isSafeInteger(size) || size < 0)) {
    throw attachmentError("invalid_frame");
  }
  if (header.pages.length > attachmentLimits.pictures) throw attachmentError("too_many_pages");
  let at = 4 + length;
  const take = (size: number) => {
    if (at + size > frame.byteLength) throw attachmentError("invalid_frame");
    const bytes = frame.subarray(at, at + size);
    at += size;
    return bytes;
  };
  const data = take(header.size);
  const pictures = header.pages.map(take);
  if (at !== frame.byteLength) throw attachmentError("invalid_frame");
  return { header, data, pictures };
}
