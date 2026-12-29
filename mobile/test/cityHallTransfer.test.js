const {test} = require('node:test');
const assert = require('node:assert/strict');
const {LINE_STATIONS} = require('../src/lineObservations');
const {getStationFacts} = require('../src/stationFacts');
const {fareGuide} = require('../src/fareGuide');

const city = LINE_STATIONS.find(s => s.id === '201');
const request = {fromCode:'0151',toCode:'0201',arrivalTowards:'종각',departTowards:'충정로'};

test('City Hall has two distinct Line 2 restroom locations and no inferred gate direction', () => {
  const facts = getStationFacts(city);
  assert.deepEqual(facts.restrooms.map(r=>[r.gate,r.nearestExit,r.location]), [
    ['개찰구 안','10번 출구','지하 1층 9·10번 출구 옆'],
    ['개찰구 밖','11번 출구','지하 2층 환승 통로'],
  ]);
  assert.equal(facts.gateDirection, undefined);
  assert.equal(facts.exits, undefined);
  assert.deepEqual(facts.fastTransfers, []);
});

test('the Climate Card exception is conditional on boarding eligibility and scoped to reentry', () => {
  const choice = {kind:'reentry',stationId:'201',line:'2호선',elapsedMinutes:10,card:'climate'};
  const r = fareGuide(choice);
  assert.equal(r.status,'CHECK');
  assert.match(r.rules.join(' '), /기후동행카드.*승차.*역/);
  assert.equal(r.cardSource.url,'https://news.seoul.go.kr/traffic/archives/518844');
  assert.equal(r.cardSource.checkedAt,'2026-12-26');
  assert.equal(fareGuide({...choice,kind:'transfer'}).cardSource,undefined);
  assert.equal(fareGuide({...choice,card:'single'}).status,'OUTSIDE');
  assert.equal(fareGuide({...choice,card:'pass'}).status,'OUTSIDE');
  assert.equal(fareGuide({...choice,elapsedMinutes:16}).status,'OUTSIDE');
});

test('OA-22521 City Hall rows 7 to 10 distinguish the alighting door from the boarding door', () => {
  const {transferOptions,findTransfer} = require('../src/transferGuide');
  const options=transferOptions(city);
  assert.deepEqual(options.arrivals,['서울역','종각']);
  assert.deepEqual(options.departures,['충정로','을지로입구']);
  assert.match(options.source.url,/OA-22521/);
  assert.equal(options.source.checkedAt,'2026-12-26');
  for(const [row,arrivalTowards,departTowards,alight] of [
    [7,'서울역','충정로','1호차 1번 문'],[8,'서울역','을지로입구','1호차 1번 문'],
    [9,'종각','을지로입구','10호차 4번 문'],[10,'종각','충정로','10호차 4번 문'],
  ]) {
    const item=findTransfer(city,{...request,arrivalTowards,departTowards});
    assert.equal(item.row,row);
    assert.equal(item.alight,alight);
    assert.equal(item.board,'1호차 1번 문');
    assert.equal(item.gateDirection,undefined);
    assert.ok(Object.isFrozen(item));
  }
});

test('reverse travel, missing directions, other operators and ambiguous identifiers fail closed', () => {
  const {transferOptions,findTransfer} = require('../src/transferGuide');
  for (const change of [
    {fromCode:'0201',toCode:'0151',arrivalTowards:'충정로',departTowards:'종각'},
    {fromCode:'0201',toCode:'0151'},{toCode:'201'},{fromCode:151},{arrivalTowards:'서울'},
    {departTowards:'내선'},{arrivalTowards:undefined},{departTowards:undefined}
  ]) assert.equal(findTransfer(city,{...request,...change}),null);
  assert.equal(findTransfer(city,null),null);
  for(const station of [
    ...LINE_STATIONS.filter(s=>s!==city),null,{}, {...city,id:'0201'},{...city,id:201},
    {...city,name:'시청역'},{...city,operator:'한국철도공사'},{...city,route:'SINJEONG'},
    {...city,line:'1호선'},{...city,stationCode:'151'},{...city,transfers:[]},
  ]) {
    assert.equal(transferOptions(station),null);
    assert.equal(findTransfer(station,request),null);
  }
});
