import 'server-only';
import type { RoadPair } from '@/domain/operating-plans/chargeDispatch';
import type { createServiceRoleClient } from '@/infrastructure/supabase/server';

export function validRoadPair(pair: RoadPair) {
  return [pair.fromLat, pair.toLat].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 90)
    && [pair.fromLng, pair.toLng].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 180)
    && !(pair.fromLat === 0 && pair.fromLng === 0) && !(pair.toLat === 0 && pair.toLng === 0);
}

export async function fetchRoadDistance(pair: RoadPair, key: string, request = fetch) {
  if (!validRoadPair(pair)) throw new Error('ROUTE_COORDINATES_REQUIRED');
  const response = await request('https://api.heigit.org/openrouteservice/v2/directions/driving-hgv/json', {
    method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ coordinates: [[pair.fromLng, pair.fromLat], [pair.toLng, pair.toLat]],
      preference: 'recommended', instructions: false, geometry: false, units: 'm',
      options: { vehicle_type: 'bus' } }),
    signal: AbortSignal.timeout(12000), cache: 'no-store',
  });
  if (!response.ok) {
    if ([401, 403].includes(response.status)) throw new Error('ROUTE_KEY_INVALID');
    throw new Error(response.status === 429 ? 'ROUTE_QUOTA' : 'ROUTE_PROVIDER_UNAVAILABLE');
  }
  const data = await response.json();
  const summary = data?.routes?.[0]?.summary;
  const metres = summary?.distance, seconds = summary?.duration;
  if (typeof metres !== 'number' || !Number.isFinite(metres) || metres <= 0 || metres > 10_000_000
    || typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || seconds > 604800) {
    throw new Error('ROUTE_NO_DRIVABLE_PATH');
  }
  return { km: Math.max(0.01, Math.round(metres / 10) / 100), minutes: Math.max(1, Math.ceil(seconds / 60)) };
}

// A bounded batch is deliberately prepared by an admin, outside driver actions.
export async function prepareRoadDistances(db: ReturnType<typeof createServiceRoleClient>, actor: string, pairs: RoadPair[]) {
  const key = process.env.ORS_API_KEY;
  if (!key) throw new Error('ROUTE_KEY_REQUIRED');
  const results: { pair: string; saved: boolean; message?: string; km?: number; minutes?: number }[] = [];
  for (const pair of pairs.slice(0, 4)) {
    const label = `${pair.fromName} → ${pair.toName}`;
    if (!validRoadPair(pair)) { results.push({ pair: label, saved: false, message: 'Thiếu tọa độ hợp lệ.' }); continue; }
    const pairKey = [pair.fromKind, pair.fromId, pair.toKind, pair.toId, pair.fromLat, pair.fromLng, pair.toLat, pair.toLng, 'bus'].join(':');
    const { data: reservation, error } = await db.rpc('claim_road_distance', { p_actor: actor, p_key: pairKey });
    if (error) throw error;
    if (!reservation.claimed) {
      results.push({ pair: label, saved: false, message: reservation.reason === 'quota' ? 'Đã đạt hạn mức tính đường trong ngày.' : 'Đang tính cự ly. Thử tiếp sau ít giây.' });
      break;
    }
    try {
      const distance = await fetchRoadDistance(pair, key);
      const { error: saveError } = await db.rpc('save_road_distance', { p_actor: actor, p_pair: pair, p_km: distance.km, p_minutes: distance.minutes });
      if (saveError) throw saveError;
      results.push({ pair: label, saved: true, km: distance.km, minutes: distance.minutes });
    } catch (error) {
      const message = error instanceof Error && error.message === 'ROUTE_QUOTA'
        ? 'Dịch vụ đã đạt hạn mức. Thử lại sau hoặc dùng km đã duyệt.'
        : error instanceof Error && error.message === 'ROUTE_KEY_INVALID'
          ? 'Khóa ORS chưa hợp lệ hoặc chưa được cấp quyền tính đường. Kiểm tra ORS_API_KEY và Redeploy.'
          : 'Chưa tìm được đường phù hợp. Kiểm tra tọa độ cổng ra/vào hoặc bổ sung km đã duyệt trong PA.';
      results.push({ pair: label, saved: false, message });
      break;
    }
    // Bound provider traffic across instances; SQL also enforces the shared budget.
    if (results.length < Math.min(pairs.length, 4)) await new Promise(resolve => setTimeout(resolve, 2100));
  }
  return results;
}
