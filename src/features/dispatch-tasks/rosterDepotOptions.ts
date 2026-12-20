export type DepotOptionRow={depotId:string|null;depotName:string;chargingStation:string};
export function rosterDepotOptions(rows:DepotOptionRow[],station:string | string[]){
  const stations = Array.isArray(station) ? station : station ? [station] : [];
  const options=new Map<string,{id:string;name:string}>();
  for(const row of rows){if(row.depotId&&(!stations.length||stations.includes(row.chargingStation)))options.set(row.depotId,{id:row.depotId,name:row.depotName});}
  return [...options.values()].sort((a,b)=>a.name.localeCompare(b.name,'vi'));
}
