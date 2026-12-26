const {validateServerUrl,trainStatus}=require('./liveApi');
const {stationKey}=require('./lineObservations');
const {validateAccessToken,requestJson}=require('./apiAccess');
const UUID4=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET=/^[0-9a-f]{64}$/;
const STATES=['TRACKING','SAMPLE_MATCHED','CANCELLED','EXPIRED'];
const validTime=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value)&&Number.isFinite(Date.parse(value));
function clean(value,limit){return typeof value==='string' && value.trim().length>0 && value.length<=limit && !/[\u0000-\u001f\u007f-\u009f]/.test(value);}
function station(value){return typeof value==='string' && clean(value.trim(),40)}
function validateSelection(train,previousStation,destinationStation,now=Date.now()){
  if(!train || train.lineId!=='2' || !['INNER','OUTER'].includes(train.direction) || !clean(train.trainId,64) || train.express!==false || !validTime(train.observedAt) || trainStatus(train,now)!=='fresh') throw new Error('최근 수신된 일반 열차를 다시 선택해 주세요.');
  if(!station(previousStation)||!station(destinationStation)||!stationKey(previousStation)||!stationKey(destinationStation)||stationKey(previousStation)===stationKey(destinationStation)) throw new Error('서로 다른 이전역과 도착역을 입력해 주세요.');
}
function validateFcmToken(fcmToken){if(!clean(fcmToken,4096))throw new Error('Android FCM 등록 토큰이 없습니다. Firebase 설정을 확인하세요.');}
// This is an optional server snapshot. Never let malformed diagnostics prevent
// recovery or cancellation, and never pass through arbitrary response fields.
function readSampleCheck(value){
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const {intervalMs,freshnessMs,lastCheckedAt,lastObservedAt,observation,nextCheckNotBefore,remaining,automatic}=value;
 const knownAutomatic=['NONE','WAITING','MISSED','ATTEMPTED'].includes(automatic);
 if(![intervalMs,freshnessMs].every(ms=>Number.isSafeInteger(ms)&&ms>0) ||
    !Number.isInteger(remaining)||remaining<0||remaining>600 ||
    !['NOT_CHECKED','NOT_FOUND','FRESH','STALE','TIME_UNKNOWN'].includes(observation) ||
    ![lastCheckedAt,lastObservedAt,nextCheckNotBefore].every(time=>time===null||validTime(time)) ||
    (['FRESH','STALE'].includes(observation)&&(!lastCheckedAt||!lastObservedAt))){
  // Even a partial response can tell us a manual test would overlap a send.
  return automatic==='WAITING'?{automatic}:null;
 }
 return {intervalMs,freshnessMs,lastCheckedAt,lastObservedAt,observation,nextCheckNotBefore,remaining,
  ...(knownAutomatic?{automatic}:{})};
}
// POST, including a replay, can describe an existing session. Keep missing
// fields unknown for older servers and never copy registration secrets to the UI.
function monitorView({status,mode,expiresAt,deliveryStatus,pollStatus,fcmAvailable,sampleCheck}){
 if((deliveryStatus!=null&&!['NONE','SENDING','UNKNOWN','FCM_ACCEPTED','UNAVAILABLE','FAILED'].includes(deliveryStatus)) ||
    (pollStatus!=null&&!['NOT_POLLED','SAMPLE_PARTIAL','SOURCE_BLOCKED','PROVIDER_ERROR','DAILY_LIMIT'].includes(pollStatus)) ||
    (fcmAvailable!=null&&typeof fcmAvailable!=='boolean'))throw new Error('서버 응답 형식이 올바르지 않습니다. 등록 결과를 조회하거나 종료해 주세요.');
 const check=readSampleCheck(sampleCheck);
 return {status,mode,expiresAt,deliveryStatus,pollStatus,...(fcmAvailable==null?{}:{fcmAvailable}),...(check?{sampleCheck:check}:{})};
}
function monitorAvailability(view,now=Date.now()){
 const deadline=Date.parse(view?.expiresAt);
 const elapsed=(!view?.status||view.status==='TRACKING') && now>=deadline;
 const fcmBlocked=view?.fcmAvailable===false || (view?.fcmAvailable==null&&view?.deliveryStatus==='UNAVAILABLE');
 const pollBlocked=['SOURCE_BLOCKED','PROVIDER_ERROR','DAILY_LIMIT'].includes(view?.pollStatus);
 // Manual tests do not poll Seoul. They still need a live, sendable session.
 const active=view?.status==='TRACKING' && now<deadline;
 const check=view?.sampleCheck;
 const canTest=active && !fcmBlocked && view.deliveryStatus!=='SENDING' && check?.automatic!=='WAITING';
 // Only show a lower bound supplied by the server. The phone cannot predict
 // when the next poll will actually run, even if this bound has passed.
 const next=Date.parse(check?.nextCheckNotBefore);
 const earliestCheck=active && check?.automatic!=='WAITING' && view.pollStatus==='SAMPLE_PARTIAL' && check?.remaining>0 &&
  next>=Date.parse(check.lastCheckedAt)+check.intervalMs && next<deadline ? check.nextCheckNotBefore : null;
 return {elapsed,fcmBlocked,pollBlocked,canTest,earliestCheck};
}
async function startMonitor(server,{id,sessionToken,train,previousStation,destinationStation,fcmToken,accessToken},development=false,fetchImpl,now=Date.now()){
 const base=validateServerUrl(server,development);validateSelection(train,previousStation,destinationStation,now);
 const key=validateAccessToken(accessToken);
 validateFcmToken(fcmToken);
 if(!UUID4.test(id||'')||!SECRET.test(sessionToken||''))throw new Error('시험 등록 ID와 세션 비밀이 올바르지 않습니다.');
 const body={lineId:'2',trainId:train.trainId,direction:train.direction,previousStation:previousStation.trim(),destinationStation:destinationStation.trim(),fcmToken,mode:'TEST'};
 const value=await requestJson(base,'/api/monitor-sessions',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':id,'X-Session-Token':sessionToken},body:JSON.stringify(body)},key,development,fetchImpl);
 if(!value || value.id!==id || value.sessionToken!==sessionToken || value.mode!=='TEST' || !STATES.includes(value.status) || !validTime(value.expiresAt)) throw new Error('서버 응답 형식이 올바르지 않습니다. 등록 결과를 조회하거나 종료해 주세요.');
 return {id:value.id,sessionToken:value.sessionToken,...monitorView(value),server:base,accessToken:key};
}
async function monitorRequest(server,session,action,development=false,fetchImpl,accessToken=session?.accessToken){
 const base=validateServerUrl(server,development);
 if(!session||!UUID4.test(session.id||'')||typeof session.sessionToken!=='string'||!/^[A-Za-z0-9_-]{1,512}$/.test(session.sessionToken)||!['status','test','cancel'].includes(action)) throw new Error('시험 감시 정보가 올바르지 않습니다.');
 if(base!==validateServerUrl(session.server,development))throw new Error('등록한 감시 서버와 요청 서버가 다릅니다.');
 const path=action==='test'?'/test':'',method=action==='test'?'POST':action==='cancel'?'DELETE':'GET';
 const data=await requestJson(base,`/api/monitor-sessions/${session.id}${path}`,{method,headers:{'X-Session-Token':session.sessionToken}},accessToken,development,fetchImpl);
 if(!data||data.id!==session.id||!STATES.includes(data.status)||data.mode!=='TEST'||!validTime(data.expiresAt))throw new Error('서버 응답 형식이 올바르지 않습니다.');
 return monitorView(data);
}
async function cancelStaleSession(session,development,fetchImpl,deleteStored,accessToken=session?.accessToken){
 const result=await monitorRequest(session.server,session,'cancel',development,fetchImpl,accessToken);
 if(!['CANCELLED','EXPIRED'].includes(result.status))throw new Error('서버에서 감시 종료를 확인하지 못했습니다.');
 await deleteStored();
 return result;
}
function needsRegistration(session,currentToken,nextToken){return Boolean(session&&(!currentToken||currentToken!==nextToken));}
async function startConfirmedMonitor(confirmed,getCurrentConnection,selection,deviceToken,development=false,fetchImpl,now=()=>Date.now(),prepareRegistration){
 function verifyConnection(){
  if(!confirmed||getCurrentConnection()!==confirmed)throw new Error('연결 정보가 바뀌었습니다. 서버 주소와 접근 키를 저장하고 열차를 다시 선택해 주세요.');
 }
 verifyConnection();
 validateSelection(selection.train,selection.previousStation,selection.destinationStation,now());
 const fcmToken=await deviceToken();
 verifyConnection();
 validateSelection(selection.train,selection.previousStation,selection.destinationStation,now());
 validateFcmToken(fcmToken);
 if(typeof prepareRegistration!=='function')throw new Error('감시 복구 정보를 먼저 안전하게 저장해야 합니다.');
 const identity=await prepareRegistration({train:selection.train,previousStation:selection.previousStation,destinationStation:selection.destinationStation,fcmToken},confirmed);
 verifyConnection();
 const created=await startMonitor(confirmed.server,{...selection,...identity,fcmToken,accessToken:confirmed.accessToken},development,fetchImpl,now());
 return {created,fcmToken};
}
module.exports={UUID4,SECRET,STATES,validTime,validateSelection,startMonitor,monitorRequest,monitorView,monitorAvailability,needsRegistration,cancelStaleSession,startConfirmedMonitor};
