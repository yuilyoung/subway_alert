const test = require('node:test');
const assert = require('node:assert/strict');
const {normalizeResponse} = require('../src/liveApi');
const {LINE_STATIONS, STATION_LINE_SOURCE, searchStations, lineObservations} = require('../src/lineObservations');

const now = Date.parse('2026-12-26T10:00:00+09:00');
const iso = ms => new Date(now+ms).toISOString();
const train = Object.freeze({lineId:'2', station:'삼성', trainId:'0202', direction:'INNER',
  state:'ARRIVED', observedAt:iso(-5000), fresh:true, express:false});
const byId = id => LINE_STATIONS.find(s => s.id===id);
const rows = data => data.stations.flatMap(s=>s.observations);
const one = (fields={}, at=now) => rows(lineObservations([{...train,...fields}], at))[0];

test('the complete main loop and two branches are distinct from both five-stop demos', () => {
  const loop = LINE_STATIONS.filter(s=>s.route==='MAIN');
  assert.equal(LINE_STATIONS.length,51);
  assert.equal(new Set(LINE_STATIONS.map(s=>s.id)).size,51);
  assert.equal(new Set(LINE_STATIONS.map(s=>s.name)).size,51);
  assert.deepEqual(loop.map(s=>s.id),Array.from({length:43},(_,i)=>String(201+i)));
  assert.ok(LINE_STATIONS.every(s=>s.line==='2호선' && Object.isFrozen(s) && Object.isFrozen(s.transfers)));
  assert.deepEqual(loop.slice(18,23).map(s=>s.name),require('../src/stations').map(s=>s.name));
  const demo = require('../../data/stations.sample.json');
  assert.deepEqual(loop.slice(18,23).map(s=>s.name),demo.stations.map(s=>s.name));
  assert.equal(demo.route.isCircular,false);
  assert.deepEqual(LINE_STATIONS.filter(s=>s.route==='SEONGSU').map(s=>s.name),['용답','신답','용두','신설동']);
  assert.deepEqual(LINE_STATIONS.filter(s=>s.route==='SINJEONG').map(s=>s.name),['도림천','양천구청','신정네거리','까치산']);
  assert.ok(STATION_LINE_SOURCE.url.startsWith('https://english.seoul.go.kr/'));
});

test('route transfers distinguish branches and namesakes from train and station identifiers', () => {
  assert.deepEqual(byId('211').transfers,['성수지선']);
  assert.deepEqual(byId('234').transfers,['1호선','신정지선']);
  assert.deepEqual(byId('211-4').transfers,['1호선','우이신설선']);
  assert.deepEqual(byId('234-4').transfers,['5호선']);
  assert.deepEqual(byId('239').transfers,['경의중앙선','공항철도']);
  assert.deepEqual(byId('240').transfers,[]);
  assert.deepEqual(byId('220').transfers,['수인분당선']);
  assert.deepEqual(byId('222').transfers,['신분당선']);
  assert.deepEqual(byId('223').transfers,['3호선']);
});

test('direction follows the actual cycle across city hall, not the ends of the demo or a branch', () => {
  for(const [station,direction,expected] of [
    ['시청','INNER','을지로입구'],['시청','OUTER','충정로'],['충정로','INNER','시청'],
    ['삼성','INNER','선릉'],['삼성','OUTER','종합운동장'],['교대','INNER','서초'],
    ['잠실','INNER','잠실새내'],['강남','OUTER','역삼'],['합정','INNER','홍대입구']
  ]) assert.equal(one({station,direction,state:'DEPARTED'}).nextStation.name,expected);
  for(const station of ['성수','신도림','신답','신정네거리','까치산','신설동'])
    for(const direction of ['INNER','OUTER']) assert.equal(one({station,direction}).nextStation,null);
});

test('search is partial, placement is exact and restricted to Line 2', () => {
  assert.deepEqual(searchStations(' 잠실 ').map(s=>s.name),['잠실나루','잠실','잠실새내']);
  assert.deepEqual(searchStations('211-3').map(s=>s.name),['용두']);
  assert.deepEqual(searchStations('무역센터').map(s=>s.name),['삼성']);
  assert.deepEqual(searchStations('역삼역').map(s=>s.id),['221']);
  assert.deepEqual(searchStations('미등록역'),[]);
  const known = ['삼성(무역센터)','교대(법원.검찰청)','신촌(지하)','시청역','동대문역사문화공원(DDP)'];
  const others = ['서울역','신촌(경의중앙선)','삼성(임의병기)','신천','강남구청','강남역사','강','219','신정'];
  const trains = [...known,...others].map((station,i)=>({...train,station,trainId:String(i)}));
  trains.push({...train,lineId:'1',station:'시청'}, {...train,lineId:undefined,station:'신촌'});
  const result = lineObservations(trains,now);
  assert.equal(rows(result).length,known.length);
  assert.deepEqual(result.unplaced.map(r=>r.train.station),[...others,'시청','신촌']);
  assert.ok(result.unplaced.every(r=>r.nextStation===null));
});

test('station and train filters keep identity, multiple observations and the full-route neighbour', () => {
  const other = Object.freeze({...train,trainId:'0909',direction:'OUTER'});
  const unknown = Object.freeze({...train,trainId:'0900',station:'기타역'});
  const input = Object.freeze([train,other,unknown]);
  const station = lineObservations(input,now,'삼성역');
  assert.equal(station.stations.length,1);
  assert.equal(rows(station).length,2);
  assert.equal(rows(station)[0].train,train);
  assert.equal(rows(station)[1].nextStation.name,'종합운동장');
  const filtered = lineObservations(input,now,'090');
  assert.deepEqual(rows(filtered).map(r=>r.train),[other]);
  assert.equal(filtered.unplaced[0].train,unknown);
  assert.equal(lineObservations([],now).stations.length,51);
  assert.deepEqual(rows(lineObservations([],now)),[]);
});

test('only recent ordinary observations at or leaving a main stop can indicate an adjacent station', () => {
  assert.equal(one({observedAt:iso(-60000)}).nextStation.name,'선릉');
  assert.equal(one({observedAt:iso(-60001)}).freshness,'stale');
  for(const invalid of [{state:'ENTERING'},{state:'PREVIOUS_DEPARTED'},{state:'?'},
    {express:true},{express:null},{direction:'UP'},{direction:undefined},{observedAt:iso(-60001)},
    {observedAt:null},{observedAt:'bad'},{observedAt:iso(5001)},{fresh:false},{fresh:undefined}])
    assert.equal(one(invalid).nextStation,null);
  assert.equal(one({fresh:false}).freshness,'unknown');
  assert.equal(one({fresh:undefined}).freshness,'unknown');
  assert.equal(one({},Number.NaN).nextStation,null);
  const slow = normalizeResponse({mode:'SAMPLE',checkedAtMs:now,trains:[{...train,observedAt:iso(-59000)}]},now-45000);
  assert.equal(rows(lineObservations(slow.trains,now-44000))[0].nextStation.name,'선릉');
  assert.equal(rows(lineObservations(slow.trains,now-43999))[0].nextStation,null);
});

test('a conflicting train cannot gain a next station by filtering out the contradictory row', () => {
  const conflict = {...train, station:'선릉'};
  const data = lineObservations([train,conflict], now, '삼성');
  assert.equal(rows(data)[0].freshness,'unknown');
  assert.equal(rows(data)[0].nextStation,null);
  const old = {...conflict,observedAt:iso(-70000)};
  assert.equal(rows(lineObservations([train,old],now,'삼성'))[0].nextStation.name,'선릉');
});
