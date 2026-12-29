import React, {useEffect, useRef, useState} from 'react';
import {Alert, AppState, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View} from 'react-native';
import * as Notifications from 'expo-notifications';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import {fetch as expoFetch} from 'expo/fetch';
const {useUI}=require('../UIProvider');
const {monitorRequest,monitorView,monitorAvailability,validateSelection,needsRegistration}=require('./monitorApi');
const {sessionAccessToken}=require('./connectionStore');
const {createRegistrationFlow}=require('./registrationFlow');
const statusLabels={TRACKING:'시험 등록됨',SAMPLE_MATCHED:'공개 샘플 조건 일치 · 실제 하차 아님',CANCELLED:'종료됨',EXPIRED:'만료됨'};
const delivery={NONE:'아직 전송 요청 없음',SENDING:'시험 알림 전송 중',UNKNOWN:'서버 재시작으로 이전 전송 결과를 알 수 없음 · 자동 재전송하지 않음',FCM_ACCEPTED:'FCM 서버가 전송 요청을 수락함 · 기기 수신은 미확인',UNAVAILABLE:'FCM 서버 설정이 없어 전송할 수 없음',FAILED:'시험 알림 전송 실패'};
const polling={
 NOT_POLLED:'첫 조회 전',SAMPLE_PARTIAL:'공개 샘플 일부 조회됨',
 SOURCE_BLOCKED:'중지 · 데이터 소스가 차단되었습니다.',
 PROVIDER_ERROR:'열차 API 조회 실패 · 상태를 다시 확인하세요.',
 DAILY_LIMIT:'중지 · 오늘의 조회 한도를 소진했습니다. 서울 자정 이후에도 등록이 유효해야 다시 조회할 수 있습니다.'
};
const observations={
 NOT_CHECKED:'아직 선택 열차를 확인하지 못했습니다.',
 NOT_FOUND:'확인 당시 공개 샘플에 선택 열차가 없었습니다.',
 FRESH:'확인 당시 선택 열차의 관측 정보가 유효했습니다.',
 STALE:'확인 당시 관측 유효시간이 지났습니다.',
 TIME_UNKNOWN:'확인 당시 열차의 관측 시각을 신뢰할 수 없었습니다.'
};
const automaticLabels={
 WAITING:'서버 응답 당시 자동 시험 알림 대기 중 · 유효시간이 지나면 전송되지 않을 수 있습니다. 상태를 새로고침하세요.',
 MISSED:'자동 시험 알림 미발송 · 유효시간이 지났거나 관측을 확인할 수 없습니다. 자동 재전송하지 않습니다.',
 ATTEMPTED:'자동 시험 알림 처리 · 아래 전송 결과를 확인하세요.'
};
// Fixed KST (UTC+09:00), independent of the device timezone.
const seoulTime=value=>new Date(Date.parse(value)+9*3600000).toISOString().slice(5,19).replace('T',' ');
function CheckTiming({check,styles}){
 return <Text style={styles.warning}>{!check&&'기본 '}조회 후 최소 대기 {(check?.intervalMs??120000)/1000}초 · 관측 유효시간 {(check?.freshnessMs??60000)/1000}초. 샘플 누락이나 조회 지연으로 이전역 출발을 놓칠 수 있습니다.</Text>;
}
function SampleCheck({check,earliestCheck,styles}){
 return <>
  {check.observation&&<>
   <CheckTiming styles={styles} check={check}/>
   <Text style={['NOT_CHECKED','FRESH'].includes(check.observation)?styles.help:styles.warning}>{observations[check.observation]}</Text>
   {check.lastCheckedAt&&<Text style={styles.help}>마지막 조회 {seoulTime(check.lastCheckedAt)}{check.lastObservedAt&&check.observation!=='TIME_UNKNOWN'?' · 열차 관측 '+seoulTime(check.lastObservedAt):''} (서울)</Text>}
   <Text style={check.remaining===0?styles.warning:styles.help}>공유 조회 {check.remaining}회 남음 · 서버 응답 당시, 서울 일일 한도 기준</Text>
   {earliestCheck&&<Text style={styles.help}>최소 대기 종료 {seoulTime(earliestCheck)} (서울) · 실제 조회 시각 미확정</Text>}
  </>}
  {!!automaticLabels[check.automatic]&&<Text style={styles.warning}>{automaticLabels[check.automatic]}</Text>}
 </>;
}
// Only initial registration may prompt. Settings can change during a session.
async function notificationIssue(allowPrompt){
 try{
  let permission=await Notifications.getPermissionsAsync();
  if(allowPrompt&&!permission?.granted)permission=await Notifications.requestPermissionsAsync();
  if(permission?.granted!==true)return 'Android 알림 권한이 필요합니다.';
  if(Platform.Version>=26){
   const channel=await Notifications.getNotificationChannelAsync('subway-alerts');
   if(!Number.isInteger(channel?.importance)||channel.importance<=Notifications.AndroidImportance.NONE)
    return 'Android 설정에서 시험 알림 채널을 확인한 후 다시 시도하세요.';
  }
  return '';
 }catch(_){return '기기 알림 설정을 확인할 수 없습니다. 잠시 후 다시 시도하세요.';}
}
async function deviceToken(verifySelection){
 if(Platform.OS!=='android')throw new Error('Android 기기에서만 FCM 시험을 지원합니다.');
 await Notifications.setNotificationChannelAsync('subway-alerts',{name:'시험 알림',importance:Notifications.AndroidImportance.HIGH,vibrationPattern:[0,500,250,500],lockscreenVisibility:Notifications.AndroidNotificationVisibility.PRIVATE});
 const issue=await notificationIssue(true);
 if(issue)throw new Error(issue);
 verifySelection();
 try {
  const value=await Notifications.getDevicePushTokenAsync();
  if(value?.type!=='android'||typeof value.data!=='string'||!value.data.trim())throw new Error('invalid');
  return value.data;
 } catch (_) {throw new Error('FCM 토큰을 얻지 못했습니다. Firebase 설정이 포함된 Android 빌드와 Google Play 서비스 연결을 확인하세요.');}
}
function Button({styles,title,onPress,disabled,secondary=false}){
 return <TouchableOpacity disabled={disabled} accessibilityRole="button" accessibilityState={{disabled}} onPress={onPress}
   style={[styles.button,secondary&&styles.secondary,disabled&&styles.disabled]}>
   <Text style={[styles.buttonText,secondary&&styles.secondaryText,disabled&&styles.disabledText]}>{title}</Text>
 </TouchableOpacity>;
}

function selectionNotice(connection,sourceMode,train){
 if(!connection)return '서버 주소와 API 키를 먼저 저장한 뒤 공개 샘플 열차를 선택해 주세요.';
 if(sourceMode==='LIVE')return 'LIVE 열차는 조회 전용입니다. 시험 감시는 공개 샘플의 일반 열차만 지원합니다.';
 if(sourceMode!=='SAMPLE'||!train)return '최근 수신된 공개 샘플의 일반 열차를 선택해 주세요.';
 if(train.express===true)return '급행은 시험 감시를 시작할 수 없습니다. 일반 열차를 선택해 주세요.';
 if(train.express!==false||train.lineId!=='2'||!['INNER','OUTER'].includes(train.direction))
  return '2호선 일반 열차와 운행 방향을 확인할 수 없습니다. 다른 열차를 선택해 주세요.';
 return '';
}

export default function MonitorPanel({connection,train,sourceMode}){
 const theme=useUI(),styles=panelStyles(theme),{c}=theme;
 const notice=selectionNotice(connection,sourceMode,train);
 const [formError,setFormError]=useState('');
 const [previous,setPrevious]=useState(''),[destination,setDestination]=useState('');
 const [session,setSession]=useState(null),[view,setView]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[tokenChanged,setTokenChanged]=useState(false),[storageBlocked,setStorageBlocked]=useState(false);
 const lock=useRef(false),tokenRef=useRef(null),sessionRef=useRef(null),latestEvent=useRef(null),autoCancelAttempt=useRef(null),connectionRef=useRef(connection);
 // A corrected draft invalidates local validation only. Keep transport and recovery errors visible.
 useEffect(()=>{setFormError('');},[train,previous,destination,connection,sourceMode]);
 const flowRef=useRef(null);
 if(!flowRef.current)flowRef.current=createRegistrationFlow({secureStore:SecureStore,crypto:Crypto,fetchImpl:expoFetch,development:__DEV__,onChange:state=>{sessionRef.current=state.record;setSession(state.record);setReady(state.ready);setStorageBlocked(state.blocked);}});
 const flow=flowRef.current;
 connectionRef.current=connection;
 const expiresAt=session && (view?.expiresAt||session.expiresAt);
 const [clock,setClock]=useState(Date.now);
 const {elapsed,pollBlocked,fcmBlocked,canTest,earliestCheck}=monitorAvailability(view||{expiresAt},clock);
 useEffect(()=>{
  const deadline=Date.parse(expiresAt);
  if(!Number.isFinite(deadline))return;
  let timer;
  function update(){
   clearTimeout(timer);
   const now=Date.now();
   setClock(now);
   if(deadline>now)timer=setTimeout(update,Math.min(deadline-now,2147483647));
  }
  update();
  const resume=AppState.addEventListener('change',state=>{if(state==='active')update();});
  return ()=>{clearTimeout(timer);resume.remove();};
 },[expiresAt]);
 useEffect(()=>{
  let alive=true;
  (async()=>{try{const restored=await flow.restore();if(alive&&restored)setTokenChanged(needsRegistration(restored,null,null));}catch(e){if(alive)setError(e.message);}})();
  const subscription=Notifications.addPushTokenListener(next=>{
    if(typeof next?.data!=='string')return;
    latestEvent.current=next.data;
    if(!sessionRef.current)return;
    if(needsRegistration(sessionRef.current,tokenRef.current,next.data)){tokenRef.current=null;setTokenChanged(true);}
  });
  return ()=>{alive=false;subscription.remove()};
 },[]);
 async function run(fn){if(!ready||lock.current)return;lock.current=true;setBusy(true);setError('');try{await fn()}catch(e){setView(null);setError(e?.message||'시험 감시 처리에 실패했습니다.')}finally{lock.current=false;setBusy(false)}}
 useEffect(()=>{
  if(!ready||busy||storageBlocked||!tokenChanged||!session)return;
  if(autoCancelAttempt.current?.id===session.id&&autoCancelAttempt.current?.connection===connection)return;
  const current=session,currentConnection=connection;autoCancelAttempt.current={id:current.id,connection:currentConnection};
  run(async()=>{
   try{
    await flow.cancel(currentConnection);
    if(!sessionRef.current||sessionRef.current.id===current.id){sessionRef.current=null;setSession(null);tokenRef.current=null;setTokenChanged(false);setView(null);setError('토큰을 확인할 수 없어 기존 시험 감시를 자동 종료했습니다. 다시 등록해 주세요.');}
   }catch(_){throw new Error('기기 토큰을 확인할 수 없어 기존 시험 감시 종료를 시도했지만 확인하지 못했습니다. 기존 토큰으로 시험 알림이 전송될 수 있습니다. 등록한 서버의 연결 주소와 API 키를 확인한 뒤 종료를 다시 시도하세요. 종료를 확인하지 못한 세션은 최대 2시간 후 만료됩니다.');}
  });
 },[ready,busy,storageBlocked,tokenChanged,session?.id,connection]);
 async function register(confirmedConnection){return run(async()=>{
  if(sessionRef.current)throw new Error('기존 시험 감시를 먼저 종료하세요.');
  const currentConnection=connectionRef.current;
  if(!currentConnection)throw new Error('서버 주소와 API 키를 먼저 저장해 주세요.');
  if(sourceMode!=='SAMPLE')throw new Error('현재 시험 감시는 공개 샘플 열차만 사용합니다.');
  try{validateSelection(train,previous,destination);}
  catch(e){setFormError(e.message);return;}
  latestEvent.current=null;setView(null);
  try{
   const {created,fcmToken:token}=await flow.start(confirmedConnection,()=>connectionRef.current,
    {train,previousStation:previous,destinationStation:destination},async verifySelection=>{
     const value=await deviceToken(verifySelection);tokenRef.current=value;return value;
    });
   tokenRef.current=token;setView(monitorView(created));
  }finally{if(sessionRef.current)setTokenChanged(needsRegistration(sessionRef.current,tokenRef.current,latestEvent.current||tokenRef.current));}
 })}
 function confirmRegister(){
  const confirmedConnection=connectionRef.current;
  try{if(!connectionRef.current)throw new Error('서버 주소와 API 키를 먼저 저장해 주세요.');if(sourceMode!=='SAMPLE')throw new Error('공개 샘플 열차를 먼저 선택해 주세요.');validateSelection(train,previous,destination);}
  catch(e){setFormError(e.message);return;}
  setFormError('');
  Alert.alert('시험 감시 확인',`${train.trainId} 열차 (${train.direction==='INNER'?'내선':'외선'})\n이전역: ${previous.trim()}\n도착역: ${destination.trim()}\n\n샘플 기반 시험입니다. 실제 하차 알림으로 사용하지 마세요.`,[{text:'취소',style:'cancel'},{text:'시험 시작',onPress:()=>register(confirmedConnection)}]);
 }
 async function action(type){return run(async()=>{
  const current=sessionRef.current;if(!current)throw new Error('진행 중인 시험 감시가 없습니다.');
  if(type==='test'&&tokenChanged)throw new Error('기기 토큰이 바뀌었습니다. 기존 감시를 종료하고 다시 시작하세요.');
  if(type==='retry'&&tokenChanged)throw new Error('기기 토큰이 바뀌었거나 확인되지 않습니다. 기존 감시를 종료하고 다시 시작하세요.');
  if(type==='test'&&current.phase==='PENDING')throw new Error('등록 결과를 먼저 조회해 주세요.');
  if(type==='test'&&!monitorAvailability(view).canTest)throw new Error('지금은 시험 알림을 보낼 수 없습니다. 상태를 새로고침하세요.');
  if(type==='test'){
   const issue=await notificationIssue(false);
   if(issue){
    setError('수동 시험 알림을 요청하지 않았습니다. '+issue+' 서버의 자동 시험 설정은 바꾸지 않았습니다.');
    return;
   }
   // Settings reads are asynchronous. Recheck expiry and token rotation before sending.
   if(!tokenRef.current||sessionRef.current!==current||!monitorAvailability(view).canTest)
    throw new Error('지금은 시험 알림을 보낼 수 없습니다. 상태를 새로고침하세요.');
  }
  const result=type==='cancel'?await flow.cancel(connectionRef.current):type==='retry'?await flow.retry(connectionRef.current):type==='status'?await flow.status(connectionRef.current):await monitorRequest(current.server,current,type,__DEV__,expoFetch,sessionAccessToken(current,connectionRef.current,__DEV__));
  setView(type==='cancel'?null:monitorView(result));
  if(type==='cancel'){sessionRef.current=null;setSession(null);tokenRef.current=null;setTokenChanged(false);
  }
 })}

 return <View style={styles.panel}>
  <Text accessibilityRole="header" style={styles.heading}>5. FCM 시험 알림</Text>
  <Text style={styles.warning}>시험 전용 · 샘플 정보로 동작합니다. 실제 하차 알림과 다르며 서울시 전체 열차를 추적하지 않습니다. 종료 직전에 전송된 시험 알림은 종료 후 도착할 수 있습니다.</Text>
  {!session&&<CheckTiming styles={styles}/>}
  <Text style={styles.help}>Firebase 설정을 포함한 앱과 FCM 서버 설정이 필요합니다. 등록 후 자동 조회와 알림 전송 가능 여부를 따로 확인하세요. 이전역과 도착역은 사용자 입력이며 실제 경로가 검증되지 않습니다.</Text>
  {!session&&<>
   {train&&<Text style={styles.bold}>선택 열차 · {train.trainId} · {train.direction==='INNER'?'내선':train.direction==='OUTER'?'외선':'방향 미확인'} · {train.station}</Text>}
   <Text style={styles.label}>이전역</Text>
   <TextInput accessibilityLabel="시험 이전역" style={[styles.input,busy&&styles.disabledInput]} value={previous}
    editable={!busy} accessibilityState={{disabled:busy}} onChangeText={setPrevious} placeholder="목적지 이전역 입력" placeholderTextColor={c.sub}/>
   <Text style={styles.label}>도착역</Text>
   <TextInput accessibilityLabel="시험 도착역" style={[styles.input,busy&&styles.disabledInput]} value={destination}
    editable={!busy} accessibilityState={{disabled:busy}} onChangeText={setDestination} placeholder="목적지 입력" placeholderTextColor={c.sub}/>
   {!!notice&&<Text accessibilityLiveRegion="polite" style={styles.warning}>{notice}</Text>}
   {!!formError&&<Text accessibilityRole="alert" style={styles.error}>{formError}</Text>}
   <Button styles={styles} title="선택 열차로 시험 감시 시작" disabled={!ready||busy||storageBlocked||!!notice} onPress={confirmRegister}/>
  </>}
  {storageBlocked&&<><Text style={styles.warning}>저장된 감시 정보를 읽지 못해 새 등록을 차단했습니다. 저장된 정보를 복원하기 전에는 다른 감시를 시작할 수 없습니다.</Text><Button styles={styles} title="저장된 감시 다시 읽기" disabled={busy} onPress={()=>run(async()=>{const restored=await flow.restore();if(restored)setTokenChanged(true);})}/></>}
  {session&&<>
   <Text accessibilityLiveRegion="polite" style={elapsed?styles.warning:styles.bold}>상태: {elapsed?'기기 시각상 만료됨 · 상태를 새로고침하세요.':statusLabels[view?.status]||'조회 필요'}</Text>
   {expiresAt&&<Text style={styles.help}>만료 시각(기기 현지 시간): {new Date(expiresAt).toLocaleString()}</Text>}
   {view?.status==='TRACKING'&&!elapsed&&<>
    <Text style={pollBlocked?styles.warning:styles.help}>자동 조회: {polling[view.pollStatus]||'미확인'}</Text>
    <Text style={fcmBlocked?styles.warning:styles.help}>FCM: {fcmBlocked?'전송 불가 · 서버 설정을 확인한 뒤 상태를 새로고침하세요.':view.fcmAvailable===true?'서버 설정 확인 · 기기 수신 미확인':'서버 설정 미확인'}</Text>
   </>}
   {!elapsed&&['TRACKING','SAMPLE_MATCHED'].includes(view?.status)&&view.sampleCheck&&
    <SampleCheck styles={styles} check={view.sampleCheck} earliestCheck={earliestCheck}/>}
   <Text style={styles.help}>전송 결과: {delivery[view?.deliveryStatus]||'미확인'}</Text>
   <Text style={styles.help}>새 시험 감시는 서버 주소·API 키·세션 토큰을 함께 안전하게 저장합니다. 서버 주소를 바꿔도 등록한 서버로만 조회·종료합니다. API 키가 없는 이전 세션이나 키를 교체한 세션은 같은 서버의 API 키를 저장해 주세요.</Text>
   <Text style={styles.warning}>API 키가 회수되었거나 조회·종료에 실패하면 등록한 서버의 연결 주소와 API 키를 확인하세요. 종료 확인 전까지 저장된 감시 정보는 유지됩니다. 세션은 최대 2시간 후 만료됩니다.</Text>
   {tokenChanged&&<Text style={styles.warning}>기기 토큰 확인이 필요해 기존 감시를 자동 종료하려고 합니다. 종료 실패 시 기존 토큰으로 시험 알림이 전송될 수 있으니 서버 연결과 API 키를 확인하고 종료를 다시 시도하세요.</Text>}
   {session.phase==='PENDING'&&<>
    <Text style={styles.warning}>등록 결과 확인 대기 중입니다. 같은 ID·비밀·원래 요청을 보관하며 새 감시 등록을 차단합니다. 결과 조회 또는 종료는 계속 가능하며, 같은 요청 재시도는 원래 열차 관측 후 60초 이내에만 가능합니다. 재시도에도 서버 요청 한도가 적용됩니다.</Text>
    <Button styles={styles} title="같은 등록 요청 재시도" disabled={busy||storageBlocked||tokenChanged} onPress={()=>action('retry')}/>
   </>}
   <Button styles={styles} title={session.phase==='PENDING'?'등록 결과 조회':'상태 새로고침'} disabled={busy||storageBlocked} onPress={()=>action('status')}/>
   <Button styles={styles} title="시험 알림 보내기" disabled={busy||storageBlocked||tokenChanged||session.phase==='PENDING'||!canTest} onPress={()=>action('test')}/>
   <Button styles={styles} secondary title="시험 감시 종료" disabled={busy||storageBlocked} onPress={()=>action('cancel')}/>
  </>}
  {!!error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
 </View>;
}

function panelStyles({c,type,space,radius}){
 return StyleSheet.create({
  panel:{marginTop:space.xl,padding:space.lg,gap:space.sm,backgroundColor:c.paper,borderRadius:radius.lg},
  heading:{...type.section,color:c.ink},bold:{...type.heading,color:c.ink},
  help:{...type.small,color:c.sub},label:{...type.label,color:c.ink,fontWeight:'700'},
  warning:{...type.small,color:c.warning},error:{...type.body,color:c.danger},
  input:{...type.body,minWidth:48,minHeight:48,color:c.ink,backgroundColor:c.paper,borderColor:c.outline,
   borderWidth:1,borderRadius:radius.md,paddingHorizontal:space.md,paddingVertical:space.sm},
  button:{minWidth:48,minHeight:48,justifyContent:'center',backgroundColor:c.accent,padding:space.md,
   borderRadius:radius.md,alignItems:'center'},
  secondary:{backgroundColor:c.tint},secondaryText:{color:c.accent},
  disabled:{backgroundColor:c.disabled},disabledText:{color:c.disabledText},
  disabledInput:{backgroundColor:c.disabled,color:c.disabledText,borderColor:c.disabledText},
  buttonText:{...type.label,color:c.paper,fontWeight:'700',textAlign:'center'}
 });
}
