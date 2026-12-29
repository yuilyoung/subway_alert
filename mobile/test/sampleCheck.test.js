const test=require('node:test');
const assert=require('node:assert/strict');
const {startMonitor,monitorRequest,monitorView,monitorAvailability,cancelStaleSession}=require('../src/monitorApi');

const now=Date.parse('2026-12-21T08:00:00+09:00');
const iso=delta=>new Date(now+delta).toISOString();
const session={id:'32e00201-67b3-4a5c-a77b-2ef0c2af1e4e',sessionToken:'0a'.repeat(32),
 server:'https://fixture.invalid',accessToken:'x'.repeat(43)};
const train={lineId:'2',trainId:'0202',direction:'INNER',express:false,fresh:true,observedAt:iso(0)};
const base={mode:'TEST',status:'TRACKING',expiresAt:iso(3600000),deliveryStatus:'NONE',
 pollStatus:'SAMPLE_PARTIAL',fcmAvailable:true};
const initial={intervalMs:120000,freshnessMs:60000,lastCheckedAt:null,lastObservedAt:null,
 observation:'NOT_CHECKED',nextCheckNotBefore:null,remaining:600};
const check={...initial,intervalMs:90000,lastCheckedAt:iso(-1000),lastObservedAt:iso(-61000),
 observation:'FRESH',nextCheckNotBefore:iso(89000),remaining:599};
const reply=value=>async()=>({ok:true,json:async()=>({...session,...base,...value})});
const availability=(changes={},sampleCheck=check,at=now)=>monitorAvailability(monitorView({...base,sampleCheck,...changes}),at);

test('POST, GET, manual test and DELETE retain the check snapshot without copying extra fields',async()=>{
 const created=await startMonitor(session.server,{...session,train,previousStation:'선릉',destinationStation:'역삼',
  fcmToken:'fixture'},false,reply({pollStatus:'NOT_POLLED',sampleCheck:initial}),now);
 assert.deepEqual(monitorView(created).sampleCheck,initial);
 for(const action of ['status','test','cancel']){
  const status=action==='cancel'?'CANCELLED':'TRACKING';
  const sampleCheck={...check,sessionToken:session.sessionToken,extra:{id:session.id}};
  const result=await monitorRequest(session.server,session,action,false,reply({status,sampleCheck}));
  assert.deepEqual(result,{...base,status,sampleCheck:check});
 }
});

test('freshness is reported as observed at check time, never aged or renewed by phone time',()=>{
 for(const snapshot of [initial,check,{...check,observation:'STALE',lastObservedAt:iso(-61001)},
    ...['NOT_FOUND','TIME_UNKNOWN'].map(observation=>({...check,observation,lastObservedAt:null}))]){
  assert.deepEqual(monitorView({...base,sampleCheck:snapshot}).sampleCheck,snapshot);
 }
 for(const at of [now-45000,now+120000])assert.equal(availability({},check,at).earliestCheck,check.nextCheckNotBefore);
});

test('no lower bound is advertised for an inactive, blocked, exhausted or expiring session',()=>{
 for(const changes of [{status:'EXPIRED'},{status:'CANCELLED'},{status:'SAMPLE_MATCHED'},
    {expiresAt:iso(0)},{expiresAt:check.nextCheckNotBefore},{expiresAt:iso(1000)},
    ...['NOT_POLLED','SOURCE_BLOCKED','PROVIDER_ERROR','DAILY_LIMIT',undefined].map(pollStatus=>({pollStatus}))])
  assert.equal(availability(changes).earliestCheck,null);
 assert.equal(availability({sampleCheck:undefined}).earliestCheck,null);
 for(const snapshot of [initial,null,{...check,automatic:'WAITING'},{...check,remaining:0},{...check,nextCheckNotBefore:null},
    {...check,nextCheckNotBefore:iso(88999)}])
  assert.equal(availability({},snapshot).earliestCheck,null);
 assert.equal(availability().earliestCheck,check.nextCheckNotBefore);
});

test('WAITING reserves delivery but does not conflate it with a manual send or device receipt',()=>{
 for(const automatic of ['NONE','WAITING','MISSED','ATTEMPTED']){
  const snapshot={...check,automatic};
  const view=monitorView({...base,sampleCheck:snapshot});
  assert.deepEqual(view.sampleCheck,snapshot);
  assert.equal(view.deliveryStatus,'NONE');
  assert.equal(monitorAvailability(view,now).canTest,automatic!=='WAITING');
 }
 assert.equal(availability().canTest,true);
 const partial=monitorView({...base,sampleCheck:{automatic:'WAITING',observation:'NEW'}});
 assert.deepEqual(monitorView(partial).sampleCheck,{automatic:'WAITING'});
 assert.equal(monitorAvailability(partial,now).canTest,false);
 assert.equal(availability({}, {...check,automatic:'UNKNOWN_FUTURE_STATE'}).canTest,true);
 assert.equal(availability({deliveryStatus:'SENDING'}, {...check,automatic:'MISSED'}).canTest,false);
});

test('unknown and malformed optional snapshots never block status, cancellation or local cleanup',async()=>{
 for(const sampleCheck of [undefined,null,42,'unknown',[],{},...[
   {remaining:601},{remaining:1.5},{remaining:-1},{remaining:'9'},{intervalMs:0},{freshnessMs:-1},
   {lastCheckedAt:'invalid'},{lastObservedAt:null},{nextCheckNotBefore:'2026-01-01'},
   {observation:'NEW'},{observation:['FRESH']}
 ].map(changes=>({...check,...changes}))]){
  assert.deepEqual(await monitorRequest(session.server,session,'status',false,reply({sampleCheck})),base);
  let removed=false;
  const result=await cancelStaleSession(session,false,reply({status:'CANCELLED',sampleCheck}),async()=>{removed=true;});
  assert.deepEqual(result,{...base,status:'CANCELLED'});
  assert.equal(removed,true);
 }
 const unknown=monitorView({...base,sampleCheck:{...check,automatic:'UNKNOWN_FUTURE_STATE'}});
 assert.deepEqual(unknown.sampleCheck,check);
});
