const { test } = require('node:test');
const assert = require('node:assert/strict');
const { getStationFacts } = require('../src/stationFacts');
const stations = require('../src/stations');

const line = '2호선';

test('demo stops and the matching Line 2 public station numbers return the same facts', () => {
  const expected = [
    ['삼성', '219', '지하 1층', '개찰구 밖', '3번 출구'],
    ['선릉', '220', '지하 1층', '개찰구 밖', '1번 출구'],
    ['역삼', '221', '지하 2층', '개찰구 밖', '3번 출구'],
    ['강남', '222', '지하 1층', '개찰구 안', '12번 출구'],
    ['교대', '223', '지하 1층', '개찰구 밖', '4번 출구'],
    ['잠실', '216', '지하 1층', '개찰구 밖', '1번 출구'],
  ];
  for (const [name, id, floor, gate, nearestExit] of expected) {
    const facts = getStationFacts({ id, line, name, route: 'MAIN' });
    assert.equal(facts.stationCode, id);
    assert.equal(facts.operator, '서울교통공사');
    assert.equal(facts.name, name);
    assert.equal(facts.line, line);
    assert.deepEqual(facts, getStationFacts({ line, name }));
    if (name !== '잠실') assert.deepEqual(facts, getStationFacts(stations.find(s => s.name === name)));
    assert.equal(facts.restrooms.length, 1);
    const room = facts.restrooms[0];
    assert.ok(room.location.includes(floor));
    assert.equal(room.gate, gate);
    assert.equal(room.nearestExit, nearestExit);
    assert.equal(room.source.asOf, '2026-02-12');
    assert.equal(room.source.url, 'https://www.data.go.kr/data/15044453/fileData.do');
    assert.equal(facts.exits, undefined);
  }
});

test('rejects a different line, operator, branch, id or station, even if names overlap', () => {
  const station = { id: '220', line, name: '선릉' };
  for (const change of [
    { line: '수인분당선' }, { line: undefined }, { name: '선정릉' }, { name: '선릉역' },
    { operator: '한국철도공사' }, { route: 'BRANCH' }, { stationCode: '221' },
    { id: 'samsung' }, { id: '211-1' }, { id: '0220' }, { id: 220 }, { id: '' }, { id: null },
  ]) assert.equal(getStationFacts({ ...station, ...change }), null);
  for (const station of [null, undefined, '선릉', {}, { line, name: '용답' }, { line, name: '__proto__' }]) {
    assert.equal(getStationFacts(station), null);
  }
});

test('separate concourses stay separate and ambiguous nearest exits are withheld', () => {
  const rooms = name => getStationFacts({ name, line }).restrooms;
  assert.deepEqual(rooms('종합운동장').map(r => r.nearestExit), ['1번 출구', '5번 출구']);
  assert.deepEqual(rooms('사당').map(r => r.nearestExit), ['1번 출구', '7번 출구']);
  for (const name of ['상왕십리', '봉천', '신대방']) assert.equal(rooms(name)[0].nearestExit, null);
  assert.doesNotMatch(rooms('왕십리')[0].location, /층/);
});

test('every location has dated evidence and no transfer door is inferred from a transfer station', () => {
  const names = ('시청 을지로입구 을지로3가 을지로4가 동대문역사문화공원 신당 상왕십리 왕십리 한양대 뚝섬 성수 ' +
    '건대입구 구의 강변 잠실나루 잠실 잠실새내 종합운동장 삼성 선릉 역삼 강남 교대 서초 방배 사당 낙성대 ' +
    '서울대입구 봉천 신림 신대방 구로디지털단지 대림 신도림 문래 영등포구청 당산').split(' ');
  let count = 0;
  for (const [index, name] of names.entries()) {
    const id = String(201 + index);
    const facts = getStationFacts({ id, name, line });
    if (['신도림', '영등포구청'].includes(name)) {
      assert.equal(facts, null);
      continue;
    }
    assert.deepEqual(facts.fastTransfers, []);
    assert.equal(facts.sources.length, 2);
    for (const source of facts.sources) {
      assert.match(source.url, /^https:\/\/www\.data\.go\.kr\/data\/\d+\/fileData\.do$/);
      assert.match(source.asOf, /^\d{4}-\d\d-\d\d$/);
      assert.equal(source.checkedAt, '2026-12-26');
      assert.ok(source.title && source.asOf <= source.checkedAt);
    }
    for (const room of facts.restrooms) {
      assert.ok(facts.sources.includes(room.source));
      assert.match(room.gate, /^개찰구 (안|밖)$/);
      assert.ok(room.location);
      count++;
    }
  }
  assert.equal(count, 38);
});

test('Dorimcheon uses only its branch id, never a claimed external station code', () => {
  const station = { line, id: '234-1', name: '도림천', route: 'SINJEONG' };
  const facts = getStationFacts(station);
  assert.equal(facts.stationCode, null);
  assert.equal(facts.restrooms[0].location, '지상 1층 역무실 옆');
  assert.equal(facts.restrooms[0].gate, '개찰구 밖');
  assert.equal(facts.restrooms[0].nearestExit, '1번 출구');
  assert.equal(facts.restrooms[0].source.asOf, '2026-06-30');
  assert.deepEqual(facts.sources, [facts.restrooms[0].source]);
  for (const change of [{ route: 'MAIN' }, { id: '234' }, { name: '신도림' }, { stationCode: '234-1' }]) {
    assert.equal(getStationFacts({ ...station, ...change }), null);
  }
});
