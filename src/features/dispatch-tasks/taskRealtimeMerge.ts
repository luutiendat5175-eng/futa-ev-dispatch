export type VersionedTask = { id: string; status: string; updated_at?: string | null; [key: string]: unknown };
/** Keep joined metadata while applying an authoritative, newer row update. */
export function patchKnownTask<T extends { id: string; status: string; updated_at?: string | null; previous_shift_date?: string | null }>(rows: T[], patch: Record<string, unknown>): T[] {
  const index = rows.findIndex(row => row.id === patch.id);
  if (index < 0) return rows;
  const old = rows[index];
  const before = Date.parse(old.updated_at ?? ''), after = Date.parse(String(patch.updated_at ?? ''));
  if (Number.isFinite(before) && Number.isFinite(after) && after < before) return rows;
  if (patch.status === 'qua_han') return rows.filter(row => row.id !== patch.id);
  if (old.previous_shift_date && typeof patch.status === 'string' && !['nhan_xe_dau_ben', 'nhan_tram_sac'].includes(patch.status)) {
    return rows.filter(row => row.id !== patch.id);
  }
  return rows.map((row, i) => i === index ? { ...row, ...patch } as T : row);
}
