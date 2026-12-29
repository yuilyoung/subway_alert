const test=require('node:test');
const assert=require('node:assert/strict');
const {seoulStamp,windowOf,shiftStation,identity,describe}=require('../src/boardState');
const main=['1','2','3','4','5','6'].map(id=>({id,route:'MAIN'}));
const branch=main.slice(0,4).map(s=>({...s,route:'SEONGSU'}));
const now=Date.parse('2026-12-25T23:15:14Z');
const train={lineId:'2',trainId:'002',station:'선릉',observedAt:new Date(now).toISOString(),state:'DEPARTED',direction:'INNER',fresh:true};
test('reversed loops connect at the ends and a branch never wraps',()=>{
 const ids=rows=>rows.map(s=>s.id);
 assert.deepEqual(ids(windowOf(main,'1')),['5','6','1','2','3']);
 assert.deepEqual(ids(windowOf(main,'1',true)),['3','2','1','6','5']);
 assert.deepEqual(ids(windowOf(branch,'4')),['1','2','3','4']);
 assert.equal(shiftStation(main,'1',true,1).id,'6');
 assert.equal(shiftStation(branch,'1',true,1).id,'1');
 assert.deepEqual(windowOf(main,'other'),[]);
});
test('interest identifier cannot cross data mode, direction or leading zero',()=>{
 for(const [mode,row] of [['LIVE',train],['SAMPLE',{...train,direction:'OUTER'}],['SAMPLE',{...train,trainId:'2'}]])
  assert.notEqual(identity('SAMPLE',train),identity(mode,row));
});
test('late, invalid, server-stale and cached observations never offer a next station',()=>{
 const row={train,freshness:'fresh',nextStation:{name:'역삼'}};
 assert.equal(describe(row,now+60000).next,'역삼');
 for(const description of [describe(row,now+60001),describe(row,now,true),
  describe({...row,freshness:'unknown'},now),describe({...row,train:{...train,fresh:false}},now),
  describe({...row,train:{...train,observedAt:null}},now)]){
   assert.equal(description.valid,false);assert.equal(description.next,null);
 }
 assert.equal(seoulStamp(now),'12-26 08:15:14');
 assert.equal(seoulStamp(null),'시각 미확인');
});

const {safeSnapshot}=require('../src/boardState');
test('conflicts, equal-time replays and older data cannot reactivate a test',()=>{
 const snapshot=(trains,prev,mode='SAMPLE')=>safeSnapshot({mode,trains},prev,now);
 const a=snapshot([train,{...train,station:'삼성'}]);
 assert.ok(a.trains.every(t=>!t.fresh));
 const single=snapshot([train],a);
 assert.equal(single.trains[0].fresh,false);
 const old=snapshot([{...train,observedAt:new Date(now-5000).toISOString()}],single);
 assert.equal(old.trains[0].fresh,false);
 const absent=snapshot([],old);
 assert.equal(snapshot([train],absent).trains[0].fresh,false);
 assert.equal(snapshot([train],absent,'LIVE').trains[0].fresh,true);
 const next=snapshot([{...train,observedAt:new Date(now+1000).toISOString()}],old);
 assert.equal(next.trains[0].fresh,true);
});
test('an expired row does not displace a valid observation with the same train ID',()=>{
 const expired={...train,station:'삼성',observedAt:new Date(now-61000).toISOString()};
 const r=safeSnapshot({mode:'SAMPLE',trains:[expired,train]},null,now);
 assert.equal(r.trains[1],train);
 assert.equal(r.recent.size,1);
});

const {trainStatus}=require('../src/liveApi');
test('a future row cannot turn into a fresh pin on the next local timer tick',()=>{
 const future={...train,observedAt:new Date(now+30000).toISOString()};
 const first=safeSnapshot({mode:'SAMPLE',trains:[future]},null,now);
 assert.equal(trainStatus(first.trains[0],now+30001),'unknown');
 const refreshed=safeSnapshot({mode:'SAMPLE',trains:[future]},first,now+30001);
 assert.equal(trainStatus(refreshed.trains[0],now+30001),'fresh');
});
test('impossible dates are not silently normalized to fresh observations',()=>{
 const at=Date.parse('2026-03-01T00:00:00Z');
 for(const observedAt of ['2026-02-29T00:00:00Z','2026-02-28T24:00:00Z','2026-02-29T09:00:00+09:00']){
  const row={...train,observedAt};
  const s=safeSnapshot({mode:'LIVE',trains:[row]},null,at);
  assert.equal(trainStatus(s.trains[0],at),'unknown');
  assert.equal(s.recent.size,0);
  assert.equal(seoulStamp(s.trains[0].observedAt),'시각 미확인');
 }
 const leap={...train,observedAt:'2028-02-29T09:00:00.123+09:00'};
 assert.equal(trainStatus(leap,Date.parse('2028-02-29T00:00:01Z')),'fresh');
});
test('switching data sources preserves both observation windows without conflating train IDs',()=>{
 for(const [a,b] of [['SAMPLE','LIVE'],['LIVE','SAMPLE']]){
  const first=safeSnapshot({mode:a,trains:[train]},null,now);
  const other=safeSnapshot({mode:b,trains:[{...train,station:'삼성'}]},first,now);
  assert.equal(other.trains[0].fresh,true);
  const old={...train,observedAt:new Date(now-55000).toISOString(),station:'역삼'};
  const third=safeSnapshot({mode:a,trains:[old]},other,now);
  assert.equal(third.trains[0].fresh,false);
  assert.equal(safeSnapshot({mode:b,trains:[]},third,now+60001).recent.size,0);
 }
});
test('an unrecognized state does not enable a fresh train action',()=>{
 const snapshot=safeSnapshot({mode:'SAMPLE',trains:[{...train,state:'UNRECOGNIZED'}]},null,now);
 assert.equal(trainStatus(snapshot.trains[0],now),'unknown');
});
