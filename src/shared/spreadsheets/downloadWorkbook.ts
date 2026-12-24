'use client';
import { authFetch } from '@/infrastructure/auth/authFetch';

export async function downloadWorkbook(path: string, filename: string) {
  const response = await authFetch(path);
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    throw new Error(data?.error?.message ?? 'Không tải được file Excel.');
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
