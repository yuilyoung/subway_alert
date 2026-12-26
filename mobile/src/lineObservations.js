// Display only. The GPS demo and TEST monitor deliberately use separate data.
// Sources, scope and station number conventions are documented in docs/line-sources.md.
const {trainStatus} = require('./liveApi');

const STATION_LINE_SOURCE = Object.freeze({
  title:'서울특별시 지하철 노선도',
  url:'https://english.seoul.go.kr/wp-content/uploads/2025/09/route-map.pdf',
  asOf:'2025-09', checkedAt:'2026-12-26'
});

function station(id,name,transfers=[],route='MAIN') {
  return Object.freeze({id,name,line:'2호선',route,transfers:Object.freeze(transfers)});
}

// Clockwise from City Hall. Do not wrap through either branch.
const loop = [
  station('201','시청',['1호선']),
  station('202','을지로입구'),
  station('203','을지로3가',['3호선']),
  station('204','을지로4가',['5호선']),
  station('205','동대문역사문화공원',['4호선','5호선']),
  station('206','신당',['6호선']),
  station('207','상왕십리'),
  station('208','왕십리',['5호선','경의중앙선','수인분당선']),
  station('209','한양대'),
  station('210','뚝섬'),
  station('211','성수',['성수지선']),
  station('212','건대입구',['7호선']),
  station('213','구의'),
  station('214','강변'),
  station('215','잠실나루'),
  station('216','잠실',['8호선']),
  station('217','잠실새내'),
  station('218','종합운동장',['9호선']),
  station('219','삼성'),
  station('220','선릉',['수인분당선']),
  station('221','역삼'),
  station('222','강남',['신분당선']),
  station('223','교대',['3호선']),
  station('224','서초'),
  station('225','방배'),
  station('226','사당',['4호선']),
  station('227','낙성대'),
  station('228','서울대입구'),
  station('229','봉천'),
  station('230','신림',['신림선']),
  station('231','신대방'),
  station('232','구로디지털단지'),
  station('233','대림',['7호선']),
  station('234','신도림',['1호선','신정지선']),
  station('235','문래'),
  station('236','영등포구청',['5호선']),
  station('237','당산',['9호선']),
  station('238','합정',['6호선']),
  station('239','홍대입구',['경의중앙선','공항철도']),
  station('240','신촌'),
  station('241','이대'),
  station('242','아현'),
  station('243','충정로',['5호선'])
];
const LINE_STATIONS = Object.freeze([
  ...loop,
  station('211-1','용답',[],'SEONGSU'),
  station('211-2','신답',[],'SEONGSU'),
  station('211-3','용두',[],'SEONGSU'),
  station('211-4','신설동',['1호선','우이신설선'],'SEONGSU'),
  station('234-1','도림천',[],'SINJEONG'),
  station('234-2','양천구청',[],'SINJEONG'),
  station('234-3','신정네거리',[],'SINJEONG'),
  station('234-4','까치산',['5호선'],'SINJEONG')
]);

// Only known secondary names may identify a station. Never strip arbitrary
// parentheses, e.g. 신촌(경의중앙선) is distinct from Line 2's 신촌(지하).
const secondary = {
  '205':'DDP','208':'성동구청','213':'광진구청','214':'동서울터미널','216':'송파구청',
  '219':'무역센터','223':'법원/검찰청','227':'강감찬','228':'관악구청','233':'구로구청',
  '240':'지하','243':'경기대입구','211-3':'동대문구청'
};
const names = new Map();
const loopIndex = new Map(loop.map((s,i)=>[s.id,i]));
for (const s of LINE_STATIONS) {
  names.set(s.name,s);
  if (secondary[s.id]) names.set(s.name+'('+secondary[s.id]+')',s);
}

function resolveStation(train) {
  if (train.lineId!=='2' || typeof train.station!=='string') return null;
  const name = train.station.trim().replace(/역$/,'').replace(/[.·ㆍ]/g,'/');
  return names.get(name) || null;
}

function searchKey(value) {
  return String(value??'').toLowerCase().replace(/\s+/g,'').replace(/[.·ㆍ]/g,'/');
}

// Equality for typed station pairs is exact. Substring suggestions such as
// 강남 and 강남구청 must not collapse into the same station.
function stationKey(input) {
  const name=searchKey(input).replace(/역$/,'');
  return names.get(name)?.id || name;
}

function searchStations(query='') {
  const key = searchKey(query);
  if (!key) return LINE_STATIONS.slice();
  const matches = new Set();
  for (const [name,s] of names) {
    if (s.id.includes(key) || searchKey(name).includes(key) || searchKey(name+'역')===key) matches.add(s);
  }
  return LINE_STATIONS.filter(s=>matches.has(s));
}

// An adjacent stop on the diagram is not a prediction of this service's route.
// The server does not provide a destination, a branch flag or track coordinates.
function nextStop(s,train,freshness) {
  if (freshness!=='fresh' || s?.route!=='MAIN' || s.id==='211' || s.id==='234' ||
      train.express!==false || !['ARRIVED','DEPARTED'].includes(train.state)) return null;
  const delta = train.direction==='INNER' ? 1 : train.direction==='OUTER' ? -1 : 0;
  return delta ? loop[(loopIndex.get(s.id)+delta+loop.length)%loop.length] : null;
}

function freshnessOf(train,now) {
  if (!Number.isFinite(now) || typeof train.observedAt!=='string' ||
      (train.freshUntilMs!==undefined && !Number.isFinite(train.freshUntilMs))) return 'unknown';
  const status = trainStatus(train,now);
  return status==='fresh' && train.fresh!==true ? 'unknown' : status;
}

function lineObservations(trains=[],now=Date.now(),query='') {
  const rows = [];
  const seen = new Map(), conflicts = new Set();
  for (const train of Array.isArray(trains)?trains:[]) {
    if (!train || typeof train.trainId!=='string' || !train.trainId.trim()) continue;
    const stop = resolveStation(train);
    const freshness = freshnessOf(train,now);
    rows.push({stop,train,freshness});
    if (train.lineId!=='2' || freshness!=='fresh') continue;
    // Detect inconsistent pages before filtering. A search must not suppress
    // the conflicting evidence and make an ambiguous observation look current.
    const previous = seen.get(train.trainId);
    if (previous && (previous.stop!==stop || previous.train.direction!==train.direction ||
        previous.train.state!==train.state || previous.train.express!==train.express)) conflicts.add(train.trainId);
    seen.set(train.trainId,{stop,train});
  }

  const key = searchKey(query);
  const matched = new Set(searchStations(query));
  const grouped = new Map(), unplaced = [];
  for (const row of rows) {
    const {stop,train} = row;
    if (!matched.has(stop) && !searchKey(train.trainId).includes(key) && !searchKey(train.station).includes(key)) continue;
    const freshness = train.lineId==='2' && conflicts.has(train.trainId) && row.freshness==='fresh' ? 'unknown' : row.freshness;
    const observation = {train,freshness,nextStation:nextStop(stop,train,freshness)};
    if (!stop) unplaced.push(observation);
    else {
      if (!grouped.has(stop)) grouped.set(stop,[]);
      grouped.get(stop).push(observation);
    }
  }
  const stations = LINE_STATIONS.filter(s=>matched.has(s)||grouped.has(s))
    .map(s=>({...s,observations:grouped.get(s)||[]}));
  return {stations,unplaced};
}

module.exports = {LINE_STATIONS,STATION_LINE_SOURCE,searchStations,stationKey,lineObservations};
