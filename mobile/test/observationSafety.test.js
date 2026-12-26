const test=require('node:test');
const assert=require('node:assert/strict');
const {fetchTrains,normalizeResponse,observationStatus}=require('../src/liveApi');
const {createRegistrationFlow}=require('../src/registrationFlow');

const now=Date.parse('2026-12-26T00:00:00Z');
const connection={server:'https://offline.invalid',accessToken:'x'.repeat(32)};
const row={lineId:'2',trainId:'0202',direction:'INNER',station:'선릉',state:'ARRIVED',
  observedAt:new Date(now-90000).toISOString(),express:false,fresh:false};

test('a slow phone cannot override the server or request an FCM token for rejected data',async()=>{
  const clock=()=>now-45000;
  let tokens=0,posts=0,writes=0;
  const fetchImpl=async(url,options)=>{
    if(options.method==='POST')posts++;
    return {ok:true,json:async()=>({mode:'SAMPLE',trains:[row]})};
  };
  const flow=createRegistrationFlow({
    secureStore:{getItemAsync:async()=>null,setItemAsync:async()=>{writes++;}},
    crypto:{randomUUID:()=> 'c9ee7169-01cf-4e7e-bc6b-cbd706b3f362',getRandomBytesAsync:async n=>new Uint8Array(n)},
    fetchImpl,now:clock
  });
  await flow.restore();
  const [train]=(await fetchTrains(connection.server,false,fetchImpl,connection.accessToken)).trains;
  await assert.rejects(flow.start(connection,()=>connection,
    {train,previousStation:'선릉',destinationStation:'삼성'},async()=>{tokens++;return 'fake';}));
  assert.deepEqual({tokens,writes,posts},{tokens:0,writes:0,posts:0});
  assert.equal(flow.getState().record,null);
});

test('server rejection wins over a fresh-looking clock and neither side can extend the 60 second window',()=>{
  const [train]=normalizeResponse({mode:'SAMPLE',trains:[row]}).trains;
  assert.notEqual(observationStatus(train.observedAt,now-45000,train.fresh),'fresh');
  assert.equal(observationStatus(train.observedAt,now-30000,true),'fresh');
  assert.equal(observationStatus(train.observedAt,now-29999,true),'stale');
  assert.throws(()=>normalizeResponse({mode:'SAMPLE',trains:[{...row,fresh:'false'}]}),/형식/);
});

test('rows without server freshness are view-only and never schedule an expiry wake-up',()=>{
  const {nextObservationExpiry}=require('../src/liveApi');
  const rows=[undefined,null,false,true,true].map((fresh,i)=>
    ({...row,fresh,observedAt:new Date(now-59000+i*100).toISOString()}));
  const {trains}=normalizeResponse({mode:'SAMPLE',trains:rows});
  for(const train of trains.slice(0,3))
    assert.equal(observationStatus(train.observedAt,now,train.fresh),'unknown');
  assert.equal(nextObservationExpiry(trains.slice(0,3),now),Infinity);
  assert.equal(nextObservationExpiry(trains,now),now+1301);
  assert.equal(nextObservationExpiry(trains,now+1301),now+1401);
  assert.equal(nextObservationExpiry(trains,now+1401),Infinity);
});

test('the 59-second snapshot on a slow phone has one second left including transit',async t=>{
  let clock=now-45000;
  t.mock.method(Date,'now',()=>clock);
  const snapshot={mode:'SAMPLE',checkedAtMs:now,trains:[{...row,fresh:true,observedAt:new Date(now-59000).toISOString()}]};
  const lookup=await fetchTrains(connection.server,false,async()=>{
    clock+=750;
    return {ok:true,json:async()=>snapshot};
  },connection.accessToken);
  const train=lookup.trains[0];
  const {nextObservationExpiry}=require('../src/liveApi');
  const {validateSelection}=require('../src/monitorApi');
  assert.equal(nextObservationExpiry(lookup.trains,clock),clock+251);
  assert.doesNotThrow(()=>validateSelection(train,'선릉','삼성',clock+250));
  assert.throws(()=>validateSelection(train,'선릉','삼성',clock+251));
  assert.equal(train.observedAt,snapshot.trains[0].observedAt);
  for(const checkedAtMs of [null, 'now', NaN, -1])
    assert.throws(()=>normalizeResponse({...snapshot,checkedAtMs}),/형식/);
});

test('the server deadline survives a lost POST response and restoration of PENDING',async()=>{
  let clock=now-45000,saved,posts=0;
  const {trains:[train]}=normalizeResponse({mode:'SAMPLE',checkedAtMs:now,
    trains:[{...row,fresh:true,observedAt:new Date(now-59000).toISOString()}]},clock);
  const create=()=>createRegistrationFlow({
    secureStore:{getItemAsync:async()=>saved,setItemAsync:async(_,v)=>{saved=v;}},
    crypto:{randomUUID:()=> 'c9ee7169-01cf-4e7e-bc6b-cbd706b3f362',getRandomBytesAsync:async n=>new Uint8Array(n)},
    fetchImpl:async()=>{posts++;throw Error('lost');},now:()=>clock
  });
  const first=create();
  await first.restore();
  await assert.rejects(first.start(connection,()=>connection,
    {train,previousStation:'선릉',destinationStation:'삼성'},async()=>'fake'));
  assert.equal(posts,1);
  assert.equal(JSON.parse(saved).observedAt,train.observedAt);
  clock+=2000;
  const restored=create();
  await restored.restore();
  await assert.rejects(restored.retry(connection),/60초|오래/);
  assert.equal(posts,1);
  saved=JSON.stringify({...JSON.parse(saved),freshUntilMs:'invalid'});
  await assert.rejects(create().restore(),/저장/);
});
