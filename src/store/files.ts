import { isBlobRef, resolveBlobBytes } from './blobs';

/** Files up to this size can be attached: they are stored in the page and synced with it. */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** MIME types safe to open inline on a same-origin blob: URL (excludes HTML, SVG and XML). */
export function isSafeViewable(mime: string): boolean {
  const base = mime.split(';')[0].trim().toLowerCase();
  return /^(application\/pdf|text\/plain|image\/(png|jpeg|gif|webp|avif)|audio\/|video\/)/.test(base);
}

async function toBlobUrl(source: string, mime: string, decryptKey?: CryptoKey | null): Promise<string> {
  if (isBlobRef(source)) {
    const { bytes, mime: detected } = await resolveBlobBytes(source, decryptKey);
    return URL.createObjectURL(new Blob([bytes], { type: mime || detected }));
  }
  if (!/^data:/i.test(source)) throw new Error('Invalid file data');
  const blob = await (await fetch(source)).blob();
  return URL.createObjectURL(mime ? new Blob([blob], { type: mime }) : blob);
}

/** Downloads a file kept as a data URL or blob ref (Save a copy). */
export async function saveDataUrl(source: string, name: string, mime = '', decryptKey?: CryptoKey | null): Promise<void> {
  const url = await toBlobUrl(source, mime, decryptKey);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Opens a file kept as a data URL or blob ref in a new tab (falls back to download for active content types). */
export async function openDataUrl(source: string, mime = '', fallbackName = 'file', decryptKey?: CryptoKey | null): Promise<void> {
  if (!isSafeViewable(mime)) {
    await saveDataUrl(source, fallbackName, mime, decryptKey);
    return;
  }
  const url = await toBlobUrl(source, mime, decryptKey);
  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
