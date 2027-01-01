async function fetchBlob(url: string): Promise<Blob> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
  return res.blob();
}

export const loadImage = async (url: string): Promise<ImageBitmap> =>
  createImageBitmap(await fetchBlob(url), { colorSpaceConversion: "none", premultiplyAlpha: "none" });

/** An image as RGBA bytes, for elevation tiles, where the colors are numbers. */
export async function readPixels(url: string): Promise<Uint8ClampedArray> {
  const bitmap = await loadImage(url);
  const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height).data;
}
