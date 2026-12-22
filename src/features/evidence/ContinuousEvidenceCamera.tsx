'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './EvidenceReview.module.css';

type Props = {
  remaining: number;
  onCapture: (file: File) => void;
  onDone: () => void;
  onNativeCapture: () => void;
};

export function ContinuousEvidenceCamera({ remaining, onCapture, onDone, onNativeCapture }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const alive = useRef(false);
  const capturing = useRef(false);
  const [ready, setReady] = useState(false);
  const [takingPhoto, setTakingPhoto] = useState(false);
  const [accessError, setAccessError] = useState(false);
  const [captureError, setCaptureError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let stream: MediaStream | undefined;
    const element = video.current;
    alive.current = true;
    async function connect() {
      try {
        if (!element || !navigator.mediaDevices?.getUserMedia) throw new Error();
        stream = await navigator.mediaDevices.getUserMedia({
          audio: false,
          video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 960 } },
        });
        if (cancelled) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }
        element.srcObject = stream;
        await element.play();
        if (!cancelled) setReady(true);
      } catch {
        stream?.getTracks().forEach(track => track.stop());
        if (!cancelled) setAccessError(true);
      }
    }
    void connect();
    return () => {
      cancelled = true;
      alive.current = false;
      stream?.getTracks().forEach(track => track.stop());
      if (element) element.srcObject = null;
    };
  }, []);

  function capture() {
    const frame = video.current;
    if (!ready || !frame?.videoWidth || capturing.current || remaining < 1) return;
    setCaptureError(false);
    const canvas = document.createElement('canvas');
    const ratio = Math.min(1, 1280 / Math.max(frame.videoWidth, frame.videoHeight));
    canvas.width = Math.round(frame.videoWidth * ratio);
    canvas.height = Math.round(frame.videoHeight * ratio);
    const context = canvas.getContext('2d');
    if (!context) { setCaptureError(true); return; }
    capturing.current = true;
    setTakingPhoto(true);
    try {
      context.drawImage(frame, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(blob => {
        capturing.current = false;
        if (!alive.current) return;
        setTakingPhoto(false);
        if (!blob) { setCaptureError(true); return; }
        onCapture(new File([blob], `anh-xe-${crypto.randomUUID()}.jpg`, { type: 'image/jpeg' }));
        if (remaining === 1) onDone();
      }, 'image/jpeg', 0.86);
    } catch {
      capturing.current = false;
      setTakingPhoto(false);
      setCaptureError(true);
    }
  }

  return <div className={styles.camera}>
    <video ref={video} className={styles.video} muted playsInline autoPlay hidden={accessError} aria-label="Khung hình camera" />
    {accessError && <p role="status">Chưa mở được camera trong trang. Hãy dùng camera của thiết bị hoặc chọn ảnh đã chụp.</p>}
    {captureError && <p role="alert">Chưa chụp được ảnh. Hãy thử lại.</p>}
    <div className={styles.actions}>
      {accessError
        ? <button type="button" onClick={() => { onDone(); onNativeCapture(); }}>Mở camera thiết bị</button>
        : <button type="button" onClick={capture} disabled={!ready || takingPhoto || remaining < 1}>Chụp ảnh</button>}
      <button type="button" onClick={onDone} disabled={takingPhoto}>Xong, xem lại</button>
      <span role="status">{!ready && !accessError ? 'Đang mở camera…' : `Còn ${remaining} ảnh`}</span>
    </div>
  </div>;
}
