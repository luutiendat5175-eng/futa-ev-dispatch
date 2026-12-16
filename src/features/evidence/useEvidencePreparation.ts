'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { prepareEvidencePhoto } from './prepareEvidencePhotos';
type Prepared = { prepared: File[]; position: GeolocationPosition };
/** Start GPS/compression as soon as photos are selected, reuse on confirmation. */
export function useEvidencePreparation(files: File[], personName: string, subject: string, autoPrepare = true) {
  const job = useRef<{ files: File[]; key: string; value: Promise<Prepared> } | null>(null);
  const photoCache = useRef(new WeakMap<File, { key: string; value: Promise<File> }>());
  const gps = useRef<Promise<GeolocationPosition> | null>(null);
  const [notice, setNotice] = useState('');
  const getPrepared = useCallback(() => {
    const key = `${personName}:${subject}`;
    if (job.current?.files === files && job.current.key === key) return job.current.value;
    const value = (async () => {
      if (!files.length) throw new Error('Chọn ít nhất một ảnh.');
      if (!navigator.geolocation) throw new Error('Thiết bị không hỗ trợ GPS.');
      if (!gps.current) {
        const request = new Promise<GeolocationPosition>((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, () => reject(new Error('Cần cấp quyền vị trí để ghi nhận ảnh.')), { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 }));
        gps.current = request;
        void request.catch(() => { if (gps.current === request) gps.current = null; });
      }
      const position = await gps.current;
      const stamp = { personName, subject, latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy };
      const prepared: File[] = [];
      for (let i = 0; i < files.length; i += 2) {
        prepared.push(...await Promise.all(files.slice(i, i + 2).map(file => {
          const cached = photoCache.current.get(file);
          if (cached?.key === key) return cached.value;
          const value = prepareEvidencePhoto(file, stamp);
          photoCache.current.set(file, { key, value });
          void value.catch(() => { if (photoCache.current.get(file)?.value === value) photoCache.current.delete(file); });
          return value;
        })));
      }
      return { prepared, position };
    })();
    job.current = { files, key, value };
    // Failed preparation can be retried without selecting the photos again.
    void value.catch(() => { if (job.current?.value === value) job.current = null; });
    return value;
  }, [files, personName, subject]);
  useEffect(() => {
    let current = true;
    if (!files.length) { setNotice(''); job.current = null; gps.current = null; photoCache.current = new WeakMap(); return; }
    if (!autoPrepare) return;
    setNotice('Đang chuẩn bị ảnh…');
    void getPrepared().then(() => { if (current) setNotice(`Đã tối ưu ${files.length} ảnh · tối đa 200 KB/ảnh`); }, error => { if (current) setNotice(error.message); });
    return () => { current = false; };
  }, [files, getPrepared, autoPrepare]);
  return { getPrepared, preparationNotice: notice };
}
