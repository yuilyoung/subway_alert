// OA-22521 preview, City Hall only. The file label is not a survey date.
// Public station number 201 identifies a board row. Transfer codes retain leading zeroes.
const source = Object.freeze({
  title: '서울교통공사 · 시청역 환승표 7~10행 (파일명 날짜)',
  url: 'https://data.seoul.go.kr/dataList/OA-22521/S/1/datasetView.do',
  asOf: '2025-03-17',
  checkedAt: '2026-12-26',
});

function path(row, arrivalTowards, departTowards, offCar, offDoor, onCar, onDoor) {
  return Object.freeze({
    row, arrivalTowards, departTowards,
    alight: `${offCar}호차 ${offDoor}번 문`,
    board: `${onCar}호차 ${onDoor}번 문`,
  });
}

// All four records have the same ordered pair of transfer codes.
const options = Object.freeze({
  source, fromCode: '0151', toCode: '0201',
  arrivals: Object.freeze(['서울역', '종각']),
  departures: Object.freeze(['충정로', '을지로입구']),
});
const paths = [
  path(7, '서울역', '충정로', 1, 1, 1, 1),
  path(8, '서울역', '을지로입구', 1, 1, 1, 1),
  path(9, '종각', '을지로입구', 10, 4, 1, 1),
  path(10, '종각', '충정로', 10, 4, 1, 1),
];

function transferOptions(station) {
  if (station?.id !== '201' || station.name !== '시청' || station.line !== '2호선' ||
      station.route !== 'MAIN' || !Array.isArray(station.transfers) || !station.transfers.includes('1호선') ||
      (station.stationCode !== undefined && station.stationCode !== '201') ||
      (station.operator !== undefined && station.operator !== '서울교통공사')) return null;
  return options;
}

function findTransfer(station, request) {
  const available = transferOptions(station);
  if (!available || request?.fromCode !== available.fromCode || request.toCode !== available.toCode) return null;
  return paths.find(r => r.arrivalTowards === request.arrivalTowards &&
    r.departTowards === request.departTowards) || null;
}

module.exports = { transferOptions, findTransfer };
