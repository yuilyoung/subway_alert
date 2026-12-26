const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fareGuide, FARE_SOURCES } = require('../src/fareGuide');

const card = { card: 'prepaid', tagged: true, sameCard: true, transfersUsed: 0 };
const reentry = Object.freeze({
  ...card, kind: 'reentry', stationId: 'gangnam', line: '2호선',
  reentryStationId: '222', reentryLine: '2호선', elapsedMinutes: 15, usedReentry: false,
});
const transfer = Object.freeze({
  ...card, kind: 'transfer', eligibleRoute: true, elapsedMinutes: 30, nextBoardingTime: '12:00',
});

test('time alone explains the window without promising a fare', () => {
  for (const [kind, elapsedMinutes, outcome, message] of [
    ['reentry', 15, 'CHECK', /15분 이내/], ['reentry', 15.01, 'OUTSIDE', /15분/],
    ['transfer', 30, 'CHECK', /30분 이내/], ['transfer', 45, 'CHECK', /21:00.*07:00/],
    ['transfer', 60, 'CHECK', /60분/], ['transfer', 60.01, 'OUTSIDE', /60분/],
  ]) {
    const result = fareGuide({ kind, elapsedMinutes });
    assert.equal(result.status, outcome);
    assert.match(result.message, message);
    assert.doesNotMatch(result.message, /무료|보장|확정/);
    assert.equal(result.sourceUrl, FARE_SOURCES[kind]);
    assert.equal(result.checkedOn, '2026-12-26');
  }
  assert.match(FARE_SOURCES.reentry, /seoul\.go\.kr\/traffic\/archives\/510086$/);
  assert.match(FARE_SOURCES.transfer, /seoul\.go\.kr\/traffic\/transfer_discount$/);
});

test('same line and gate within 15 minutes uses one transfer and may add distance charges', () => {
  for (const [stationId, reentryStationId] of [
    ['samsung', '219'], ['seolleung', '220'], ['yeoksam', '221'], ['gangnam', '222'], ['gyodae', '223'],
  ]) {
    const result = fareGuide({ ...reentry, stationId, reentryStationId, card: 'postpaid' });
    assert.equal(result.status, 'POSSIBLE');
    assert.match(result.rules.join(' '), /환승 1회/);
    assert.match(result.rules.join(' '), /거리.*추가/);
  }
  for (const change of [{ reentryStationId: '221' }, { reentryLine: '신분당선' },
    { usedReentry: true }, { elapsedMinutes: 15 + 1 / 60, nextBoardingTime: '23:00' }]) {
    assert.equal(fareGuide({ ...reentry, ...change }).status, 'OUTSIDE');
  }
});

test('only the Seoul reentry policy has a verified exact start date and a 15-minute boundary', () => {
  const edge = fareGuide(reentry);
  assert.equal(edge.effectiveOn, '2023-10-07');
  assert.equal(edge.status, 'POSSIBLE');
  assert.match(edge.message, /실제 태그.*15분.*넘/);
  assert.equal(fareGuide(transfer).effectiveOn, undefined);
  assert.equal(fareGuide({}).effectiveOn, undefined);
});

test('unverified stops, operators, incomplete information and conflicting inputs stay unconfirmed', () => {
  for (const stationId of ['unknown', '강남', '222 ', 222, '200', '244', '211-1', '__proto__', null]) {
    assert.equal(fareGuide({ ...reentry, stationId, reentryStationId: stationId }).status, 'CHECK');
  }
  for (const change of [{ operator: '다른 기관' }, { reentryOperator: '다른 기관' },
    { route: 'BRANCH' }, { reentryRoute: 'BRANCH' }, { line: '신분당선', reentryLine: '신분당선' },
    { line: undefined }, { reentryStationId: undefined }, { reentryLine: '' },
    { usedReentry: 'false' }, { usedReentry: undefined }, { transfersUsed: 4 }]) {
    assert.equal(fareGuide({ ...reentry, ...change }).status, 'CHECK');
  }
});

test('a main-loop station code cannot override a conflicting line or branch', () => {
  for (const id of ['201', '211', '234', '240']) {
    const stop = { ...reentry, stationId: id, reentryStationId: id, route: 'MAIN', reentryRoute: 'MAIN' };
    assert.equal(fareGuide(stop).status, 'POSSIBLE');
    assert.equal(fareGuide({ ...stop, reentryRoute: 'SEONGSU' }).status, 'CHECK');
    assert.equal(fareGuide({ ...stop, reentryLine: '1호선' }).status, 'OUTSIDE');
  }
});

test('day and night depend on the next boarding time in Korea, including exact boundaries', () => {
  for (const [nextBoardingTime, elapsedMinutes, expected] of [
    ['20:59', 30, 'POSSIBLE'], ['20:59', 30.01, 'OUTSIDE'], ['21:00', 60, 'POSSIBLE'],
    ['23:59', 60.01, 'OUTSIDE'], ['00:00', 60, 'POSSIBLE'], ['06:59', 60, 'POSSIBLE'],
    ['07:00', 30.01, 'OUTSIDE'], ['07:00', 30, 'POSSIBLE'],
  ]) assert.equal(fareGuide({ ...transfer, nextBoardingTime, elapsedMinutes }).status, expected);
  for (const nextBoardingTime of [undefined, null, '7:00', '07:60', '24:00', ' 21:00', '21:00Z', 2100]) {
    assert.equal(fareGuide({ ...transfer, nextBoardingTime, elapsedMinutes: 45 }).status, 'CHECK');
  }
});

test('four transfers cap bus and rail journeys, with a separate route check', () => {
  assert.equal(fareGuide({ ...transfer, transfersUsed: 3 }).status, 'POSSIBLE');
  assert.equal(fareGuide({ ...transfer, transfersUsed: 4 }).status, 'OUTSIDE');
  assert.equal(fareGuide({ ...transfer, eligibleRoute: false }).status, 'OUTSIDE');
  assert.equal(fareGuide({ ...transfer, eligibleRoute: undefined }).status, 'CHECK');
  const rules = fareGuide(transfer).rules.join(' ');
  assert.match(rules, /4회.*5회/);
  assert.match(rules, /기본요금.*거리/);
});

test('an absent tag, different card or excluded ticket cannot qualify as a regular transfer', () => {
  for (const sample of [reentry, transfer]) {
    for (const change of [{ sameCard: false }, { tagged: false }, { card: 'single' }, { card: 'pass' }]) {
      assert.equal(fareGuide({ ...sample, ...change }).status, 'OUTSIDE');
    }
    for (const change of [{ tagged: 'true' }, { sameCard: null }, { card: 'unknown' },
      { transfersUsed: -1 }, { transfersUsed: 0.5 }, { transfersUsed: undefined }]) {
      assert.equal(fareGuide({ ...sample, ...change }).status, 'CHECK');
    }
  }
});

test('bad inputs fail closed without treating empty time as zero or sharing mutable UI rules', () => {
  for (const value of [null, undefined, {}, 'reentry', { ...reentry, kind: 'other' }]) {
    assert.equal(fareGuide(value).status, 'CHECK');
  }
  for (const elapsedMinutes of [null, '', '0', NaN, Infinity, -1, undefined]) {
    assert.equal(fareGuide({ ...reentry, elapsedMinutes }).status, 'CHECK');
  }
  const first = fareGuide(reentry);
  first.rules.length = 0;
  assert.ok(fareGuide(reentry).rules.length > 0);
});
