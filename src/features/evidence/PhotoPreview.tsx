'use client';
import { useEffect, useState } from 'react';
export function PhotoPreview({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => { const value = URL.createObjectURL(file); setUrl(value); return () => URL.revokeObjectURL(value); }, [file]);
  return url ? <img src={url} alt={`Ảnh đã chọn: ${file.name}`} style={{ width: 84, height: 64, objectFit: 'cover', borderRadius: 6 }} /> : null;
}
