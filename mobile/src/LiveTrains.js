import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, AppState, StyleSheet, Text, TextInput, TouchableOpacity, View} from 'react-native';
import * as SecureStore from 'expo-secure-store';
import {fetch as expoFetch} from 'expo/fetch';
import LineBoard from './LineBoard';
import MonitorPanel from './MonitorPanel';
const {useUI}=require('../UIProvider');
const {fetchTrains, trainStatus, nextObservationExpiry, filterTrains}=require('./liveApi');
const {safeSnapshot}=require('./boardState');
const {createConnectionStore}=require('./connectionStore');
const connectionStore=createConnectionStore(SecureStore,__DEV__);
const directionLabels={INNER:'내선',OUTER:'외선'};
const stateLabels={ENTERING:'진입',ARRIVED:'도착',DEPARTED:'출발',PREVIOUS_DEPARTED:'전역 출발'};
const freshnessLabels={fresh:'최근 정보 (60초 이내)',stale:'오래된 정보 (60초 초과)',unknown:'정보 시각 확인 불가'};

function Action({styles,title,disabled,onPress,secondary=false}){
  return <TouchableOpacity accessibilityRole="button" disabled={disabled} accessibilityState={{disabled}}
    onPress={onPress} style={[styles.button,secondary&&styles.secondary,disabled&&styles.disabled]}>
    <Text style={[styles.buttonText,secondary&&styles.secondaryText,disabled&&styles.disabledText]}>{title}</Text>
  </TouchableOpacity>;
}

export default function LiveTrains({initialStation,onReveal}) {
  const theme=useUI(),styles=panelStyles(theme),{c}=theme;
  const [lastBoard,setLastBoard]=useState(null);
  const [server,setServer]=useState(__DEV__?'http://10.0.2.2:8080':'');
  const [accessToken,setAccessToken]=useState(''),[connection,setConnection]=useState(null),[connectionLoading,setConnectionLoading]=useState(true),[saving,setSaving]=useState(false);
  const [result,setResult]=useState(null), [error,setError]=useState(''), [selected,setSelected]=useState(null), [loading,setLoading]=useState(false), [clock,setClock]=useState(Date.now()), [query,setQuery]=useState('');
  const refreshing=useRef(false);
  const sequence=useRef(0),revision=useRef(0),alive=useRef(true),storageLock=useRef(true);
  useEffect(()=>{
    alive.current=true;
    let reading=true;
    const initialRevision=revision.current;
    (async()=>{
      try{
        const saved=await connectionStore.read();
        if(reading&&alive.current&&revision.current===initialRevision&&saved){setServer(saved.server);setAccessToken(saved.accessToken);setConnection(saved);}
      }catch(e){if(reading&&alive.current&&revision.current===initialRevision)setError(e?.message||'저장된 연결 정보를 읽지 못했습니다.');}
      finally{if(reading&&alive.current){storageLock.current=false;setConnectionLoading(false);}}
    })();
    const resume=AppState.addEventListener('change',state=>{if(state==='active')setClock(Date.now());});
    return ()=>{reading=false;alive.current=false;resume.remove();sequence.current++};
  },[]);
  useEffect(()=>{
    // An unsuccessful refresh leaves the previous board visible. Its expiry still matters.
    if(!lastBoard)return;
    const expiry=nextObservationExpiry(lastBoard.trains,clock);
    if(!Number.isFinite(expiry))return;
    const timer=setTimeout(()=>setClock(Date.now()),Math.max(1,expiry-Date.now()));
    return ()=>clearTimeout(timer);
  },[lastBoard,clock]);
  function invalidate(){refreshing.current=false;setLastBoard(null);sequence.current++;setLoading(false);setResult(null);setSelected(null);setError('');}
  function changeServer(value){if(storageLock.current)return;revision.current++;invalidate();setServer(value);setAccessToken('');setConnection(null);}
  function changeAccessToken(value){if(storageLock.current)return;revision.current++;invalidate();setAccessToken(value);setConnection(null);}
  async function saveConnection(){
    if(storageLock.current)return;
    storageLock.current=true;setSaving(true);invalidate();
    const capturedRevision=revision.current,capturedServer=server,capturedToken=accessToken;
    try{
      const saved=await connectionStore.save(capturedServer,capturedToken);
      if(alive.current&&revision.current===capturedRevision){setServer(saved.server);setAccessToken(saved.accessToken);setConnection(saved);}
    }catch(e){if(alive.current&&revision.current===capturedRevision){setConnection(null);setError(e?.message||'연결 정보를 안전하게 저장하지 못했습니다.');}}
    finally{storageLock.current=false;if(alive.current)setSaving(false);}
  }
  async function clearConnection(){
    if(storageLock.current)return;
    storageLock.current=true;setSaving(true);revision.current++;invalidate();setConnection(null);
    const capturedRevision=revision.current;
    try{
      await connectionStore.clear();
      if(alive.current&&revision.current===capturedRevision){setServer(__DEV__?'http://10.0.2.2:8080':'');setAccessToken('');}
    }catch(e){if(alive.current&&revision.current===capturedRevision)setError(e?.message||'저장된 연결 정보를 지우지 못했습니다.');}
    finally{storageLock.current=false;if(alive.current)setSaving(false);}
  }
  async function refresh(){
    if(storageLock.current||!connection){setError('서버 주소와 API 키를 먼저 저장해 주세요.');return;}
    // Both refresh controls can fire before React applies their disabled state.
    if(refreshing.current)return;
    refreshing.current=true;
    const currentConnection=connection;
    const current=++sequence.current;
    setLoading(true);setError('');setResult(null);setSelected(null);
    try {const next=await fetchTrains(currentConnection.server,__DEV__,expoFetch,currentConnection.accessToken);if(current===sequence.current){const receivedAt=Date.now();const safe=safeSnapshot(next,lastBoard,receivedAt);setLastBoard(safe);setResult(safe);setClock(receivedAt);}}
    catch(e){if(current===sequence.current)setError(e?.message || '서버 연결을 확인하세요.');}
    finally {if(current===sequence.current){refreshing.current=false;setLoading(false);}}
  }
  const matches=result?filterTrains(result.trains,query):[];
  const selectedIsFresh=selected && trainStatus(selected,clock)==='fresh';
  const locked=connectionLoading||saving;
  const visibleMatches=matches.slice(0,100);
  const hiddenSelection=selected&&!visibleMatches.includes(selected);
  return <View>
    <LineBoard onReveal={onReveal} initialStation={initialStation} snapshot={lastBoard} history={!result&&!!lastBoard}
      now={clock} error={error} loading={loading} canRefresh={!!connection&&!connectionLoading&&!saving}
      onRefresh={refresh} onPick={setSelected} selected={selected}/>
    <Text accessibilityRole="header" style={styles.heading}>4. 열차 정보 조회 (시험 기능)</Text>
    <View style={styles.panel}>
      <Text style={styles.help}>서울 2호선의 서버 조회 결과를 확인합니다. 열차 선택은 조회용이며 탑승을 확인하거나 하차 알림과 연결하지 않습니다.</Text>
      <Text style={styles.label}>서버 주소</Text>
      <TextInput accessibilityLabel="열차 조회 서버 주소" style={[styles.input,locked&&styles.disabledInput]}
        autoCapitalize="none" autoCorrect={false} editable={!locked} accessibilityState={{disabled:locked}}
        value={server} onChangeText={changeServer} placeholder="https://서버주소" placeholderTextColor={c.sub}/>
      <Text style={styles.help}>신뢰하는 HTTPS 서버만 사용하세요. 주소를 바꾸면 API 키를 다시 입력해야 합니다.</Text>
      {__DEV__&&<Text style={styles.help}>Metro 개발 모드에서는 Android 에뮬레이터에서 http://10.0.2.2:8080, USB 기기에서 adb reverse 후 http://127.0.0.1:8080을 사용할 수 있습니다.</Text>}
      <Text style={styles.label}>서버 API 키</Text>
      <TextInput accessibilityLabel="서버 API 키" style={[styles.input,locked&&styles.disabledInput]}
        autoCapitalize="none" autoCorrect={false} secureTextEntry editable={!locked} accessibilityState={{disabled:locked}}
        value={accessToken} onChangeText={changeAccessToken} placeholder="별도로 전달받은 API 키" placeholderTextColor={c.sub}/>
      <Text style={styles.help}>시험 참가자에게 별도로 전달된 키를 사용하세요. 주소와 키를 수정하면 연결을 다시 저장해 주세요.</Text>
      <Action styles={styles} title={saving?'연결 저장 처리 중…':'서버 주소와 API 키 저장'} disabled={locked} onPress={saveConnection}/>
      <Action styles={styles} title="저장된 연결 지우기" secondary disabled={locked} onPress={clearConnection}/>
      <Text style={styles.help}>연결을 지워도 기존 시험 감시는 종료되지 않습니다. 아래 시험 감시 종료 버튼으로 별도 종료해 주세요.</Text>
      <Text accessibilityLiveRegion="polite" style={styles.label}>{connectionLoading?'저장된 연결을 읽는 중입니다.':connection?'연결이 저장되었습니다. 저장된 주소와 API 키로 조회합니다.':'연결이 저장되지 않았습니다. 서버 주소와 API 키를 입력하고 저장해 주세요.'}</Text>
      <Action styles={styles} title={loading?'조회 중…':'2호선 열차 조회'} disabled={loading||locked||!connection} onPress={refresh}/>
      {loading&&<ActivityIndicator color={c.accent} accessibilityLabel="열차 조회 중"/>}
      {/* The board announces the same message once. Keep a readable local copy here. */}
      {!!error&&<Text style={styles.error}>{error}</Text>}
    </View>
    {result&&<View style={styles.results}>
      <Text accessibilityRole="header" style={styles.bold}>{result.mode==='SAMPLE'?'서울시 공개 샘플 · 최대 5건 · 서버↔서울 API 평문 전송':'서울시 실시간 데이터 · 서버 제공'}</Text>
      <Text style={styles.help}>표시 시각의 시간대는 서울시 응답을 기준으로 추정했으며 현장 확인이 필요합니다. 위치는 지연되거나 부정확할 수 있습니다.</Text>
      {!!result.warning&&<Text style={styles.warning}>{result.warning}</Text>}
      {!result.trains.length&&<Text accessibilityLiveRegion="polite" style={styles.help}>조회된 열차가 없습니다.</Text>}
      {result.trains.length>0&&<>
        <Text style={styles.label}>열차번호 또는 역 검색</Text>
        <TextInput accessibilityLabel="열차번호 또는 역 검색" style={styles.input} value={query} onChangeText={setQuery}
          placeholder="열차번호 또는 역 검색" placeholderTextColor={c.sub}/>
        {!matches.length&&<Text accessibilityLiveRegion="polite" style={styles.help}>검색 결과가 없습니다. 다른 열차번호나 역 이름을 입력하세요.</Text>}
        {hiddenSelection&&<Text accessibilityLiveRegion="polite" style={styles.label}>선택 유지 · {selected.trainId} 열차 · {directionLabels[selected.direction]||selected.direction} · {selected.station} · {freshnessLabels[trainStatus(selected,clock)]}</Text>}
        {!!query&&<Action styles={styles} title="검색어 지우기" secondary disabled={false} onPress={()=>setQuery('')}/>}
      </>}
      {matches.length>100&&<Text style={styles.help}>검색 결과 중 처음 100건만 표시합니다. 열차번호 또는 역을 입력해 좁혀 주세요.</Text>}
      {visibleMatches.map((train,index)=>{
        const freshness=trainStatus(train,clock);
        const stamp=train.observedAt&&Number.isFinite(Date.parse(train.observedAt))?new Date(train.observedAt).toLocaleString():'확인 불가';
        const isSelected=selected===train;
        return <TouchableOpacity accessibilityRole="button" accessibilityState={{selected:isSelected}}
          accessibilityHint="조회할 열차를 선택합니다. 하차 알림은 설정되지 않습니다."
          key={train.lineId+'-'+train.trainId+'-'+index} style={[styles.card,isSelected&&styles.selected]} onPress={()=>setSelected(train)}>
          <Text style={styles.bold}>{train.trainId} 열차 · {directionLabels[train.direction]||train.direction}</Text>
          <Text style={styles.body}>{train.station} · {stateLabels[train.state]||train.state}{train.express===true?' · 급행':train.express===false?' · 일반':' · 종류 미확인'}</Text>
          <Text style={styles.help}>정보 시각: {stamp}</Text>
          <Text style={freshness==='fresh'?styles.help:styles.warning}>{freshnessLabels[freshness]}</Text>
          {isSelected&&<Text style={styles.selectedText}>조회용 선택 · 하차 알림은 설정되지 않았습니다</Text>}
        </TouchableOpacity>;
      })}
    </View>}
    {selected&&!selectedIsFresh&&<Text accessibilityLiveRegion="polite" style={styles.warning}>선택한 열차의 최신 정보를 확인할 수 없어 시험 감시를 시작할 수 없습니다. 열차를 다시 조회해 주세요.</Text>}
    <MonitorPanel connection={connection} train={selectedIsFresh?selected:null} sourceMode={result?.mode}/>
  </View>;
}

function panelStyles({c,type,space,radius}){
  return StyleSheet.create({
    heading:{...type.section,marginTop:space.xl,marginBottom:space.md,color:c.ink},
    panel:{backgroundColor:c.paper,padding:space.lg,borderRadius:radius.lg,gap:space.sm},
    results:{gap:space.sm,marginVertical:space.lg},
    label:{...type.label,color:c.ink,fontWeight:'700'},body:{...type.body,color:c.ink},
    help:{...type.small,color:c.sub},bold:{...type.heading,color:c.ink},
    input:{...type.body,minHeight:48,minWidth:48,backgroundColor:c.paper,color:c.ink,borderColor:c.outline,
      borderWidth:1,borderRadius:radius.md,paddingHorizontal:space.md,paddingVertical:space.sm},
    button:{minHeight:48,minWidth:48,justifyContent:'center',backgroundColor:c.accent,padding:space.md,
      borderRadius:radius.md,alignItems:'center'},
    secondary:{backgroundColor:c.tint},secondaryText:{color:c.accent},
    disabled:{backgroundColor:c.disabled},disabledText:{color:c.disabledText},
    disabledInput:{backgroundColor:c.disabled,color:c.disabledText,borderColor:c.disabledText},
    buttonText:{...type.label,textAlign:'center',color:c.paper,fontWeight:'700'},
    error:{...type.body,color:c.danger},warning:{...type.small,color:c.warning},
    card:{minHeight:48,minWidth:48,backgroundColor:c.paper,borderRadius:radius.lg,padding:space.lg,
      gap:space.xs,borderWidth:1,borderColor:c.edge},
    selected:{borderColor:c.accent,borderWidth:2,backgroundColor:c.tint},
    selectedText:{...type.label,color:c.accent,fontWeight:'700'}
  });
}
