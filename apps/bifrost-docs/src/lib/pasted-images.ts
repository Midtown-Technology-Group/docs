import { MAX_RICH_IMAGE_BYTES } from "./rich-image";

const PASTE_IMAGE_PLACEHOLDER = "about:blank#bifrost-paste-image-";
const DATA_IMAGE = /^data:(image\/(?:avif|gif|jpe?g|png|webp))(;base64)?,([\s\S]*)$/i;
const SAFE_REMOTE_IMAGE = /^https?:$/i;

export type PastedImage = {
  alt: string;
  file?: File;
  extra?: boolean;
  placeholder: string;
  source: string;
};

export type PreparedPastedHtml = {
  html: string;
  images: PastedImage[];
};

function fileNameFromUrl(url: string, contentType = ""): string {
  try {
    const path = new URL(url).pathname;
    const last = path.split("/").filter(Boolean).at(-1);
    if (last) return decodeURIComponent(last).replace(/[^A-Za-z0-9._-]/g, "_") || "pasted-image";
  } catch { /* The caller separately decides whether this URL is safe to fetch. */ }
  const extension = contentType.toLowerCase().split("/")[1]?.replace("jpeg", "jpg") || "png";
  return `pasted-image.${extension}`;
}

function dataImageFile(source: string, name: string): File {
  const match = source.match(DATA_IMAGE);
  if (!match) throw new Error("This pasted image could not be imported safely.");
  const [, type, base64, payload] = match;
  const estimatedBytes = base64 ? Math.ceil(payload.replace(/\s/g, "").length * 3 / 4) : payload.length;
  if (estimatedBytes > MAX_RICH_IMAGE_BYTES) throw new Error("Images must be smaller than 5 MB.");
  try {
    if (base64) {
      const binary = atob(payload.replace(/\s/g, ""));
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      return new File([bytes], name, { type: type.toLowerCase() });
    }
    return new File([decodeURIComponent(payload)], name, { type: type.toLowerCase() });
  } catch {
    throw new Error("This pasted image could not be imported safely.");
  }
}

function remoteImageUrl(source: string): string | undefined {
  try {
    const url = new URL(source);
    return SAFE_REMOTE_IMAGE.test(url.protocol) ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function clipboardFileForSource(files: File[], source: string): File | undefined {
  const name = fileNameFromUrl(source).toLowerCase();
  const byName = files.findIndex((file) => file.name.toLowerCase() === name);
  return byName >= 0 ? files.splice(byName, 1)[0] : files.shift();
}

/**
 * Replaces every pasted image source with a non-network placeholder before the
 * editor parses external HTML. The returned candidates retain their DOM order,
 * so an upload can replace each placeholder without moving surrounding text.
 */
export function preparePastedHtml(html: string, clipboardFiles: File[], pasteId = "paste"): PreparedPastedHtml {
  const document = new DOMParser().parseFromString(html, "text/html");
  const remainingFiles = clipboardFiles.filter((file) => file.type.toLowerCase().startsWith("image/"));
  const images: PastedImage[] = [];

  document.body.querySelectorAll("img").forEach((image, index) => {
    // Tiptap list items require a paragraph before their first block image.
    const item = image.parentElement;
    if (item?.tagName === "LI" && item.firstChild === image) {
      item.prepend(document.createElement("p"));
    }
    const source = image.getAttribute("src")?.trim() ?? "";
    const placeholder = `${PASTE_IMAGE_PLACEHOLDER}${pasteId}-${index}`;
    const isSelfContained = DATA_IMAGE.test(source);
    images.push({
      alt: image.getAttribute("alt") ?? "",
      // Word commonly supplies authenticated screenshots both as remote-looking
      // markup and clipboard files. Prefer the local copy before a remote fetch.
      file: isSelfContained ? undefined : clipboardFileForSource(remainingFiles, source),
      placeholder,
      source,
    });
    // Never let a data URL, remote source, or srcset load while HTML is parsed.
    image.setAttribute("src", placeholder);
    image.removeAttribute("srcset");
  });

  remainingFiles.forEach((file) => {
    const index = images.length;
    const placeholder = `${PASTE_IMAGE_PLACEHOLDER}${pasteId}-${index}`;
    images.push({ alt: file.name, file, extra: true, placeholder, source: "" });
    const paragraph = document.createElement("p");
    const image = document.createElement("img");
    image.setAttribute("src", placeholder);
    image.setAttribute("alt", file.name);
    paragraph.append(image);
    document.body.append(paragraph);
  });

  return { html: document.body.innerHTML, images };
}

/** Obtains one browser-side upload file without sending credentials to remote hosts. */
export async function loadPastedImageFile(image: PastedImage, fetcher: typeof fetch = fetch): Promise<File> {
  if (image.file) return image.file;
  const position = Number(image.placeholder.split("-").at(-1));
  const fallbackName = `pasted-image-${Number.isInteger(position) ? position + 1 : 1}`;
  if (DATA_IMAGE.test(image.source)) return dataImageFile(image.source, `${fallbackName}.${image.source.match(DATA_IMAGE)?.[1].split("/")[1].replace("jpeg", "jpg")}`);
  const remote = remoteImageUrl(image.source);
  if (!remote) throw new Error("This pasted image could not be imported safely.");
  const response = await fetcher(remote, { credentials: "omit" });
  if (!response.ok) throw new Error(`Could not fetch pasted image (${response.status}).`);
  const blob = await response.blob();
  if (blob.size > MAX_RICH_IMAGE_BYTES) throw new Error("Images must be smaller than 5 MB.");
  return new File([blob], fileNameFromUrl(remote, blob.type), { type: blob.type });
}

// Chromium may re-encode an embedded screenshot as a separate clipboard PNG.
// Compare decoded pixels only for extra files, preserving repeated HTML images.
async function pngFingerprint(file: File): Promise<string | undefined> {
  if (file.type !== "image/png" || file.size > MAX_RICH_IMAGE_BYTES) return;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const { width, height } = bitmap;
      if (width * height > 8_388_608) return;
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, width, height).data;
      const digest = await crypto.subtle.digest("SHA-256", pixels);
      return [width, height, ...new Uint8Array(digest)].join("-");
    } finally {
      bitmap.close();
    }
  } catch {
    return undefined; // Keep the file when comparison isn't available.
  }
}

export async function duplicatesInlineImage(file: File, inline: File[], fingerprint = pngFingerprint) {
  if (!inline.length) return false;
  const key = await fingerprint(file);
  if (!key) return false;
  for (const candidate of inline) {
    if (await fingerprint(candidate) === key) return true;
  }
  return false;
}
