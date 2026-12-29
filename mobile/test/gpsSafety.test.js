const test=require('node:test');
const assert=require('node:assert/strict');
const {createStorage,suggestionKey}=require('../src/storage');
const {createLocationTask,scheduleAdjacentDemo}=require('../src/locationTask');
const stations=require('../src/stations');
const start=new Date(2026,9,26,8).getTime();
const route={id:'demo',from:'samsung',to:'yeoksam',startedAt:start};

function fix(id,timestamp,overrides={}){
 const station=stations.find(s=>s.id===id);
 return {coords:{latitude:station.lat,longitude:station.lon,accuracy:10,...overrides},timestamp};
}
async function fixture(config={active:route}){
 const data=new Map(),alerts=[];
 const storage={getItem:async k=>data.get(k)??null,setItem:async(k,v)=>{data.set(k,v);}};
 const store=createStorage(storage);
 await store.writeConfig(config);
 const f={store,storage,alerts,time:start,elapsed:0,stops:0};
 f.restart=()=>{f.send=createLocationTask({store,storage,now:()=>f.time,monotonicNow:()=>f.elapsed,
   notify:async(title,body)=>{alerts.push({title,body});},stopMonitoring:async()=>{f.stops++;}}).handleLocations;};
 f.restart();
 f.at=async(id,ms)=>{f.time=start+ms;await f.send([fix(id,f.time)]);};
 return f;
}
async function held(f){
 assert.equal(f.alerts.length,0);
 assert.equal(f.stops,0);
 assert.equal((await f.store.readState()).active.id,route.id);
}
function privateDemo({title,body}){
 assert.match(title,/데모/);
 assert.doesNotMatch(title+' '+body,/삼성|선릉|역삼|강남|교대|하차할 준비|다음 역/);
}

test('starting on the destination side cannot establish the selected direction',async()=>{
 const f=await fixture();
 await f.at('yeoksam',0);
 await f.at('seolleung',90000);
 await held(f);
});

test('a destination fix cancels earlier approach evidence and legacy outside flags cannot arm',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 await f.at('yeoksam',60000);
 await f.at('seolleung',120000);
 await held(f);
 await f.store.writeProgress(route.id,{wasOutside:true,lastTimestamp:f.time});
 await f.at('seolleung',135000);
 await held(f);
});

test('an overnight gap requires new evidence on the departure side',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 await f.at('seolleung',86400000);
 await held(f);
});

test('the latest fix in a batch must still be near the target, regardless of input order',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 f.time+=120000;
 await f.send([fix('seolleung',f.time,{longitude:127.043}),fix('seolleung',f.time-30000)]);
 await held(f);
});

test('a low accuracy final fix must not be replaced by an earlier apparent arrival',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 f.time+=90000;
 await f.send([fix('seolleung',f.time-15000),fix('yeoksam',f.time,{accuracy:300})]);
 await held(f);
});

test('conflicting fixes with the same latest timestamp cannot establish arrival',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 f.time+=90000;
 await f.send([fix('seolleung',f.time),fix('yeoksam',f.time)]);
 await held(f);
});

for(const commute of [false,true]){
 const name=commute?'commute':'trip';
 async function activeFixture(){
  const f=commute
    ? await fixture({automation:true,favorites:[{...route,enabled:true,
      schedule:{days:[1],start:'07:00',end:'09:00'}}]})
    : await fixture();
  if(!commute)await f.at('samsung',0);
  f.time=start+90000;
  return f;
 }

 test(name+' cannot revive a fix already stale when the callback arrived',async()=>{
  const f=await activeFixture();
  const pending=f.send([fix(commute?'samsung':'seolleung',f.time-31000)]);
  f.time-=2000;
  await pending;
  assert.equal(f.alerts.length,0);
 });

 test(name+' cannot revive a previously expired fix from a duplicate callback',async()=>{
  const f=await activeFixture();
  const sample=fix(commute?'samsung':'seolleung',f.time-31000);
  await f.send([sample]);
  f.time-=2000;
  await f.send([sample]);
  assert.equal(f.alerts.length,0);
 });

 test(name+' expires while awaiting storage even when the wall clock rolls back',async()=>{
  const f=await activeFixture();
  const read=f.store.readState;
  f.store.readState=async()=>{
   f.store.readState=read;
   f.elapsed+=2100;
   f.time-=2000;
   return read();
  };
  await f.send([fix(commute?'samsung':'seolleung',f.time-29000)]);
  assert.equal(f.alerts.length,0);
 });

 test(name+' blocks conflicting callbacks with the same timestamp and accepts a newer fix',async()=>{
  const f=await activeFixture();
  const target=commute?'samsung':'seolleung';
  const read=f.store.readState;
  let competing;
  f.store.readState=async()=>{
   f.store.readState=read;
   competing=f.send([fix('yeoksam',f.time)]);
   return read();
  };
  await f.send([fix(target,f.time)]);
  await competing;
  assert.equal(f.alerts.length,0);
  f.time+=1000;
  await f.send([fix(target,f.time)]);
  assert.equal(f.alerts.length,1);
 });
}

test('the current fix is rechecked after the final storage wait before notification',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 const read=f.store.readState;
 let reads=0;
 f.store.readState=async()=>{const state=await read();if(++reads===2)f.time+=2000;return state;};
 f.time+=120000;
 await f.send([fix('seolleung',f.time-29500)]);
 await held(f);
});

test('a failed completion write cannot cause a second notification after task recreation',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 const write=f.store.writeProgress;
 f.store.writeProgress=async(id,p)=>{
  if(p.completed){f.store.writeProgress=write;throw Error('failed completion');}
  await write(id,p);
 };
 await assert.rejects(f.at('seolleung',90000),/failed completion/);
 f.restart();
 await f.at('seolleung',105000);
 assert.equal(f.alerts.length,1);
 assert.equal(f.stops,1);
 assert.equal((await f.store.readState()).active,null);
});

test('both directions allow a recent on-route approach and reveal no station names',async()=>{
 for(const [from,to,anchor,target] of [
  ['samsung','yeoksam','samsung','seolleung'],
  ['gyodae','samsung','yeoksam','seolleung'],
  ['samsung','gyodae','yeoksam','gangnam']
 ]){
  const f=await fixture({active:{...route,from,to}});
  await f.at(anchor,0);
  await f.at(target,90000);
  assert.equal(f.alerts.length,1);
  privateDemo(f.alerts[0]);
  assert.equal(f.stops,1);
 }
});

test('commute confirmations do not expose the journey to the notification scheduler',async()=>{
 const f=await fixture({automation:true,favorites:[{...route,enabled:true,schedule:{days:[1],start:'07:00',end:'09:00'}}]});
 await f.at('samsung',0);
 assert.equal(f.alerts.length,1);
 privateDemo(f.alerts[0]);
});

test('a newer location supersedes a commute fix during the claim read or write',async t=>{
 for(const method of ['getItem','setItem']){
  await t.test(method,async()=>{
   const f=await fixture({automation:true,favorites:[{...route,enabled:true,
    schedule:{days:[1],start:'07:00',end:'09:00'}}]});
   const access=f.storage[method];
   let later;
   f.storage[method]=async(key,...args)=>{
    if(key===suggestionKey(route.id)){
     f.storage[method]=access;
     f.time+=20000;
     later=f.send([fix('yeoksam',f.time)]);
    }
    return access(key,...args);
   };
   await f.at('samsung',0);
   assert.ok(later,'the competing location arrived during native storage');
   await later;
   assert.equal(f.alerts.length,0);
  });
 }
});

test('one-stop route notification never forwards the destination from the app',async()=>{
 let request;
 const notifications={AndroidNotificationPriority:{HIGH:4},scheduleNotificationAsync:async value=>{request=value;}};
 await scheduleAdjacentDemo(notifications,'한 정거장 경로 (데모)','현재 출발역이 선릉의 이전 역입니다.');
 privateDemo(request.content);
 assert.equal(request.trigger.channelId,'default');
});

test('a return from the destination side cannot reuse an older approach',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 f.time+=120000;
 await f.send([fix('seolleung',f.time-30000),fix('seolleung',f.time,{longitude:127.043})]);
 await f.at('seolleung',135000);
 await held(f);
});

test('a newer queued location supersedes a fix waiting on storage',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 f.time+=90000;
 const read=f.store.readState;
 let later;
 f.store.readState=async()=>{
  f.store.readState=read;
  later=f.send([fix('yeoksam',f.time)]);
  return read();
 };
 await f.send([fix('seolleung',f.time-15000)]);
 await later;
 await held(f);
});

test('completion observed during the progress read cannot be overwritten by a second claim',async()=>{
 const f=await fixture();
 const read=f.store.readProgress;
 f.store.readProgress=async id=>{
  await f.store.writeProgress(id,{completed:true,lastTimestamp:start+1000});
  return read(id);
 };
 f.time+=15000;
 await f.send([fix('samsung',start+2000),fix('seolleung',f.time)]);
 assert.equal(f.alerts.length,0);
 assert.equal((await f.store.readState()).active,null);
});

test('failed claim storage prevents dispatch until a safe retry',async()=>{
 const f=await fixture();
 await f.at('samsung',0);
 const write=f.store.writeProgress;
 f.store.writeProgress=async()=>{f.store.writeProgress=write;throw Error('claim failed');};
 await assert.rejects(f.at('seolleung',90000),/claim failed/);
 await held(f);
 await f.at('seolleung',105000);
 assert.equal(f.alerts.length,1);
 assert.equal(f.stops,1);
});

test('Android 8+ rejects a muted location channel without querying unsupported Android 7 APIs',async()=>{
 const {assertLocationChannelEnabled}=require('../src/locationTask');
 const checked=[];
 const notifications={AndroidImportance:{NONE:2,HIGH:6},
  getNotificationChannelAsync:async id=>{checked.push(id);return {importance:2};}};
 const android=Version=>({OS:'android',Version});
 await assertLocationChannelEnabled(notifications,android(25));
 await assertLocationChannelEnabled(notifications,{OS:'ios',Version:26});
 await assertLocationChannelEnabled({},android(26));
 assert.deepEqual(checked,[]);
 await assert.rejects(assertLocationChannelEnabled(notifications,android(26)),/알림 채널/);
 assert.deepEqual(checked,['default']);
 await assertLocationChannelEnabled({...notifications,getNotificationChannelAsync:async()=>({importance:6})},android(35));
});

test('a configured Android channel API must return a usable channel',async()=>{
 const {assertLocationChannelEnabled}=require('../src/locationTask');
 const api={OS:'android',Version:34};
 for(const value of [null,{}, {importance:0}, {importance:'6'}]){
  await assert.rejects(assertLocationChannelEnabled({AndroidImportance:{NONE:2},
    getNotificationChannelAsync:async()=>value},api),/알림 채널/);
 }
});
