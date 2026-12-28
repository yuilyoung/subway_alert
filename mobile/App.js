import React, {useEffect, useRef, useState} from 'react';
import {Alert, AppState, Platform, useColorScheme, StatusBar, Keyboard, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View} from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Location from 'expo-location';
import {SafeAreaProvider,SafeAreaView,initialWindowMetrics} from 'react-native-safe-area-context';
import {LittleTrain} from './src/LineBoard';
const {Theme,useUI,type,space,radius}=require('./UIProvider');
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
function Btn({label,onPress,secondary,disabled,selected,flex=false,hint}) {
 const {c}=useUI();
 return <TouchableOpacity accessibilityRole="button" accessibilityLabel={label} accessibilityHint={hint}
   accessibilityState={{disabled:!!disabled,selected}} disabled={disabled} onPress={onPress}
   style={[styles.button,flex&&styles.flexButton,{backgroundColor:disabled?c.disabled:secondary?c.tint:c.accent}]}>
   <Text style={[styles.buttonText,{color:disabled?c.disabledText:secondary?c.ink:c.paper}]}>{label}</Text>
 </TouchableOpacity>;
}
export default function App(){
 const [mode,setMode]=useState(null);
 return <SafeAreaProvider initialMetrics={initialWindowMetrics}>
  <Theme.Provider value={mode}><Journey mode={mode} setMode={setMode}/></Theme.Provider>
 </SafeAreaProvider>
}
function Journey({mode,setMode}){
 const {c,dark}=useUI();
 const content=useRef(null),favoriteAnchor=useRef(null),journeyAnchor=useRef(null),searchAnchor=useRef(null);
 const reveal=React.useCallback(anchor=>{
  const target=anchor?.current;
  if(!target)return;
  if(Platform.OS==='web'&&target.scrollIntoView) {
   target.scrollIntoView({block:'start',behavior:'auto'});
   return;
  }
  if(!content.current)return;
  target.measureLayout?.(content.current,(_x,y)=>{
   if(anchor.current===target&&Number.isFinite(y))scroll.current?.scrollTo({y:Math.max(0,y-8),animated:false});
  },()=>{});
 },[]);
 function jump(anchor){Keyboard?.dismiss?.();reveal(anchor);}
 const [state,setState]=useState(defaults), [from,setFrom]=useState(''),[to,setTo]=useState(''),[query,setQuery]=useState(''),[select,setSelect]=useState('from'),[ready,setReady]=useState(false),[busy,setBusy]=useState(false);
 const route=findRoute(stations,from,to);
 const actionLock=useRef(false);
 const scroll=useRef(null),boardOffset=useRef(0);
 const [stationLink,setStationLink]=useState(null);
 function openMap(station){
  Keyboard?.dismiss?.();
  if(station)setStationLink({id:station.id});
  scroll.current?.scrollTo({y:boardOffset.current,animated:false});
 }
 const [storageError,setStorageError]=useState('');
 const [locationStatus,setLocationStatus]=useState('');
 async function showState(saved){
  const displayed={...defaults,...saved};
  let message='';
  let confirmed=false;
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
     if(!message){
      confirmed=true;
      message='GPS 요청 등록됨 · 실제 위치 수신과 탑승 여부는 확인되지 않습니다.';
     }
    }
   }catch(_){message='위치 등록 상태 미확인 · 권한과 기기 설정을 확인하세요.';}
  }
  setState(displayed);setLocationStatus(message);
  return confirmed;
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
 async function update(fn){
  const next=await updateState(s=>fn({...defaults,...s}));
  return {next,confirmed:await showState(next)};
 }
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
   const {next}=await update(s=>({...s,active:null}));
   Alert.alert('한 정거장 경로',next.automation?'이번 경로의 데모 알림을 요청했습니다. 출퇴근 감지는 계속 켜져 있습니다.':
    '이번 경로의 데모 알림을 요청했습니다. 앱에서 새로운 경로를 확인할 수 있습니다.'); return;
  }
  const {confirmed}=await update(s=>({...s,active:{id:`${Date.now()}-${Math.random()}`,startedAt:Date.now(),from,to}}));
  if(confirmed)Alert.alert('감시 시작 (데모)','상태 표시줄의 위치 서비스 알림을 유지합니다. GPS와 샘플 좌표가 실제 열차를 확인하지 못하므로 실제 하차에 의존하지 마세요.');
 })}
 async function stop(){return run(async()=>{
  try{await update(s=>({...s,active:null,automation:false}));}
  finally{await disableMonitoring();}
 },true)}
 async function toggleAuto(){return run(async()=>{
  const {next,confirmed}=await update(s=>{
   if(!s.automation&&!s.favorites.some(f=>f.enabled))throw Error('자동 감지를 사용할 즐겨찾기를 먼저 등록하세요.');
   return {...s,automation:!s.automation};
  });
  if(next.automation&&confirmed)Alert.alert('출퇴근 감시 시작 (데모)','사용자가 앱을 연 상태에서 서비스가 시작됩니다. 지정한 요일과 시간에 출발역 근처를 감지하면 자동 탑승 확인 알림을 보냅니다. 앱에서 직접 감시를 시작해야 합니다.');
 })}

 const matches=stations.filter(s=>s.name.includes(query.trim()));
 function chooseStation(id){
  Keyboard?.dismiss?.();
  if(select==='from'){setFrom(id);setSelect('to');}
  else setTo(id);
  setQuery('');
 }
 const system=useColorScheme()==='dark'?'dark':'light';
 const nextMode=mode===null?(system==='dark'?'light':'dark'):mode===system?null:system;
 const themeText=nextMode==='dark'?'어둡게':nextMode==='light'?'밝게':'자동';
 function toggleTheme(){setMode(nextMode);}
 const text={color:c.ink},muted={color:c.sub};
 return <SafeAreaView style={[styles.screen,{backgroundColor:c.bg}]}>
  <StatusBar barStyle={dark?'light-content':'dark-content'}/>
  <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode={Platform.OS==='web'?'none':'on-drag'}
   automaticallyAdjustKeyboardInsets contentInsetAdjustmentBehavior="never">
   <View ref={content} collapsable={false} style={styles.content}>
    <View style={styles.header}>
     <Text accessibilityRole="header" style={[type.title,styles.grow,text]}>지하철 하차 알림</Text>
     <TouchableOpacity onPress={toggleTheme} accessibilityRole="button"
      accessibilityLabel={'화면 테마 · '+(mode===null?'기기 설정':dark?'어두움':'밝음')+' · '+themeText+' 전환'}
      style={[styles.theme,{backgroundColor:c.soft,borderColor:c.outline}]}>
      <Text style={[type.small,text]}>{themeText}</Text>
     </TouchableOpacity>
    </View>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel="2호선 노선도와 열차 정보"
     accessibilityHint="역 검색, 화장실과 환승 정보를 엽니다" onPress={()=>openMap()}
     style={[styles.hero,{backgroundColor:c.header}]}>
     <View style={styles.grow}>
      <Text style={[type.label,{color:c.headerSub}]}>서울 2호선</Text>
      <Text style={[type.section,{color:c.onHeader}]}>노선도와 열차 정보  ›</Text>
      <Text style={[type.small,{color:c.headerSub}]}>역 검색 · 화장실 · 환승</Text>
     </View>
     <LittleTrain/>
    </TouchableOpacity>
    <View style={[styles.notice,{backgroundColor:c.warningSurface}]}>
     <Text style={[type.small,{color:c.warning}]}>GPS 데모 전용 · 5개 역의 대략적인 좌표를 사용합니다. 지하에서는 위치가 끊길 수 있어 실제 하차 알림으로 쓰지 마세요.</Text>
    </View>
    {!!storageError&&<><Text accessibilityRole="alert" style={[type.body,{color:c.danger}]}>{storageError}</Text>
     <Btn label="저장된 경로 다시 읽기" onPress={()=>run(reload,true)}/></>}
    <View ref={journeyAnchor} collapsable={false} style={styles.header}>
     <Text style={[type.section,styles.grow,text]} accessibilityRole="header">1. 출발 · 도착</Text>
     {ready&&<TouchableOpacity accessibilityRole="button" accessibilityLabel="즐겨찾기로 이동" onPress={()=>jump(favoriteAnchor)} style={styles.shortcut}>
      <Text style={[type.label,{color:c.accent}]}>즐겨찾기 {state.favorites.length}  ›</Text>
     </TouchableOpacity>}
    </View>
    <View style={[styles.card,{backgroundColor:c.paper,borderColor:c.edge}]}>
     <View style={styles.row}>
      <Btn flex selected={select==='from'} secondary={select!=='from'} label={'출발  '+name(from)} onPress={()=>{setQuery('');setSelect('from')}}/>
      <Btn flex selected={select==='to'} secondary={select!=='to'} label={'도착  '+name(to)} onPress={()=>{setQuery('');setSelect('to')}}/>
     </View>
     <View ref={searchAnchor} collapsable={false}>
      <TextInput accessibilityLabel={select==='from'?'출발역 검색':'도착역 검색'} onFocus={()=>reveal(searchAnchor)}
       style={[styles.input,{backgroundColor:c.bg,color:c.ink,borderColor:c.outline}]} value={query}
       placeholderTextColor={c.sub} onChangeText={setQuery} placeholder={(select==='from'?'출발역':'도착역')+' 검색'} returnKeyType="done"/>
     </View>
     {matches.length===0&&<View style={styles.block}>
      <Text accessibilityLiveRegion="polite" style={[type.body,muted]}>데모 역 5곳 중 일치하는 역이 없습니다.</Text>
      <Btn label="역 검색 지우기" secondary onPress={()=>setQuery('')}/>
     </View>}
     <View>
      {matches.map(s=>{
       const picked=(select==='from'?from:to)===s.id;
       const role=from===s.id&&to===s.id?'같은 역':from===s.id?'출발':to===s.id?'도착':null;
       return <TouchableOpacity key={s.id} accessibilityRole="button" accessibilityLabel={s.name+' '+s.line}
        accessibilityState={{selected:picked}} accessibilityHint={role?role+'으로 지정됨':undefined}
        style={[styles.station,{borderColor:c.edge,backgroundColor:picked?c.tint:c.paper}]}
        onPress={()=>chooseStation(s.id)}>
        <View style={[styles.node,{borderColor:c.rail,backgroundColor:c.paper}]} accessible={false}/>
        <Text style={[type.heading,styles.grow,text]}>{s.name}</Text>
        <Text style={[type.small,{color:role?c.accent:c.sub}]}>{role||s.line}</Text>
       </TouchableOpacity>
      })}
     </View>
     {route?<Text accessibilityLiveRegion="polite" style={[type.label,{color:c.accent}]}>{route.from.name} → {route.to.name} · {route.count}정거장 · 이전 역 {route.previous.name}</Text>:
      <Text accessibilityLiveRegion="polite" style={[type.small,from&&from===to?{color:c.warning}:muted]}>{from&&from===to?'서로 다른 출발역과 도착역을 선택하세요.':'두 역을 선택하면 이전 역을 알려드려요.'}</Text>}
     <Btn label="감시 시작" hint="열차 조회와 연결되지 않은 GPS 위치 데모" disabled={!route||!ready||busy} onPress={begin}/>
     <Btn secondary label="위치·출퇴근 감시 중지" disabled={busy} onPress={stop}/>
     <Text style={[type.body,text]} accessibilityLiveRegion="polite">{!ready?(storageError?'저장된 경로 확인 불가':'저장한 경로를 읽고 있습니다…'):state.active?'저장한 경로 · '+name(state.active.from)+' → '+name(state.active.to):'현재 진행 중인 경로 없음'}</Text>
     {ready&&!!locationStatus&&<><Text accessibilityLiveRegion="polite" style={[type.small,{color:c.warning}]}>{locationStatus}</Text>
      <Btn secondary disabled={busy} label="위치 등록 상태 새로고침" onPress={()=>run(reload,true)}/></>}
     <Text style={[type.small,muted]}>열차 조회와 위치 데모는 별개입니다. 서버 시험은 아래 ‘시험 감시 종료’로 중지하세요.</Text>
    </View>
    <View ref={favoriteAnchor} collapsable={false}>
     {ready&&<>
      <FavoritePanel favorites={state.favorites} route={route} disabled={busy} run={run}
       onSelect={f=>{setFrom(f.from);setTo(f.to);setQuery('');setSelect('from');jump(journeyAnchor);}} onUpdate={update} readState={readState}
       writeState={draft=>update(current=>({...current,favorites:draft.favorites}))}/>
      <View style={styles.block}>
       <Text style={[type.heading,text]}>전체 출퇴근 감지 · {state.automation?'켜짐':'꺼짐'}</Text>
       <Text style={[type.small,muted]}>경로별 조건과 전체 감지가 모두 켜져야 합니다. 앱에서 직접 시작하면 상시 알림이 표시됩니다. 재부팅·강제 종료·절전 정책이나 위치 신호로 중단될 수 있습니다.</Text>
       <Btn label={state.automation?'출퇴근 감지 알림 끄기':'출퇴근 감지 알림 켜기'} onPress={toggleAuto} disabled={busy}/>
      </View>
     </>}
    </View>
    <View style={styles.block}>
     <Text style={[type.section,text]} accessibilityRole="header">3. 역 안내</Text>
     {[{id:from,label:'출발'},{id:to,label:'도착'}].filter(x=>x.id).map(({id,label})=>{
      const station=LINE_STATIONS.find(s=>s.name===name(id)&&s.route==='MAIN');
      return station?<Btn secondary key={label+id} label={label+' · '+station.name+'역 시설과 환승'} onPress={()=>openMap(station)}/>:null;
     })}
     <Text style={[type.small,muted]}>위치 데모와 달리 노선도에서는 2호선의 다른 역도 검색할 수 있어요.</Text>
    </View>
    <View onLayout={e=>{boardOffset.current=e.nativeEvent.layout.y;}}><LiveTrains initialStation={stationLink} onReveal={reveal}/></View>
    <Btn label="출발역과 도착역으로 돌아가기" secondary onPress={()=>jump(journeyAnchor)}/>
   </View>
  </ScrollView>
 </SafeAreaView>
}
const styles=StyleSheet.create({
 screen:{flex:1},
 content:{width:'100%',maxWidth:680,alignSelf:'center',paddingHorizontal:space.lg,paddingBottom:space.xxl,gap:space.md},
 grow:{flexGrow:1,flexShrink:1,flexBasis:110},
 header:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:space.sm,flexWrap:'wrap',paddingTop:space.xs},
 theme:{minHeight:48,minWidth:60,paddingHorizontal:10,borderRadius:radius.lg,borderWidth:1,alignItems:'center',justifyContent:'center'},
 hero:{flexDirection:'row',alignItems:'center',gap:space.md,padding:space.lg,borderRadius:radius.xl},
 notice:{padding:space.md,borderRadius:radius.md},
 shortcut:{minHeight:48,minWidth:48,alignItems:'center',justifyContent:'center',paddingHorizontal:space.xs},
 card:{padding:space.md,borderWidth:1,borderRadius:radius.lg,gap:space.md},
 row:{flexDirection:'row',alignItems:'center',gap:space.sm,flexWrap:'wrap'},
 button:{minHeight:48,minWidth:48,justifyContent:'center',paddingHorizontal:space.md,paddingVertical:space.md,borderRadius:radius.md,alignItems:'center'},
 flexButton:{flexGrow:1,flexBasis:110},
 buttonText:{...type.label,fontWeight:'700',textAlign:'center'},
 input:{...type.body,minHeight:50,borderWidth:1,borderRadius:radius.md,paddingHorizontal:space.md,paddingVertical:space.sm},
 station:{minHeight:52,flexDirection:'row',alignItems:'center',gap:space.sm,borderBottomWidth:1,padding:space.sm},
 node:{height:14,width:14,borderWidth:4,borderRadius:7},
 block:{gap:space.md,paddingVertical:space.sm},
});
