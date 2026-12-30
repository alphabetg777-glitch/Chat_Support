const MAX_SIDE = 1600;
const QUALITY = 0.8;
const SMALL_ENOUGH = 300 * 1024;

async function isAnimatedWebp(file) {
  const b = new Uint8Array(await file.slice(0, 21).arrayBuffer());
  return String.fromCharCode(...b.slice(12, 16)) === "VP8X" && (b[20] & 0x02) !== 0;
}

// Shrink a photo before upload. Returns the original whenever shrinking would
// lose something (animation), wouldn't help, or isn't possible.
export async function compressImage(file) {
  if (file.type === "image/gif" || file.size <= SMALL_ENOUGH) return file;
  try {
    if (file.type === "image/webp" && await isAnimatedWebp(file)) return file;
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    // WebP keeps PNG transparency. Browsers that can't write it return a PNG.
    const type = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, type, QUALITY));
    if (!blob || blob.size >= file.size) return file;
    const name = file.name.replace(/\.[^.]*$/, "") + "." + blob.type.split("/")[1].replace("jpeg", "jpg");
    return new File([blob], name, { type: blob.type });
  } catch {
    return file;
  }
}
