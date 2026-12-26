const test=require('node:test');
const assert=require('node:assert/strict');
const {startMonitor,monitorRequest,monitorView,monitorAvailability}=require('../src/monitorApi');
const {createRegistrationFlow}=require('../src/registrationFlow');

const now=Date.parse('2026-12-21T08:00:00+09:00');
const server='https://fixture.invalid',accessToken='x'.repeat(43);
const id='32e00201-67b3-4a5c-a77b-2ef0c2af1e4e',sessionToken='0a'.repeat(32);
const session={id,sessionToken,server,accessToken};
const train={lineId:'2',trainId:'0202',direction:'INNER',express:false,fresh:true,observedAt:new Date(now).toISOString()};
const selection={train,previousStation:'선릉',destinationStation:'역삼'};
const legacy={id,sessionToken,mode:'TEST',status:'TRACKING',expiresAt:new Date(now+1000).toISOString()};
const blocked={...legacy,deliveryStatus:'NONE',pollStatus:'DAILY_LIMIT',fcmAvailable:false};
const reply=value=>async()=>({ok:true,json:async()=>value});
const start=value=>startMonitor(server,{...session,...selection,fcmToken:'local-fixture'},false,reply(value),now);

test('registration and refresh preserve polling and FCM limits without credentials in the view',async()=>{
 const created=await start(blocked);
 assert.equal(created.pollStatus,'DAILY_LIMIT');
 assert.equal(created.fcmAvailable,false);
 const expected={mode:'TEST',status:'TRACKING',expiresAt:legacy.expiresAt,
  deliveryStatus:'NONE',pollStatus:'DAILY_LIMIT',fcmAvailable:false};
 assert.deepEqual(monitorView(created),expected);
 for(const action of ['status','test','cancel']){
  const status=action==='cancel'?'CANCELLED':'TRACKING';
  const result=await monitorRequest(server,session,action,false,reply({...blocked,status}));
  assert.deepEqual(result,{...expected,status});
 }
});

test('missing legacy fields remain unknown and a manual test still works',async()=>{
 for(const value of [await start(legacy),await monitorRequest(server,session,'status',false,reply(legacy))]){
  assert.equal(value.deliveryStatus??null,null);
  assert.equal(value.pollStatus??null,null);
  assert.equal(value.fcmAvailable??null,null);
  assert.equal(monitorAvailability(value,now).canTest,true);
 }
});

test('automatic polling limits are independent of manual push availability',()=>{
 for(const pollStatus of ['DAILY_LIMIT','SOURCE_BLOCKED','PROVIDER_ERROR']){
  const state=monitorAvailability({...blocked,pollStatus,fcmAvailable:true},now);
  assert.equal(state.pollBlocked,true);
  assert.equal(state.canTest,true);
 }
 assert.equal(monitorAvailability(blocked,now).canTest,false);
 assert.equal(monitorAvailability({...legacy,deliveryStatus:'UNAVAILABLE'},now).canTest,false);
 assert.equal(monitorAvailability({...legacy,deliveryStatus:'SENDING'},now).canTest,false);
});

test('pending, matched, cancelled or expired sessions cannot send another manual test',()=>{
 for(const value of [null,...['SAMPLE_MATCHED','CANCELLED','EXPIRED'].map(status=>({...legacy,status}))])
  assert.equal(monitorAvailability(value,now).canTest,false);
 assert.equal(monitorAvailability(legacy,now+999).canTest,true);
 assert.equal(monitorAvailability(legacy,now+1000).elapsed,true);
 assert.equal(monitorAvailability(legacy,now+1000).canTest,false);
});

test('unrecognized optional fields are rejected on both POST and status responses',async()=>{
 for(const data of [{pollStatus:'ACTIVE'},{deliveryStatus:'DELIVERED'},{fcmAvailable:'false'}]){
  const value={...legacy,...data};
  await assert.rejects(start(value),/응답/);
  await assert.rejects(monitorRequest(server,session,'status',false,reply(value)),/응답/);
 }
});

test('invalid registration details keep PENDING recoverable by lookup and cancellation',async()=>{
 const connection={server,accessToken};
 let saved=null;
 const flow=createRegistrationFlow({now:()=>now,
  secureStore:{getItemAsync:async()=>saved,setItemAsync:async(_,v)=>{saved=v;},deleteItemAsync:async()=>{saved=null;}},
  crypto:{randomUUID:()=>id,getRandomBytesAsync:async n=>new Uint8Array(n).fill(10)},
  fetchImpl:async(_,options)=>reply(options.method==='POST'?{...blocked,fcmAvailable:'false'}:
   options.method==='DELETE'?{...blocked,status:'CANCELLED'}:blocked)()});
 await flow.restore();
 await assert.rejects(flow.start(connection,()=>connection,selection,async()=>'local-fixture'),/응답/);
 assert.equal(JSON.parse(saved).phase,'PENDING');
 const recovered=await flow.status(connection);
 assert.equal(recovered.pollStatus,'DAILY_LIMIT');
 assert.equal(recovered.fcmAvailable,false);
 assert.equal(JSON.parse(saved).phase,'ACTIVE');
 await flow.cancel(connection);
 assert.equal(saved,null);
});

test('legacy durable receipts preserve an unknown delivery without inventing gateway state',()=>{
 const restored={mode:'TEST',status:'CANCELLED',expiresAt:legacy.expiresAt,
  deliveryStatus:'UNKNOWN',pollStatus:'NOT_POLLED'};
 assert.deepEqual(monitorView(restored),restored);
 assert.equal(monitorAvailability(restored,now).canTest,false);
});
