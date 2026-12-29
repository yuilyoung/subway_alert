// Offline guidance only. Policy dates, coverage and sources are in docs/fare-sources.md.
const { LINE_STATIONS } = require('./lineObservations');

const FARE_SOURCES = Object.freeze({
  reentry: 'https://news.seoul.go.kr/traffic/archives/510086',
  transfer: 'https://news.seoul.go.kr/traffic/transfer_discount',
});
const CHECKED_ON = '2026-12-26';

const CLIMATE_SOURCE = Object.freeze({
  title: '서울시 · 기후동행카드 재승차 안내',
  url: 'https://news.seoul.go.kr/traffic/archives/518844',
  asOf: '2026-10-01', checkedAt: CHECKED_ON,
});

const REENTRY_RULES = [
  '하차 태그 후 15분 이내에 같은 역, 같은 호선의 개찰구로 재진입한 경우가 대상입니다.',
  '서울교통공사 2호선 기준입니다. 이용할 개찰구의 운영기관과 대상 구간을 확인하세요.',
  '같은 선·후불 교통카드를 사용하세요. 지하철 1회권·정기권은 제외됩니다.',
  '기후동행카드는 이 카드로 승차할 수 있는 역에서만 적용됩니다.',
  '지하철 이용 중 한 번만 기본운임을 면제하며 환승 1회로 처리합니다. 이동 거리에 따라 추가운임이 생길 수 있습니다.',
];
const TRANSFER_RULES = [
  '하차 후 30분 이내에 갈아타세요. 다음 승차 시각이 21:00부터 다음 날 07:00 전이면 60분 이내입니다.',
  '수도권 통합환승 대상 버스와 전철 사이에 최대 4회 환승할 수 있습니다(총 5회 승차). 같은 노선·차량은 제외됩니다.',
  '한 사람이 같은 교통카드 한 장으로 승차와 하차 때마다 태그하세요.',
  '더 높은 기본요금이 적용되며 이동 거리에 따라 추가요금이 생길 수 있습니다.',
];

// Check the board's inventory, never a station name or a numeric range alone.
const MAIN_IDS = new Set(LINE_STATIONS.filter(s => s.line === '2호선' && s.route === 'MAIN').map(s => s.id));
const DEMO_IDS = new Map([
  ['samsung', '219'], ['seolleung', '220'], ['yeoksam', '221'], ['gangnam', '222'], ['gyodae', '223'],
]);
function mainStation(id, route = 'MAIN', operator = '서울교통공사') {
  const code = DEMO_IDS.get(id) || id;
  return route === 'MAIN' && operator === '서울교통공사' && MAIN_IDS.has(code) ? code : undefined;
}

function timing({ kind, elapsedMinutes, nextBoardingTime }) {
  if (!Number.isFinite(elapsedMinutes) || elapsedMinutes < 0) {
    return ['CHECK', '하차 태그 후 지난 시간을 분 단위로 확인하세요.'];
  }
  let limit = 15;
  if (kind === 'transfer') {
    if (typeof nextBoardingTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(nextBoardingTime)) {
      if (elapsedMinutes > 60) return ['OUTSIDE', '야간 기준인 60분도 지났습니다.'];
      if (elapsedMinutes > 30) return ['CHECK', '다음 승차가 21:00부터 다음 날 07:00 전일 때만 60분 기준이 적용됩니다.'];
      return ['CHECK', '30분 이내입니다. 다음 승차 시각과 환승 조건을 확인하세요.'];
    }
    const hour = Number(nextBoardingTime.slice(0, 2));
    limit = hour >= 21 || hour < 7 ? 60 : 30;
  }
  if (kind === 'reentry' && elapsedMinutes === limit) {
    return ['WITHIN', '기준은 15분 이내입니다. 실제 태그 간격이 15분을 넘으면 시간 조건을 벗어납니다.'];
  }
  return elapsedMinutes > limit
    ? ['OUTSIDE', `하차 후 ${limit}분이 지나 시간 조건을 벗어났습니다.`]
    : ['WITHIN', `하차 후 ${limit}분 이내입니다.`];
}

function conditions(input) {
  const { card, sameCard, tagged, transfersUsed, eligibleRoute, usedReentry } = input;
  const reentry = input.kind === 'reentry';
  if (card === 'single' || card === 'pass') return ['OUTSIDE', '1회권·정기권은 일반 교통카드 안내 대상에서 제외됩니다. 역무원에게 문의하세요.'];
  if (sameCard === false || tagged === false) return ['OUTSIDE', '같은 카드로 승하차 태그를 모두 해야 합니다.'];

  if (reentry) {
    if (usedReentry === true) return ['OUTSIDE', '이번 지하철 이용 중 재승차 혜택을 이미 사용했습니다.'];
    const from = mainStation(input.stationId, input.route, input.operator);
    const to = mainStation(input.reentryStationId, input.reentryRoute, input.reentryOperator);
    if ((from && to && from !== to) || (input.line && input.reentryLine && input.line !== input.reentryLine)) {
      return ['OUTSIDE', '하차한 역과 호선이 모두 같아야 합니다.'];
    }
    if (!from || !to || input.line !== '2호선' || input.reentryLine !== '2호선') {
      return ['CHECK', '같은 역·호선인지, 해당 개찰구가 적용 대상인지 확인하세요.'];
    }
    if (usedReentry !== false || transfersUsed === 4) return ['CHECK', '이전 재승차 여부와 남은 환승 횟수를 확인하세요.'];
  } else {
    if (eligibleRoute === false) return ['OUTSIDE', '통합환승 대상 노선에만 적용됩니다.'];
    if (transfersUsed === 4) return ['OUTSIDE', '이미 4회 환승했습니다.'];
    if (eligibleRoute !== true) return ['CHECK', '버스와 전철이 모두 통합환승 대상인지 확인하세요.'];
  }
  if (reentry && card === 'climate') {
    return ['CHECK', '해당 역에서 기후동행카드로 승차할 수 있는지 확인하세요.'];
  }
  if (!['prepaid', 'postpaid'].includes(card) || sameCard !== true || tagged !== true ||
      !Number.isInteger(transfersUsed) || transfersUsed < 0 || transfersUsed > 3) {
    return ['CHECK', '카드 종류와 승하차 태그, 환승 횟수를 확인하세요.'];
  }
  return ['POSSIBLE', '입력한 조건에서는 적용될 수 있습니다. 실제 운임은 단말기에서 확인하세요.'];
}

function fareGuide(input) {
  const kind = input?.kind;
  if (kind !== 'reentry' && kind !== 'transfer') {
    return { title: '교통 요금 안내', status: 'CHECK', message: '재승차 또는 버스·전철 환승을 선택하세요.',
      rules: [], sourceUrl: FARE_SOURCES.transfer, checkedOn: CHECKED_ON };
  }
  const [windowStatus, timeMessage] = timing(input);
  const [status, detail] = windowStatus === 'WITHIN' ? conditions(input) : [windowStatus];
  return {
    title: kind === 'reentry' ? '지하철 15분 재승차' : '버스 ↔ 전철 환승',
    status,
    message: detail ? `${timeMessage} ${detail}` : timeMessage,
    rules: [...(kind === 'reentry' ? REENTRY_RULES : TRANSFER_RULES)],
    sourceUrl: FARE_SOURCES[kind],
    checkedOn: CHECKED_ON,
    ...(kind === 'reentry' ? { effectiveOn: '2023-10-07', cardSource: CLIMATE_SOURCE } : {}),
  };
}

module.exports = { fareGuide, FARE_SOURCES };
