import React, {useEffect, useRef, useState} from 'react';
import {Alert, AppState, Platform, SafeAreaView, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View} from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';
import LiveTrains from './src/LiveTrains';
import FavoritePanel from './src/FavoritePanel';
import {TASK,readState,updateState,runMonitoringOperation,notify,disableMonitoring,requestNotificationPermissions} from './src/background';
const stations=require('./src/stations');
const {findRoute}=require('./src/domain');
const {LINE_STATIONS}=require('./src/lineObservations');
const {LOCATION_CHANNEL}=require('./src/locationTask');
Notifications.setNotificationHandler({handleNotification:async()=>({shouldShowBanner:true,shouldShowList:true,shouldPlaySound:true,shouldSetBadge:false})});
const defaults={favorites:[],automation:false,active:null};
const name=id=>stations.find(s=>s.id===id)?.name || '역 선택';
function Btn({label,onPress,secondary,disabled}) {return <TouchableOpacity accessibilityRole="button" accessibilityState={{disabled:!!disabled}} disabled={disabled} onPress={onPress} style={[styles.button,secondary&&styles.secondary]}><Text style={[styles.buttonText,secondary&&styles.secondaryText]}>{label}</Text></TouchableOpacity>}
export default function App(){
 const [state,setState]=useState(defaults), [from,setFrom]=useState(''),[to,setTo]=useState(''),[query,setQuery]=useState(''),[select,setSelect]=useState('from'),[ready,setReady]=useState(false),[busy,setBusy]=useState(false);
 const route=findRoute(stations,from,to);
 const actionLock=useRef(false);
 const scroll=useRef(null),boardOffset=useRef(0);
 const [stationLink,setStationLink]=useState(null);
 function openMap(station){
  if(station)setStationLink({id:station.id});
  scroll.current?.scrollTo({y:boardOffset.current,animated:false});
 }
 const [storageError,setStorageError]=useState('');
 const [locationStatus,setLocationStatus]=useState('');
 async function showState(saved){
  const displayed={...defaults,...saved};
  let message='';
  if(displayed.active||displayed.automation){
   try {
    const registered=await Location.hasStartedLocationUpdatesAsync(TASK);
    if(!registered)message='위치 등록 중단 · 경로를 확인하고 다시 시작하세요.';
    else {
     const [fg,bg,alert]=await Promise.all([Location.getForegroundPermissionsAsync(),
      Location.getBackgroundPermissionsAsync(),Notifications.getPermissionsAsync()]);
     if(!fg.granted||!bg.granted)message='위치 권한 확인 필요 · 백그라운드 위치를 사용할 수 없습니다.';
     else if(!alert.granted)message='알림 권한 확인 필요 · 위치가 감지돼도 알림을 받을 수 없습니다.';
     else if(Platform.OS==='android' && Platform.Version>=26){
      const channel=await Notifications.getNotificationChannelAsync(LOCATION_CHANNEL);
      if(!Number.isInteger(channel?.importance)||channel.importance<=Notifications.AndroidImportance.NONE)
       message='알림 채널 꺼짐 또는 미확인 · Android 설정에서 위치 데모 알림을 확인하세요.';
     }
     if(!message)message='GPS 요청 등록됨 · 실제 위치 수신과 탑승 여부는 확인되지 않습니다.';
    }
   }catch(_){message='위치 등록 상태 미확인 · 권한과 기기 설정을 확인하세요.';}
  }
  setState(displayed);setLocationStatus(message);
 }
 async function reload(){
  try {
   const saved=await readState();
   await showState(saved);setReady(true);setStorageError('');
  }catch(e){setReady(false);setStorageError(e.message || '저장된 경로 정보를 읽지 못했습니다.');}
 }
 useEffect(()=>{
  runMonitoringOperation(reload);
  const sub=AppState.addEventListener('change',v=>{if(v==='active')runMonitoringOperation(reload)});
  const notice=Notifications.addNotificationReceivedListener?.(()=>runMonitoringOperation(reload));
  return ()=>{sub.remove();notice?.remove();};
 },[]);
 async function update(fn){const next=await updateState(s=>fn({...defaults,...s}));await showState(next);return next;}
 async function run(fn,allowUnready=false){
  if((!ready&&!allowUnready)||actionLock.current)return;
  actionLock.current=true;setBusy(true);
  try{await runMonitoringOperation(fn);}
  catch(e){Alert.alert('확인',e.message || '처리 중 오류가 발생했습니다.');await runMonitoringOperation(reload);}
  finally{actionLock.current=false;setBusy(false);}
 }
 const validate=()=>{if(!route)throw Error('서로 다른 출발역과 도착역을 선택하세요.');};
 async function begin(){return run(async()=>{
  validate();
  if(route.count===1){
   await requestNotificationPermissions();
   await notify();
   await update(s=>({...s,active:null}));
   Alert.alert('한 정거장 경로','출발역이 이미 도착역의 이전 역입니다. 감시를 종료하고 데모 알림을 표시합니다.'); return;
  }
  await update(s=>({...s,active:{id:`${Date.now()}-${Math.random()}`,startedAt:Date.now(),from,to}}));
  Alert.alert('감시 시작 (데모)','상태 표시줄의 위치 서비스 알림을 유지합니다. GPS와 샘플 좌표가 실제 열차를 확인하지 못하므로 실제 하차에 의존하지 마세요.');
 })}
 async function stop(){return run(async()=>{
  try{await update(s=>({...s,active:null,automation:false}));}
  finally{await disableMonitoring();}
 },true)}
 async function toggleAuto(){return run(async()=>{
  const next=await update(s=>{
   if(!s.automation&&!s.favorites.some(f=>f.enabled))throw Error('자동 감지를 사용할 즐겨찾기를 먼저 등록하세요.');
   return {...s,automation:!s.automation};
  });
  if(next.automation)Alert.alert('출퇴근 감시 시작 (데모)','사용자가 앱을 연 상태에서 서비스가 시작됩니다. 지정한 요일과 시간에 출발역 근처를 감지하면 자동 탑승 확인 알림을 보냅니다. 앱에서 직접 감시를 시작해야 합니다.');
 })}

 return <SafeAreaView style={styles.screen}><ScrollView ref={scroll} contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
 <Text style={styles.title}>지하철 하차 알림</Text><Text style={styles.subtitle}>Android 위치 데모 · 실제 열차 감시 미지원</Text>
 <View style={styles.warning}><Text style={styles.warningText}>데모 전용 · 서울 2호선 일부 5개 역과 검증되지 않은 대략 좌표입니다. 지하 GPS는 끊길 수 있으며 열차 조회와 알림이 연결되지 않아 실제 하차 알림으로 사용하지 마세요.</Text></View>
 <Btn label="2호선 노선도와 열차 정보" onPress={()=>openMap()}/>
 {!!storageError&&<><Text accessibilityRole="alert" style={styles.warningText}>{storageError}</Text><Btn label="저장된 경로 다시 읽기" onPress={()=>run(reload,true)}/></>}
 <Text style={styles.heading}>1. 출발역과 도착역</Text>
 <View style={styles.row}><Btn secondary={select!=='from'} label={`출발  ${name(from)}`} onPress={()=>setSelect('from')}/><Btn secondary={select!=='to'} label={`도착  ${name(to)}`} onPress={()=>setSelect('to')}/></View>
 <TextInput accessibilityLabel={select==='from'?'출발역 검색':'도착역 검색'} style={styles.input} value={query} onChangeText={setQuery} placeholder={`${select==='from'?'출발역':'도착역'} 검색`} />
 {stations.filter(s=>s.name.includes(query.trim())).map(s=><TouchableOpacity accessibilityRole="button" accessibilityLabel={s.name+' '+s.line} accessibilityState={{selected:(select==='from'?from:to)===s.id}} key={s.id} style={styles.station} onPress={()=>{select==='from'?setFrom(s.id):setTo(s.id);setQuery('');if(select==='from')setSelect('to')}}><Text>{s.name} · {s.line}</Text></TouchableOpacity>)}
 {route&&<Text style={styles.info}>{route.from.name} → {route.to.name} · {route.count}정거장 · 이전 역 {route.previous.name}</Text>}
 <View style={styles.row}><Btn label="감시 시작" disabled={!ready||busy} onPress={begin}/><Btn secondary label="위치·출퇴근 감시 중지" disabled={busy} onPress={stop}/></View>
 <Text style={styles.status}>{state.active?`저장한 경로 · ${name(state.active.from)} → ${name(state.active.to)}`:'현재 진행 중인 경로 없음'}</Text>
 {!!locationStatus&&<><Text accessibilityLiveRegion="polite" style={styles.warningText}>{locationStatus}</Text>
 <Btn secondary disabled={busy} label="위치 등록 상태 새로고침" onPress={()=>run(reload,true)}/></>}
 <Text style={styles.small}>위치와 출퇴근 감지만 중지합니다. 서버 시험은 아래 ‘시험 감시 종료’로 별도 중지하세요.</Text>
 <FavoritePanel favorites={state.favorites} route={route} disabled={!ready||busy} run={run}
   onSelect={f=>{setFrom(f.from);setTo(f.to)}} onUpdate={update} readState={readState}
   writeState={draft=>update(current=>({...current,favorites:draft.favorites}))}/>
 <Btn label={state.automation?'출퇴근 감지 알림 끄기':'출퇴근 감지 알림 켜기'} onPress={toggleAuto}/><Text style={styles.small}>앱에서 감시를 켜야 작동하며 상시 위치 알림이 표시됩니다. 재부팅·강제 종료·절전 정책 및 위치 신호에 따라 중단되거나 지연될 수 있습니다.</Text>
 <Text style={styles.heading}>3. 역 안내</Text>
 {[{id:from,label:'출발'},{id:to,label:'도착'}].filter(x=>x.id).map(({id,label})=>{
  const stop=LINE_STATIONS.find(s=>s.name===name(id)&&s.route==='MAIN');
  return stop?<Btn secondary key={label+id} label={label+' · '+stop.name+'역 시설과 환승'} onPress={()=>openMap(stop)}/>:null;
 })}
 <Text style={styles.small}>위치 데모는 5개 역으로 제한됩니다. 아래 2호선 노선도에서는 다른 역도 찾아볼 수 있습니다.</Text>
 <View onLayout={e=>{boardOffset.current=e.nativeEvent.layout.y;}}><LiveTrains initialStation={stationLink}/></View>
 </ScrollView></SafeAreaView>
}
const styles=StyleSheet.create({screen:{flex:1,backgroundColor:'#f5f7fc'},content:{padding:20,paddingBottom:50},title:{fontSize:28,fontWeight:'800',color:'#132344'},subtitle:{color:'#53627c',marginVertical:8},heading:{fontSize:19,fontWeight:'700',marginTop:24,marginBottom:12,color:'#172b50'},warning:{backgroundColor:'#fff0cf',padding:14,borderRadius:10,marginTop:12},warningText:{color:'#744b00',lineHeight:21},row:{flexDirection:'row',alignItems:'center',gap:8,marginVertical:6,flexWrap:'wrap'},button:{minHeight:48,justifyContent:'center',backgroundColor:'#2854d5',paddingHorizontal:13,paddingVertical:11,borderRadius:8,alignItems:'center'},secondary:{backgroundColor:'#e5eaf7'},buttonText:{color:'white',fontWeight:'700'},secondaryText:{color:'#273e70'},input:{backgroundColor:'white',borderColor:'#cbd4e5',borderWidth:1,borderRadius:8,padding:12,marginVertical:8},time:{minWidth:90},station:{padding:12,borderBottomWidth:1,borderColor:'#e0e5ef',backgroundColor:'white'},info:{color:'#2854d5',marginVertical:10},status:{marginVertical:8,color:'#4d607c'},card:{backgroundColor:'white',borderRadius:10,padding:14,marginVertical:6,gap:5},bold:{fontWeight:'700'},small:{color:'#5a6780',fontSize:12,lineHeight:18,marginTop:8}});
