export type CatalogLocation = { id: string; code: string; name: string; x: number; y: number };
export type IncomingLocation = { name: string; x: number; y: number; address?: string };
export function locationCode(name: string) {
  return name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐðÐ]/g, 'd')
    .toUpperCase().replace(/[^A-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}
export function planCatalogReplacement(existing: CatalogLocation[], incoming: IncomingLocation[]) {
  const usedCodes = new Set<string>(), usedIds = new Set<string>();
  const matchKey = (name: string) => locationCode(name).replaceAll('-', '');
  return incoming.map((row, index) => {
    const code = locationCode(row.name);
    if (!code || usedCodes.has(code)) throw new Error(`Dòng ${index + 2}: tên địa điểm bị trùng hoặc không hợp lệ.`);
    if (!Number.isFinite(row.x) || !Number.isFinite(row.y) || Math.abs(row.x) > 90 || Math.abs(row.y) > 180 || (row.x === 0 && row.y === 0)) throw new Error(`Dòng ${index + 2}: cần tọa độ hợp lệ.`);
    usedCodes.add(code);
    // Names/codes identify places; a shared coordinate alone must not merge
    // two different depots situated in the same compound.
    const candidates = existing.filter(item => item.code === code || matchKey(item.name) === matchKey(row.name));
    if (candidates.length > 1) throw new Error(`Dòng ${index + 2}: “${row.name}” khớp nhiều địa điểm cũ. Cần đối soát trước khi thay thế.`);
    const id = candidates[0]?.id ?? null;
    if (id && usedIds.has(id)) throw new Error(`Dòng ${index + 2}: nhiều tên cùng khớp một địa điểm cũ. Chưa lưu thay đổi.`);
    if (id) usedIds.add(id);
    return { id, code, name: row.name, x: row.x, y: row.y, address: row.address ?? null };
  });
}
