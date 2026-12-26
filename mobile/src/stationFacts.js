// Offline pilot. Source rows, conflicts and limits are listed in docs/station-sources.md.
function source(title, dataset, asOf) {
  return Object.freeze({
    title, url: `https://www.data.go.kr/data/${dataset}/fileData.do`, asOf, checkedAt: '2026-12-26',
  });
}
const codes = source('서울교통공사 · 1~8호선 역사 좌표 및 외부역코드', '15099316', '2025-08-14');
const cityHallCode = source('서울교통공사 · 서울도시철도 역사별 세부 정보', '15107020', '2026-08-31');
const metro = source('서울교통공사 · 역사 공중화장실 정보', '15044453', '2026-02-12');
const rail = source('국가철도공단 · 수도권 2호선 화장실', '15041255', '2026-06-30');

function room(location, gate, nearestExit, source = metro) {
  return Object.freeze({ location, gate, nearestExit, source });
}
const inside = '개찰구 안';
const outside = '개찰구 밖';

// Board id, canonical name, then one entry per distinct location.
// nearestExit describes that restroom only. It does not identify a gate or an exit route.
const locations = [
  ['201', '시청',
    room('지하 1층 9·10번 출구 옆', inside, '10번 출구'),
    room('지하 2층 환승 통로', outside, '11번 출구')],
  ['202', '을지로입구', room('지하 1층 다 게이트 옆', outside, '4번 출구')],
  ['203', '을지로3가', room('지하 1층 다 게이트 옆', outside, '2번 출구')],
  ['204', '을지로4가', room('지하 1층 1·2번 출구 옆', outside, '2번 출구')],
  ['205', '동대문역사문화공원', room('지하 1층 대합실 역무실 앞', inside, '1번 출구')],
  ['206', '신당', room('지하 1층 대합실 22·23번 기둥', outside, '2번 출구')],
  ['207', '상왕십리', room('지하 1층 대합실 5·6번 출구 앞', outside, null)],
  ['208', '왕십리', room('6-1번 출구 쪽', outside, '6-1번 출구')],
  ['209', '한양대', room('지상 2층 고객센터 맞은편', outside, '2번 출구')],
  ['210', '뚝섬', room('지상 2층 역무실 옆', outside, '6번 출구')],
  ['211', '성수', room('지상 2층 대합실 2번 출구 쪽', outside, '2번 출구')],
  ['212', '건대입구', room('대합실 통로 중앙', inside, '2번 출구')],
  ['213', '구의', room('대합실 통로 중앙', outside, '2번 출구')],
  ['214', '강변', room('지상 1층 대합실 통로 중앙', outside, '2번 출구')],
  ['215', '잠실나루', room('지상 1층 대합실 통로 중앙', outside, '2번 출구')],
  ['216', '잠실', room('지하 1층 대합실 1·2번 출구 앞', outside, '1번 출구')],
  ['217', '잠실새내', room('지하 1층 대합실 2번 출구 앞', outside, '2번 출구')],
  ['218', '종합운동장',
    room('지하 1층 대합실 잠실새내 쪽 1·2번 출구 앞', outside, '1번 출구'),
    room('지하 1층 대합실 삼성 쪽 5번 출구 앞', outside, '5번 출구')],
  ['219', '삼성', room('지하 1층 대합실 통로 중앙', outside, '3번 출구')],
  ['220', '선릉', room('지하 1층 대합실 1번 출구 앞', outside, '1번 출구')],
  ['221', '역삼', room('지하 2층 대합실 통로 중앙', outside, '3번 출구')],
  ['222', '강남', room('지하 1층 대합실 역무실 쪽', inside, '12번 출구')],
  ['223', '교대', room('지하 1층 대합실 1~4번 출구 쪽', outside, '4번 출구')],
  ['224', '서초', room('지하 1층 대합실 1·2·7·8번 출구 쪽', outside, '1번 출구')],
  ['225', '방배', room('지하 1층 서초 방면 대합실 끝', outside, '4번 출구')],
  ['226', '사당',
    room('지하 1층 대합실 방배 쪽 1·2번 출구 방면', outside, '1번 출구'),
    room('지하 1층 대합실 낙성대 쪽 7·8번 출구 방면', outside, '7번 출구')],
  ['227', '낙성대', room('지하 1층 대합실 고객 안내 부스 앞', outside, '5번 출구')],
  ['228', '서울대입구', room('지하 1층 대합실 7·8번 출구 쪽', outside, '8번 출구')],
  ['229', '봉천', room('지하 1층 대합실 안내 부스 맞은편', outside, null)],
  ['230', '신림', room('지하 1층 대합실 역무실 맞은편', inside, '4번 출구')],
  ['231', '신대방', room('대합실 역무실 쪽', inside, null)],
  ['232', '구로디지털단지', room('지상 2층 역무실 앞', inside, '1번 출구')],
  ['233', '대림', room('지상 2층 대합실 중앙', inside, '6번 출구', rail)],
  ['235', '문래', room('지하 1층 대합실 2·3번 출구 방향', outside, '3번 출구', rail)],
  ['237', '당산', room('지상 2층 대합실 중앙', inside, '4번 출구', rail)],
  ['234-1', '도림천', room('지상 1층 역무실 옆', outside, '1번 출구', rail)],
];

const demoIds = { 219: 'samsung', 220: 'seolleung', 221: 'yeoksam', 222: 'gangnam', 223: 'gyodae' };

function getStationFacts(station) {
  if (!station || station.line !== '2호선') return null;
  const { name, line, id, operator, route, stationCode } = station;
  if (operator !== undefined && operator !== '서울교통공사') return null;
  const match = locations.find(([, stationName]) => stationName === name);
  if (!match) return null;

  const [boardId, , ...restrooms] = match;
  // The branch id identifies the row on the diagram only.
  const branch = boardId === '234-1';
  const code = branch ? null : boardId;
  if (route !== undefined && route !== (branch ? 'SINJEONG' : 'MAIN')) return null;
  if (stationCode !== undefined && stationCode !== code) return null;
  if (id !== undefined && id !== boardId && id !== demoIds[boardId]) return null;
  const sources = [...new Set(restrooms.map(r => r.source))];
  if (code) sources.push(code === '201' ? cityHallCode : codes);
  return {
    name, line, operator: '서울교통공사', stationCode: code, restrooms, sources,
    fastTransfers: [], // Transfers out of Line 2 only. Incoming routes require both directions.
  };
}

module.exports = { getStationFacts };
