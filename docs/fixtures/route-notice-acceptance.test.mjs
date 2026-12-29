// Executable acceptance model. No runtime application dependency imports this file.
import assert from 'node:assert/strict';
import test from 'node:test';

const plannedStart = Date.parse('2026-12-31T23:00:00+09:00');
const midnight = Date.parse('2027-01-01T00:00:00+09:00');
const terminalArrival = Date.parse('2027-01-01T02:00:00+09:00');
const target = { operator: 'mock-metro', line: '1', station: 'mock-jonggak' };
const plan = { target, noticeId: 'mock-bell-no-stop', plannedStart };
const active = { ...plan, status: 'active', revision: 10, verified: true };
const clear = { ...active, status: 'cleared', revision: 11 };

function isSameStop(left, right) {
  return left.operator === right.operator && left.line === right.line &&
    left.station === right.station;
}

function latestVerifiedUpdate(updates) {
  return updates.filter(update =>
    update.verified && update.noticeId === plan.noticeId &&
    Number.isSafeInteger(update.revision) && update.revision > 0 &&
    isSameStop(update.target, plan.target) &&
    (update.status === 'active' || update.status === 'cleared')
  ).reduce((latest, candidate) => {
    if (!latest || candidate.revision > latest.revision) return candidate;
    if (candidate.revision === latest.revision && candidate.status === 'active') {
      return candidate;
    }
    return latest;
  }, null);
}

function simulate({ stop = target, now = plannedStart, updates = [], freshEligibleEvent = true } = {}) {
  const normallyEligible = { status: 'usual-rules', allowsEligibleArrival: freshEligibleEvent };
  if (!isSameStop(stop, plan.target)) return normallyEligible;
  const latest = latestVerifiedUpdate(updates);
  if (latest?.status === 'active') return { status: 'nonstop', allowsEligibleArrival: false };
  if (latest?.status === 'cleared') return normallyEligible;
  if (now < plan.plannedStart) return { ...normallyEligible, status: 'planned' };
  return { status: 'unconfirmed', allowsEligibleArrival: false };
}

test('before the window the notice remains planned', () => {
  assert.deepEqual(simulate({ now: plannedStart - 1 }), {
    status: 'planned', allowsEligibleArrival: true,
  });
});

test('the planned start never fabricates official current confirmation', () => {
  assert.deepEqual(simulate(), { status: 'unconfirmed', allowsEligibleArrival: false });
});

test('a fresh GPS-eligible event cannot override an active no-stop instruction', () => {
  assert.deepEqual(simulate({ updates: [active], freshEligibleEvent: true }), {
    status: 'nonstop', allowsEligibleArrival: false,
  });
});

test('midnight, a scheduled ending, and missing updates cannot reopen the stop', () => {
  for (const now of [midnight, terminalArrival, terminalArrival + 60 * 60 * 1000]) {
    assert.deepEqual(simulate({ now, updates: [active] }), {
      status: 'nonstop', allowsEligibleArrival: false,
    });
  }
});

test('clear must match scope, be verified, and have a strictly newer revision', () => {
  const mismatched = [
    { ...clear, noticeId: 'mock-other-notice' },
    { ...clear, target: { ...target, line: '2' } },
    { ...clear, verified: false },
    { ...clear, revision: '11' },
    { ...clear, revision: 9 },
    { ...clear, revision: 10 },
  ];
  for (const update of mismatched) {
    assert.equal(simulate({ updates: [active, update] }).status, 'nonstop');
    assert.equal(simulate({ updates: [update, active] }).status, 'nonstop');
  }
});

test('newer explicit clearance restores only currently eligible events', () => {
  assert.deepEqual(simulate({ updates: [clear, active] }), {
    status: 'usual-rules', allowsEligibleArrival: true,
  });
  assert.deepEqual(simulate({ updates: [active, clear], freshEligibleEvent: false }), {
    status: 'usual-rules', allowsEligibleArrival: false,
  });
});

test('same names in another scope and the existing line 2 TEST path stay independent', () => {
  for (const stop of [
    { ...target, line: '2' },
    { ...target, operator: 'mock-other-operator' },
    { ...target, station: 'mock-other-station' },
  ]) {
    assert.deepEqual(simulate({ stop, updates: [active] }), {
      status: 'usual-rules', allowsEligibleArrival: true,
    });
  }
});

function stationDeparture(schedule, requestedStop, direction) {
  return schedule.stationDepartures?.find(entry =>
    isSameStop(entry.stop, requestedStop) && entry.direction === direction
  )?.departure ?? null;
}

test('02:00 terminal arrival supplies no departure time for an individual station', () => {
  const schedule = { terminalArrival, stationDepartures: [] };
  assert.equal(stationDeparture(schedule, target, 'mock-outbound'), null);
  const mockedDeparture = terminalArrival - 15 * 60 * 1000;
  schedule.stationDepartures.push({ stop: target, direction: 'mock-outbound', departure: mockedDeparture });
  assert.equal(stationDeparture(schedule, target, 'mock-inbound'), null);
  assert.equal(stationDeparture(schedule, target, 'mock-outbound'), mockedDeparture);
});
