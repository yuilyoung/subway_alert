// Seoul/Firebase credentials remain on the server. Only a private tester key is sent.
const {validateServerUrl,requestJson}=require('./apiAccess');
const MAX_ROWS=5000;
const MAX_AGE_MS=60000;
function normalizeResponse(payload, requestedAtMs=Date.now()) {
  if (!payload || !['SAMPLE','LIVE'].includes(payload.mode) || !Array.isArray(payload.trains) || payload.trains.length>MAX_ROWS || (payload.warning!=null && typeof payload.warning!=='string')) throw new Error('서버 응답 형식이 올바르지 않습니다.');
  const checked=payload.checkedAtMs;
  if (checked!==undefined && (!Number.isSafeInteger(checked) || checked<=0 || checked>8640000000000000))
    throw new Error('서버 응답 형식이 올바르지 않습니다.');
  // Count the whole round trip against the server budget. A slow phone must
  // never gain extra time. Older servers have no checkedAtMs.
  const correction=checked===undefined ? 0 : Math.max(0,checked-requestedAtMs);
  const trains=payload.trains.map(row=>{
    if (!row || !['lineId','station','trainId','direction','state'].every(k=>typeof row[k]==='string' && row[k].length>0 && row[k].length<=100) || !(row.observedAt==null || typeof row.observedAt==='string') || !(row.express==null || typeof row.express==='boolean')) throw new Error('서버 응답 형식이 올바르지 않습니다.');
    if (row.fresh!=null && typeof row.fresh!=='boolean') throw new Error('서버 응답 형식이 올바르지 않습니다.');
    const train={lineId:row.lineId,station:row.station,trainId:row.trainId,direction:row.direction,state:row.state,observedAt:row.observedAt||null,express:row.express??null,fresh:row.fresh??null};
    if (correction>0 && Number.isFinite(Date.parse(train.observedAt)))
      train.freshUntilMs=Date.parse(train.observedAt)+MAX_AGE_MS-correction;
    return train;
  });
  return {mode:payload.mode,warning:payload.warning || '',trains};
}
// Some JS runtimes normalize Feb 29 in a non-leap year to March 1.
// Validate the local calendar fields before applying the UTC offset.
function observationTime(value){
  if(typeof value!=='string'||value.length>35)return NaN;
  const parts=/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if(!parts)return NaN;
  const year=Number(parts[1]),month=Number(parts[2]),day=Number(parts[3]);
  const leap=year%4===0&&(year%100!==0||year%400===0);
  const days=[31,leap?29:28,31,30,31,30,31,31,30,31,30,31];
  if(month<1||month>12||day<1||day>days[month-1])return NaN;
  return Date.parse(value);
}
// Legacy retries have a timestamp only. A new network row must also pass the server check.
function observationStatus(value, now=Date.now(), serverFresh=true, freshUntilMs=Infinity) {
  const stamp=observationTime(value);
  if (!Number.isFinite(stamp) || stamp>now+5000) return 'unknown';
  if (now-stamp>MAX_AGE_MS) return 'stale';
  return serverFresh===true && now<=freshUntilMs ? 'fresh' : 'unknown';
}
function trainStatus(train, now=Date.now()) {
  return observationStatus(train.observedAt,now,train.fresh,train.freshUntilMs);
}
function nextObservationExpiry(trains, now) {
  let next=Infinity;
  for (const train of trains) {
    if (trainStatus(train,now)==='fresh')
      next=Math.min(next,Date.parse(train.observedAt)+MAX_AGE_MS+1,(train.freshUntilMs??Infinity)+1);
  }
  return next;
}
function filterTrains(trains, query) {
  const needle=String(query).trim();
  return trains.filter(t=>t.trainId.includes(needle) || t.station.includes(needle));
}
async function fetchTrains(serverUrl,development=false,fetchImpl,accessToken) {
  const start=Date.now();
  return normalizeResponse(await requestJson(serverUrl,'/api/live/trains?line=2',{},accessToken,development,fetchImpl),start);
}
module.exports={validateServerUrl,normalizeResponse,observationTime,observationStatus,trainStatus,nextObservationExpiry,filterTrains,fetchTrains};
