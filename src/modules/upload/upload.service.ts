import { env } from "../../config/env";
import { AppError } from "../../utils/errors";

/** Controlled ImgBB integration. The API key never leaves the server; only the hosted https URL is returned. */
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
export type ImageKind = "jpeg" | "png" | "webp";

/** Identifies the REAL content type from magic bytes (the Content-Type header and file name are never trusted). */
export function sniffImage(buf: Buffer): ImageKind | null {
  if (buf.length > 12 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (buf.length > 12 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.length > 12 && buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP") return "webp";
  return null;
}
const HOST_OK = (u: URL) => u.protocol === "https:" && /(^|\.)ibb\.co$/.test(u.hostname) || (!!env.imgbb.baseOverride && u.hostname === "127.0.0.1");

export async function uploadImage(buf: Buffer, label: string): Promise<{ url: string; width?: number; height?: number; bytes: number; type: ImageKind }> {
  if (!buf?.length) throw new AppError("VALIDATION_ERROR", "No image was received.");
  if (buf.length > MAX_IMAGE_BYTES) throw new AppError("VALIDATION_ERROR", "Images must be 2 MB or smaller.");
  const type = sniffImage(buf);
  if (!type) throw new AppError("VALIDATION_ERROR", "Only real JPEG, PNG or WebP images are accepted.");
  const key = env.imgbb.apiKey;
  if (!key) throw new AppError("UPLOAD_UNAVAILABLE", "Image upload is not configured on this server.");
  const base = env.imgbb.baseOverride ?? "https://api.imgbb.com";
  const form = new URLSearchParams({ image: buf.toString("base64"), name: label.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "upload" });
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20_000);
  try {
    const r = await fetch(`${base}/1/upload?key=${encodeURIComponent(key)}`, { method: "POST", body: form, signal: ctl.signal, headers: { "Content-Type": "application/x-www-form-urlencoded" } });
    if (!r.ok) throw new AppError("UPLOAD_UNAVAILABLE", "The image host rejected the upload. Please try again.");
    const j = (await r.json()) as { success?: boolean; data?: { url?: string; display_url?: string; width?: number | string; height?: number | string } };
    const raw = j.data?.display_url ?? j.data?.url;
    if (!j.success || !raw) throw new AppError("UPLOAD_UNAVAILABLE", "The image host did not return an image.");
    const u = new URL(raw);
    if (!HOST_OK(u)) throw new AppError("UPLOAD_UNAVAILABLE", "The image host returned an unexpected address.");
    return { url: u.toString(), width: Number(j.data?.width) || undefined, height: Number(j.data?.height) || undefined, bytes: buf.length, type };
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError("UPLOAD_UNAVAILABLE", "The image host could not be reached. Please try again.");
  } finally { clearTimeout(t); }
}
