import { NextResponse } from 'next/server';
import { createServiceRoleClient } from '@/infrastructure/supabase/server';
import { fetchAllPages } from '@/infrastructure/supabase/fetchAllPages';
import { getCurrentUserContext, UnauthenticatedError } from '@/infrastructure/auth/getCurrentUserContext';

const SELECT='id,task_id,event_type,from_status,to_status,occurred_at,latitude,longitude,gps_accuracy_m,note,metadata,actor_profile_id,profiles!task_events_actor_profile_id_fkey(full_name,employee_code),dispatch_tasks(daily_plan_id,status,updated_at,daily_plans(service_date),to_station_id,from_depot_id,vehicles(license_plate),daily_vehicle_schedules(plan_route_ends(route_code)),charging_stations(name),depots(name))';
export async function GET(request: Request) {
  let actor; try { actor = await getCurrentUserContext(); } catch (caught) {
    if (caught instanceof UnauthenticatedError) return NextResponse.json({ error: { message: 'Bạn cần đăng nhập.' } }, { status: 401 }); throw caught;
  }
  const params=new URL(request.url).searchParams,db=createServiceRoleClient(),search=params.get('search')?.trim().toLowerCase(),stationId=params.get('stationId'),from=params.get('from'),to=params.get('to'),all=params.get('all')==='1'||Boolean(search||stationId||from||to);
  const build=(start:number,end:number)=>{let query=db.from('task_events').select(SELECT).order('occurred_at',{ascending:false}).range(start,end);if(from)query=query.gte('occurred_at',from);if(to)query=query.lte('occurred_at',`${to}T23:59:59.999Z`);return query};
  let events:any[]=[];try{events=all?await fetchAllPages<any>(build):(await build(0,999)).data??[];}catch(error){return NextResponse.json({error:{message:error instanceof Error?error.message:'Không tải được lịch sử.'}},{status:500})}
  let result=events.map(event => {
    const snapshot=event.metadata?.route_snapshot;
    const task=event.dispatch_tasks;
    return snapshot && task ? { ...event, dispatch_tasks: { ...task,
      to_station_id:snapshot.station_id,from_depot_id:snapshot.depot_id,
      charging_stations:{name:snapshot.station_name},depots:{name:snapshot.depot_name},
      daily_vehicle_schedules:{plan_route_ends:{route_code:snapshot.route_code}},
    }} : event;
  });
  if(['lai_xe','dieu_phoi'].includes(actor.role)){
    const [base, temporary]=await Promise.all([
      db.from('employee_station_base_assignments').select('charging_station_id').eq('profile_id',actor.userId).eq('is_active',true),
      fetchAllPages<{daily_plan_id:string;charging_station_id:string}>((first,last)=>db.from('plan_station_assignments')
        .select('daily_plan_id,charging_station_id').eq('profile_id',actor.userId).order('daily_plan_id').order('charging_station_id').range(first,last)),
    ]);
    if(base.error) return NextResponse.json({error:{message:'Không tải được phạm vi trạm.'}},{status:503});
    const permitted=new Set((base.data??[]).map((row:{charging_station_id:string})=>row.charging_station_id));
    const additional=new Set(temporary.map(row=>row.daily_plan_id+':'+row.charging_station_id));
    result=result.filter(event=>event.actor_profile_id===actor.userId||permitted.has(event.dispatch_tasks?.to_station_id)
      ||additional.has(event.dispatch_tasks?.daily_plan_id+':'+event.dispatch_tasks?.to_station_id));
  }
  result=result.filter(event=>(!stationId||event.dispatch_tasks?.to_station_id===stationId)&&(!search||`${event.dispatch_tasks?.vehicles?.license_plate??''} ${event.dispatch_tasks?.daily_vehicle_schedules?.plan_route_ends?.route_code??''} ${event.profiles?.full_name??''} ${event.profiles?.employee_code??''}`.toLowerCase().includes(search)));
  return NextResponse.json({events:result,canRollback:['admin','dieu_phoi'].includes(actor.role),truncated:!all&&events.length===1000});
}
