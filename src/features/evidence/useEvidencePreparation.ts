'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { prepareEvidencePhotos } from './prepareEvidencePhotos';
type Prepared = { prepared: File[]; position: GeolocationPosition };
/** Start GPS/compression as soon as photos are selected, reuse on confirmation. */
export function useEvidencePreparation(files: File[], personName: string, subject: string) {
  const job = useRef<{ files: File[]; key: string; value: Promise<Prepared> } | null>(null);
  const [notice, setNotice] = useState('');
  const getPrepared = useCallback(() => {
    const key = `${personName}:${subject}`;
    if (job.current?.files === files && job.current.key === key) return job.current.value;
    const value = (async () => {
      if (!files.length) throw new Error('Chọn ít nhất một ảnh.');
      if (!navigator.geolocation) throw new Error('Thiết bị không hỗ trợ GPS.');
      const position = await new Promise<GeolocationPosition>((resolve, reject) => navigator.geolocation.getCurrentPosition(resolve, () => reject(new Error('Cần cấp quyền vị trí để ghi nhận ảnh.')), { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 }));
      const prepared = await prepareEvidencePhotos(files, { personName, subject, latitude: position.coords.latitude, longitude: position.coords.longitude, accuracy: position.coords.accuracy });
      return { prepared, position };
    })();
    job.current = { files, key, value };
    // Failed preparation can be retried without selecting the photos again.
    void value.catch(() => { if (job.current?.value === value) job.current = null; });
    return value;
  }, [files, personName, subject]);
  useEffect(() => {
    let current = true;
    if (!files.length) { setNotice(''); job.current = null; return; }
    setNotice('Đang chuẩn bị ảnh…');
    void getPrepared().then(() => { if (current) setNotice(`Đã tối ưu ${files.length} ảnh · tối đa 200 KB/ảnh`); }, error => { if (current) setNotice(error.message); });
    return () => { current = false; };
  }, [files, getPrepared]);
  return { getPrepared, preparationNotice: notice };
}
