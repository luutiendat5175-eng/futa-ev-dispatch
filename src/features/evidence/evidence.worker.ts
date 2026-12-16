import { encodeEvidence } from './encodeEvidence';
self.onmessage = async ({ data }: MessageEvent<{ file: File; lines: string[] }>) => {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(data.file);
    const blob = await encodeEvidence(bitmap, bitmap.width, bitmap.height, data.lines, true);
    self.postMessage({ blob });
  } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : 'Không thể nén ảnh.' }); }
  finally { bitmap?.close(); }
};
