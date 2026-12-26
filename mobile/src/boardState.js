// Presentation state only. No movement, device location, registration or provider calls.
const {trainStatus,observationTime}=require('./liveApi');
const WAY={INNER:'내선',OUTER:'외선',UP:'상행',DOWN:'하행'};
const MOTION={ENTERING:'진입',ARRIVED:'도착',DEPARTED:'출발',PREVIOUS_DEPARTED:'전역 출발'};
function seoulStamp(value){
 const ms=typeof value==='number'?value:Date.parse(value);
 return Number.isFinite(ms)&&Math.abs(ms)<=8640000000000000-32400000 ?
   new Date(ms+32400000).toISOString().slice(5,19).replace('T',' '):'시각 미확인';
}
function windowOf(route,center,reversed=false,count=5){
 const rows=reversed?[...route].reverse():route;
 const index=rows.findIndex(s=>s.id===center);
 if(index<0||count<1)return [];
 if(rows.length<=count)return rows;
 const mid=Math.floor(count/2);
 if(rows[0].route==='MAIN'){
   return Array.from({length:count},(_,i)=>rows[(rows.length+index+i-mid)%rows.length]);
 }
 const begin=Math.min(Math.max(0,index-mid),rows.length-count);
 return rows.slice(begin,begin+count);
}
function shiftStation(route,center,reversed,delta){
 const index=route.findIndex(s=>s.id===center);
 if(index<0)return null;
 const n=route.length,position=index+(reversed?-delta:delta);
 return route[0].route==='MAIN'?route[((position%n)+n)%n]:route[Math.min(n-1,Math.max(0,position))];
}
function identity(mode,t){
 return JSON.stringify([mode,t.lineId,t.trainId,t.direction]);
}
function describe(row,now,history=false){
 const {train}=row;
 const state=trainStatus(train,now);
 const valid=!history && state==='fresh' && row.freshness==='fresh';
 return {
   way:WAY[train.direction]||'방향 미확인',
   state:MOTION[train.state]||'상태 미확인',
   label:history?'이전 조회':valid?'최근 관측':state==='stale'?'오래된 관측':'시각 미확인',
   next:valid && row.nextStation ? row.nextStation.name : null,
   valid,stamp:seoulStamp(train.observedAt)
 };
}

// A number can recur in multiple branches. Keep history strictly in memory and
// for at most the observation window. Never revive a conflicting or older event.
function safeSnapshot(result,previous,now){
 const key=t=>JSON.stringify([result.mode,t.lineId,t.trainId]);
 const signature=t=>JSON.stringify([t.direction,t.station,t.state,t.express]);
 const stamp=t=>Date.parse(t.observedAt);
 const latest=new Map();
 if(previous){
  for(const [k,v] of previous.recent||[]){
   if(v.at>=now-60000&&v.at<=now+5000)latest.set(k,v);
  }
 }
 const duplicate=new Set(),seen=new Set();
 for(const t of result.trains){
   if(trainStatus(t,now)!=='fresh')continue;
   const k=key(t);
   if(seen.has(k))duplicate.add(k);
   seen.add(k);
 }
 const rows=result.trains.map(t=>{
   // A local expiry tick or a resumed app must never validate a row that
   // was untrusted at reception. Only another response can do that.
   if(trainStatus(t,now)!=='fresh'){
    if(!Number.isFinite(observationTime(t.observedAt)))return {...t,fresh:false,observedAt:null};
    return t.fresh===true?{...t,fresh:false}:t;
   }
   if(!Object.prototype.hasOwnProperty.call(MOTION,t.state))return {...t,fresh:false};
   const k=key(t),at=stamp(t),sig=signature(t),last=latest.get(k);
   const blocked=duplicate.has(k)||!!(last&&(last.at>at||(last.at===at&&last.sig!==sig)));
   if(!last || at>=last.at)latest.set(k,{at,sig:blocked?null:sig});
   return blocked?{...t,fresh:false}:t;
 });
 // Bound support data independently of the lifetime of this screen.
 // Preserve independently keyed SAMPLE and LIVE rows (5,000 per response).
 while(latest.size>10000)latest.delete(latest.keys().next().value);
 return {...result,trains:rows,recent:latest,receivedAt:now};
}
module.exports={seoulStamp,windowOf,shiftStation,identity,describe,safeSnapshot};
