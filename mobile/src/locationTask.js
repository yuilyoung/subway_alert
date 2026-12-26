const stations = require('./stations');
const {findRoute, distanceMeters, shouldAlert, usableLocation} = require('./domain');
const {createCommuteSuggester}=require('./commuteSuggestions');

const LOCATION_CHANNEL = 'default';
function scheduleLocationNotification(notifications, title, body) {
  return notifications.scheduleNotificationAsync({
    content: {title, body, sound:true, priority:notifications.AndroidNotificationPriority.HIGH},
    trigger: {channelId:LOCATION_CHANNEL}
  });
}

function createLocationTask({storage, store, notify, stopMonitoring, now = Date.now}) {
  // Expo can deliver another batch while an earlier callback is awaiting native I/O.
  // UI changes share this queue so a finishing trip cannot stop a newly started service.
  let pending = Promise.resolve();
  function runExclusive(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  const suggestCommute=createCommuteSuggester({store,storage,stations,notify,now:()=>new Date(now())});

  async function stopIfIdle() {
    const latest = await store.readState();
    if (!latest.active && !latest.automation) await stopMonitoring();
  }

  async function processLocations(locations) {
    if (!Array.isArray(locations)) return;
    const currentTime = now();
    const points = locations.map(loc => ({...loc?.coords, timestamp:loc?.timestamp}))
      .filter(point => usableLocation(point, currentTime))
      .sort((a,b) => a.timestamp - b.timestamp);
    if (!points.length) return;

    const state = await store.readState();
    const trip = state.active;
    if (!trip) {
      if (state.automation) await suggestCommute(points[points.length-1]);
      else await stopIfIdle();
      return;
    }
    const route = findRoute(stations, trip.from, trip.to);
    if (!route || route.count < 2) return;
    const progress = await store.readProgress(trip.id);
    for (const point of points) {
      if (point.timestamp < trip.startedAt || point.timestamp <= progress.lastTimestamp) continue;
      if (shouldAlert({target:route.previous, point, now:currentTime, wasOutside:progress.wasOutside})) {
        if ((await store.readState()).active?.id !== trip.id) return;
        await notify('하차 전 역 근처 (데모)', `${route.previous.name} 근처입니다. 다음 역 ${route.to.name}에서 하차할 준비를 하세요. 실제 열차 위치는 확인되지 않았습니다.`);
        await store.writeProgress(trip.id, {...progress, completed:true, lastTimestamp:point.timestamp});
        await stopIfIdle();
        return;
      }
      if (distanceMeters(route.previous, point) > 500) progress.wasOutside = true;
      progress.lastTimestamp = point.timestamp;
      await store.writeProgress(trip.id, progress);
    }
  }
  return {runExclusive, handleLocations:locations => runExclusive(() => processLocations(locations))};
}
module.exports = {createLocationTask, LOCATION_CHANNEL, scheduleLocationNotification};
