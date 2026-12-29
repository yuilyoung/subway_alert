const stations = require('./stations');
const {findRoute, distanceMeters, shouldAlert, usableLocation} = require('./domain');
const {createCommuteSuggester}=require('./commuteSuggestions');

const LOCATION_CHANNEL = 'default';
// Only a short-lived clue from the five demo stations, not a train identification.
const APPROACH_WINDOW_MS = 3 * 60 * 1000;
async function assertLocationChannelEnabled(notifications, platform) {
  if (platform.OS==='android' && Number(platform.Version)>=26 &&
      typeof notifications.getNotificationChannelAsync==='function') {
    const channel=await notifications.getNotificationChannelAsync(LOCATION_CHANNEL);
    if (!Number.isInteger(channel?.importance) || channel.importance<=notifications.AndroidImportance.NONE)
      throw new Error('지하철 위치 데모 알림 채널을 사용할 수 없습니다. Android 설정에서 알림 채널을 켠 뒤 다시 시도하세요.');
  }
}

function scheduleLocationNotification(notifications, title, body) {
  return notifications.scheduleNotificationAsync({
    content: {title, body, sound:true, priority:notifications.AndroidNotificationPriority.HIGH},
    trigger: {channelId:LOCATION_CHANNEL}
  });
}

function scheduleAdjacentDemo(notifications) {
  return scheduleLocationNotification(notifications, '한 정거장 경로 (데모)',
    '선택한 두 역이 한 정거장 거리입니다. 열차 위치는 확인되지 않습니다. 안내 방송을 확인하세요.');
}

function updateApproach(route, progress, point) {
  const station = stations.findIndex(s => distanceMeters(s, point) <= 180);
  const from = stations.indexOf(route.from);
  const offset = (station - from) * Math.sign(stations.indexOf(route.to) - from);
  const lastLeg = distanceMeters(route.to, {latitude:route.previous.lat,longitude:route.previous.lon});
  if (station >= 0 && offset >= 0 && offset < route.count - 1 &&
      distanceMeters(route.previous, point) > 500) {
    progress.approachAt = point.timestamp;
  } else if ((station >= 0 && offset !== route.count - 1) ||
             distanceMeters(route.to, point) < lastLeg - 180) {
    // Already beyond the target's radius on the destination side.
    delete progress.approachAt;
  }
}

function canNotify(route, progress, point, time) {
  const at = progress.approachAt;
  const wasOutside = Number.isFinite(at) && at <= progress.lastTimestamp && at < point.timestamp &&
    Math.max(time,point.timestamp)-at <= APPROACH_WINDOW_MS;
  return shouldAlert({target:route.previous,point,now:time,wasOutside});
}

function createLocationTask({storage, store, notify, stopMonitoring, now = Date.now,
  monotonicNow = () => performance.now()}) {
  // Expo can deliver another batch while an earlier callback is awaiting native I/O.
  // UI changes share this queue so a finishing trip cannot stop a newly started service.
  let pending = Promise.resolve();
  let newestFix = null;
  const pendingFixes = new Map();
  function runExclusive(operation) {
    const result = pending.then(operation);
    pending = result.catch(() => {});
    return result;
  }

  function isFresh(point) {
    const {receivedAt, receivedMonotonic, conflict} = point.fix;
    const elapsed = Math.floor(monotonicNow() - receivedMonotonic);
    return !conflict && usableLocation(point,receivedAt) &&
      usableLocation(point,Math.max(now(),receivedAt+elapsed));
  }

  function isCurrentPoint(point) {
    return point.fix === newestFix && isFresh(point);
  }

  const suggestCommute=createCommuteSuggester({store,storage,stations,now:()=>new Date(now()),isCurrentPoint,
    notify:()=>notify('출퇴근 경로 확인 (데모)','앱에서 경로와 탑승 방향을 확인한 뒤 직접 감시를 시작하세요.')});

  async function stopIfIdle() {
    const latest = await store.readState();
    if (!latest.active && !latest.automation) await stopMonitoring();
  }

  async function finish(id,lastTimestamp) {
    await store.writeProgress(id,{completed:true,lastTimestamp});
    await stopIfIdle();
  }

  async function sendOnce(trip,route,progress,point) {
    // A crash or a failed completion write after scheduling must not resend.
    // Only a known rejection or a check before dispatch releases this claim.
    await store.writeProgress(trip.id,{notificationClaimed:true,lastTimestamp:point.timestamp});
    try {
      const active=(await store.readState()).active;
      if (active?.id!==trip.id || active.from!==trip.from || active.to!==trip.to ||
          !isCurrentPoint(point) || !canNotify(route,progress,point,now())) {
        await store.writeProgress(trip.id,progress);
        return;
      }
      await notify('위치 확인 (데모)','GPS가 설정한 지점 근처를 감지했습니다. 실제 열차 위치와 방향은 확인되지 않습니다. 안내 방송을 확인하세요.');
    } catch (error) {
      await store.writeProgress(trip.id,progress);
      throw error;
    }
    await finish(trip.id,point.timestamp);
  }

  async function processLocations(points) {
    if (!points.length || points.some(point=>!point.fix || point.fix.conflict)) return;
    points.sort((a,b) => a.timestamp - b.timestamp);
    const latest=points[points.length-1];
    // Never fall back to a previous apparent arrival in a stale or ambiguous batch.
    if (!isFresh(latest)) return;

    const state = await store.readState();
    const trip = state.active;
    if (!trip) {
      if (state.automation && isCurrentPoint(latest)) await suggestCommute(latest);
      else await stopIfIdle();
      return;
    }
    const route = findRoute(stations, trip.from, trip.to);
    if (!trip.id || !route || route.count < 2) return;
    const progress = await store.readProgress(trip.id);
    if (progress.completed) return stopIfIdle();
    if (progress.notificationClaimed===true) return finish(trip.id,progress.lastTimestamp);
    if (progress.approachAt<trip.startedAt) delete progress.approachAt;
    let changed=false;
    for (const point of points) {
      if (!isFresh(point) || point.timestamp < trip.startedAt ||
          point.timestamp <= progress.lastTimestamp) continue;
      if (point.timestamp===latest.timestamp && isCurrentPoint(point) && canNotify(route,progress,point,now()))
        return sendOnce(trip,route,progress,point);
      updateApproach(route,progress,point);
      progress.lastTimestamp = point.timestamp;
      changed=true;
    }
    if(changed)await store.writeProgress(trip.id,progress);
  }

  function handleLocations(locations) {
    const receivedAt = now();
    const receivedMonotonic = monotonicNow();
    const latestAllowed = receivedAt + 5000;
    if (newestFix?.sample.timestamp > latestAllowed) newestFix = null;
    // Register fixes before queueing so overlapping callbacks can invalidate a pending send.
    const points = (Array.isArray(locations) ? locations : []).map(loc => {
      const sample = {...loc?.coords, timestamp:loc?.timestamp};
      const {timestamp} = sample;
      if (!Number.isFinite(timestamp)) return sample;
      let fix = pendingFixes.get(timestamp);
      if (!fix && newestFix?.sample.timestamp === timestamp) fix = newestFix;
      if (!fix) fix = {sample, receivedAt, receivedMonotonic, conflict:false, pending:0};
      if (sample.latitude !== fix.sample.latitude || sample.longitude !== fix.sample.longitude ||
          sample.accuracy !== fix.sample.accuracy) fix.conflict = true;
      fix.pending += 1;
      pendingFixes.set(timestamp,fix);
      if (timestamp <= latestAllowed && (!newestFix || timestamp > newestFix.sample.timestamp)) {
        newestFix = fix;
      }
      return {...sample, fix};
    });
    return runExclusive(async () => {
      try {
        await processLocations(points);
      } finally {
        for (const {timestamp,fix} of points) {
          if (fix && --fix.pending === 0) pendingFixes.delete(timestamp);
        }
      }
    });
  }
  return {runExclusive,handleLocations};
}
module.exports = {createLocationTask, LOCATION_CHANNEL, scheduleLocationNotification, scheduleAdjacentDemo, assertLocationChannelEnabled};
