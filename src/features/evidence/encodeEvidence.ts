import { MAX_EVIDENCE_BYTES } from './photoLimits';
export async function encodeEvidence(source: CanvasImageSource, width: number, height: number, lines: string[], offscreen: boolean): Promise<Blob> {
  let side = 1280;
  for (let attempt = 0; attempt < 9; attempt++) {
    const scale = Math.min(1, side / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale)), h = Math.max(1, Math.round(height * scale));
    const canvas = offscreen ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
    const ctx = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!ctx) throw new Error('Thiết bị không hỗ trợ nén ảnh.');
    ctx.drawImage(source, 0, 0, w, h);
    const font = Math.max(10, Math.round(w / 55)), padding = Math.round(font * .6), lineHeight = Math.round(font * 1.3), box = padding * 2 + lines.length * lineHeight;
    ctx.fillStyle = 'rgba(0,0,0,.67)'; ctx.fillRect(0, h - box, w, box);
    ctx.font = `600 ${font}px Arial,sans-serif`; ctx.fillStyle = '#fff'; ctx.textBaseline = 'top';
    lines.forEach((line, i) => ctx.fillText(line, padding, h - box + padding + i * lineHeight, Math.max(1, w - padding * 2)));
    const quality = attempt === 0 ? .68 : .48;
    const blob = offscreen
      ? await (canvas as OffscreenCanvas).convertToBlob({ type: 'image/webp', quality })
      : await new Promise<Blob>((resolve, reject) => (canvas as HTMLCanvasElement).toBlob(value => value ? resolve(value) : reject(new Error('Không thể nén ảnh.')), 'image/webp', quality));
    if (blob.size > 0 && blob.size <= MAX_EVIDENCE_BYTES) return blob;
    if (attempt > 0) side = Math.max(160, Math.floor(side * .72));
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  throw new Error('Ảnh vẫn lớn hơn 200 KB sau nén.');
}
