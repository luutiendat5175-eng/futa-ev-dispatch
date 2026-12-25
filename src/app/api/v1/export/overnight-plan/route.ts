import { NextResponse } from "next/server";
import { createServiceRoleClient } from "@/infrastructure/supabase/server";
import { getCurrentUserContext } from "@/infrastructure/auth/getCurrentUserContext";
import { canPerform } from "@/shared/permissions/permissionMatrix";
import * as XLSX from "xlsx";
import { fetchAllPages } from "@/infrastructure/supabase/fetchAllPages";

export const runtime = "nodejs";
export async function GET(request: Request) {
  const actor = await getCurrentUserContext();
  if (!canPerform(actor.role, "import_bang_tuyen_sheet"))
    return NextResponse.json(
      { error: { message: "Chỉ admin hoặc điều độ được xuất PA đậu đêm." } },
      { status: 403 },
    );
  const db = createServiceRoleClient();
  const params = new URL(request.url).searchParams;
  let configId = params.get('configId');
  const scenarioId = params.get('scenarioId');
  if (scenarioId) {
    const { data: scenario, error } = await db.from('operating_scenarios').select('current_config_id').eq('id', scenarioId).maybeSingle();
    if (error || !scenario?.current_config_id) return NextResponse.json({ error: { message: 'Chưa có dữ liệu cho PA được chọn.' } }, { status: 404 });
    configId = scenario.current_config_id;
  }
  let configQuery = db
    .from("overnight_plan_configs")
    .select("id,name,version,scenario_id,scenario_revision,effective_from,status,source_name,activated_at")
    .order("effective_from", { ascending: false })
    .order("version", { ascending: false })
    .limit(1);
  configQuery = configId ? configQuery.eq('id', configId) : configQuery.eq('status', 'active');
  const { data: configs, error: configError } = await configQuery;
  const config = configs?.[0];
  if (configError)
    return NextResponse.json(
      { error: { message: configError.message } },
      { status: 500 },
    );
  if (!config)
    return NextResponse.json(
      { error: { message: "Chưa có PA đậu đêm cố định đang hiệu lực." } },
      { status: 404 },
    );
  const data = await fetchAllPages<any>((from, to) =>
    db
      .from("overnight_plan_config_ends")
      .select(
        "route_code,route_name,route_end_name,planned_vehicle_count,mobilization_minutes,buffer_minutes,note,outbound_km,return_km,depots(name),charging_stations(name)",
      )
      .eq("config_id", config.id)
      .order("route_code")
      .order("route_end_name")
      .order("route_end_key")
      .range(from, to),
  );
  const rows = (data ?? []).map((row: any) => ({
    "Mã tuyến": row.route_code,
    "Tên tuyến": row.route_name,
    "Đầu bến": row.route_end_name,
    "Bãi đậu đêm": row.depots?.name ?? "",
    "Trạm sạc": row.charging_stations?.name ?? "",
    "Số xe PA": row.planned_vehicle_count,
    "Thời gian huy động (phút)": row.mobilization_minutes,
    "Buffer (phút)": row.buffer_minutes,
    "Ghi chú": row.note ?? "",
    "Cự ly bãi → trạm (km)": row.outbound_km ?? "",
    "Cự ly trạm → bãi (km)": row.return_km ?? "",
  }));
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.json_to_sheet(rows),
    "PA đậu đêm",
  );
  const transfers = await fetchAllPages<any>((from, to) => db.from('overnight_plan_transfers')
    .select('distance_km,travel_minutes,from_station_id,to_station_id').eq('config_id', config.id)
    .order('from_station_id').order('to_station_id').range(from, to));
  const { data: stations, error: stationError } = await db.from('charging_stations').select('id,name');
  if (stationError) return NextResponse.json({ error: { message: 'Không tải được danh mục trạm để xuất PA.' } }, { status: 500 });
  const names = new Map<string,string>((stations ?? []).map((station: { id: string; name: string }) => [station.id,station.name]));
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ['Trạm đi', 'Trạm đến', 'Cự ly (km)', 'Thời gian di chuyển (phút)'],
    ...transfers.map(row => [names.get(row.from_station_id) ?? '', names.get(row.to_station_id) ?? '', row.distance_km, row.travel_minutes]),
  ]), 'Điều chuyển trạm');
  XLSX.utils.book_append_sheet(
    workbook,
    XLSX.utils.json_to_sheet([
      {
        "Phương án": config.name,
        "Phiên bản": config.scenario_revision,
        "Hiệu lực từ": config.effective_from,
        "Trạng thái": config.status,
        "Nguồn import": config.source_name ?? "",
        "Kích hoạt lúc": config.activated_at ?? "",
      },
    ]),
    "Thông tin PA",
  );
  const body = XLSX.write(workbook, {
    type: "buffer",
    bookType: "xlsx",
    compression: true,
  });
  return new NextResponse(body, {
    headers: {
      "content-type":
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "content-disposition":
        `attachment; filename="phuong-an-v${config.scenario_revision}.xlsx"`,
    },
  });
}
