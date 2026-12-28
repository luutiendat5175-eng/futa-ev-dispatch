import { MAX_EVIDENCE_BYTES } from './photoLimits';
export type EvidenceStamp = { personName: string; subject: string; latitude: number | null; longitude: number | null; accuracy: number | null };
function evidenceLines(stamp: EvidenceStamp) {
  const when = new Intl.DateTimeFormat('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium' }).format(new Date());
  return [`${stamp.subject} · ${stamp.personName}`, when, ...(stamp.latitude !== null && stamp.longitude !== null ? [`GPS đầu ca: ${stamp.latitude.toFixed(6)}, ${stamp.longitude.toFixed(6)}`] : [])];
}
async function fallback(file: File, lines: string[]) {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image(); image.src = url; await image.decode();
    const { encodeEvidence } = await import('./encodeEvidence');
    return await encodeEvidence(image, image.naturalWidth, image.naturalHeight, lines, false);
  } finally { URL.revokeObjectURL(url); }
}
export async function prepareEvidencePhoto(file: File, stamp: EvidenceStamp): Promise<File> {
  const lines = evidenceLines(stamp);
  let blob: Blob;
  if (typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined' && typeof createImageBitmap !== 'undefined') {
    let worker: Worker | undefined;
    try {
      worker = new Worker(new URL('./evidence.worker.ts', import.meta.url));
      const activeWorker = worker;
      blob = await new Promise<Blob>((resolve, reject) => {
        const timer = window.setTimeout(() => reject(new Error('Nén ảnh quá thời gian.')), 30_000);
        activeWorker.onmessage = ({ data }) => { clearTimeout(timer); if (data.error) reject(new Error(data.error)); else resolve(data.blob); };
        activeWorker.onerror = () => { clearTimeout(timer); reject(new Error('Không thể khởi động bộ nén ảnh.')); };
        activeWorker.postMessage({ file, lines });
      });
    } catch { blob = await fallback(file, lines); }
    finally { worker?.terminate(); }
  } else blob = await fallback(file, lines);
  if (!blob.size || blob.size > MAX_EVIDENCE_BYTES) throw new Error('Không thể nén ảnh xuống dưới 200 KB. Hãy chụp lại ảnh.');
  if (!['image/webp', 'image/jpeg'].includes(blob.type)) throw new Error('Định dạng ảnh sau nén chưa hợp lệ. Hãy thử lại hoặc dùng trình duyệt khác.');
  const extension = blob.type === 'image/webp' ? 'webp' : 'jpg';
  return new File([blob], `${file.name.replace(/\.[^.]+$/, '')}.${extension}`, { type: blob.type });
}
export async function prepareEvidencePhotos(files: File[], stamp: EvidenceStamp) {
  const result: File[] = [];
  for (let i = 0; i < files.length; i += 2) result.push(...await Promise.all(files.slice(i, i + 2).map(file => prepareEvidencePhoto(file, stamp))));
  return result;
}
