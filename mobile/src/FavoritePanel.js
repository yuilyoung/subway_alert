import React, {useState} from 'react';
import {Alert,StyleSheet,Text,TextInput,TouchableOpacity,View} from 'react-native';
import * as Crypto from 'expo-crypto';
const {useUI}=require('../UIProvider');
const stations=require('./stations');
const {findRoute}=require('./domain');
const {formatSchedule,normalizeSchedule}=require('./commute');
const {saveFavoriteDraft}=require('./favoriteActions');
const WEEKDAYS=[{day:1,name:'월'},{day:2,name:'화'},{day:3,name:'수'},{day:4,name:'목'},{day:5,name:'금'},{day:6,name:'토'},{day:0,name:'일'}];
const DEFAULT_DAYS=[1,2,3,4,5];
const stationName=id=>stations.find(s=>s.id===id)?.name||'확인되지 않은 역';
const routeName=f=>stationName(f.from)+' → '+stationName(f.to);

function Button({label,route,onPress,disabled=false,primary=false,danger=false,checked}){
 const {c,type,space,radius}=useUI();
 const color=disabled?c.disabledText:danger?c.danger:primary?c.paper:c.accent;
 return <TouchableOpacity accessibilityRole={checked===undefined?'button':'switch'}
   accessibilityLabel={route?route+' · '+label:label} accessibilityState={{disabled,checked}}
   disabled={disabled} onPress={onPress}
   style={{minHeight:48,minWidth:48,maxWidth:'100%',justifyContent:'center',alignItems:'center',
    backgroundColor:disabled?c.disabled:primary?c.accent:danger?c.paper:c.tint,
    borderWidth:1,borderColor:danger&&!disabled?c.danger:'transparent',borderRadius:radius.md,
    paddingHorizontal:space.md,paddingVertical:space.sm}}>
   <Text style={[type.label,{color,textAlign:'center',fontWeight:'700'}]}>{label}</Text>
 </TouchableOpacity>;
}

export default function FavoritePanel({favorites,route,disabled=false,run,onSelect,onUpdate,readState,writeState}){
 const theme=useUI(),styles=panelStyles(theme),{c}=theme;
 const [editing,setEditing]=useState(null),[days,setDays]=useState(DEFAULT_DAYS),[start,setStart]=useState('07:00'),[end,setEnd]=useState('09:00');
 const selected=editing?findRoute(stations,editing.from,editing.to):route;
 function reset(){setEditing(null);setDays([...DEFAULT_DAYS]);setStart('07:00');setEnd('09:00');}
 function edit(favorite){
  let schedule;
  try{schedule=normalizeSchedule(favorite.schedule);}
  catch(_){schedule={days:[...DEFAULT_DAYS],start:'07:00',end:'09:00'};Alert.alert('시간 조건 확인','저장된 시간 조건을 읽을 수 없어 기본값을 표시합니다. 확인 후 저장해 주세요.');}
  setEditing({id:favorite.id,from:favorite.from,to:favorite.to});
  setDays([...schedule.days]);setStart(schedule.start);setEnd(schedule.end);
 }
 async function save(){return run(async()=>{
  if(!selected)throw Error('서로 다른 출발역과 도착역을 먼저 선택하세요.');
  await saveFavoriteDraft({readState,writeState,createId:()=>Crypto.randomUUID()},
   {from:selected.from.id,to:selected.to.id,schedule:{days,start,end}},editing?.id??null);
  reset();
 });}
 async function remove(id){return run(async()=>{
  await onUpdate(s=>({...s,favorites:s.favorites.filter(f=>f.id!==id)}));
  if(editing?.id===id)reset();
 });}
 function confirmRemove(favorite){
  Alert.alert('즐겨찾기 삭제',routeName(favorite)+' 경로와 저장된 감지 조건을 삭제할까요?',[
   {text:'취소',style:'cancel'},
   {text:'삭제',style:'destructive',onPress:()=>remove(favorite.id)}
  ]);
 }
 const full=!editing&&favorites.length>=5;
 return <>
  <Text accessibilityRole="header" style={styles.heading}>2. 출퇴근 즐겨찾기 ({favorites.length}/5)</Text>
  <View style={styles.card}>
   <Text style={styles.bold}>{editing?'출퇴근 조건 수정':'새 즐겨찾기 조건'}</Text>
   <Text accessibilityLiveRegion="polite" style={styles.body}>{selected?selected.from.name+' → '+selected.to.name:'위에서 출발역과 도착역을 선택하세요.'}</Text>
   <Text style={styles.help}>{editing?'저장 전에는 기존 감지 조건이 유지됩니다.':'기본값은 월~금 07:00–09:00입니다.'}</Text>
   <Text style={styles.label}>감지 요일{days.length?' · '+WEEKDAYS.filter(d=>days.includes(d.day)).map(d=>d.name).join(' '):''}</Text>
   <View style={styles.row}>{WEEKDAYS.map(({day,name})=>{
    const checked=days.includes(day);
    return <TouchableOpacity key={day} accessibilityRole="checkbox" accessibilityLabel={name+'요일'}
      accessibilityState={{checked,disabled}} disabled={disabled}
      onPress={()=>setDays(previous=>previous.includes(day)?previous.filter(value=>value!==day):[...previous,day])}
      style={[styles.day,checked&&styles.selectedDay,disabled&&styles.disabled]}>
      <Text style={[styles.label,{color:disabled?c.disabledText:checked?c.paper:c.ink}]}>{name}</Text>
    </TouchableOpacity>;
   })}</View>
   {!days.length&&<Text accessibilityLiveRegion="polite" style={styles.warning}>요일을 하나 이상 선택하세요.</Text>}
   <Text style={styles.label}>감지 시간 · 기기 현지 시간</Text>
   <View style={styles.row}>
    {[['시작',start,setStart,'07:00'],['종료',end,setEnd,'09:00']].map(([label,value,change,placeholder])=>
     <View key={label} style={styles.field}>
      <Text style={styles.help}>{label}</Text>
      <TextInput accessibilityLabel={'출퇴근 '+label+' 시간'} accessibilityState={{disabled}} style={[styles.input,disabled&&styles.disabled,disabled&&styles.disabledText]}
       editable={!disabled} value={value} onChangeText={change} maxLength={5} placeholder={placeholder} placeholderTextColor={c.sub}/>
     </View>)}
   </View>
   <Text style={styles.help}>종료 시각이 시작보다 빠르면 다음 날까지 감지합니다. 일요일 23:00–01:00이면 월요일 새벽까지입니다. 종료 시각은 포함하지 않습니다.</Text>
   {full&&<Text style={styles.warning}>즐겨찾기는 5개까지 저장할 수 있습니다. 기존 경로를 수정하거나 삭제하세요.</Text>}
   <Button primary label={editing?'조건 수정 저장':'선택 경로 즐겨찾기에 추가'} disabled={disabled||!selected||!days.length||full} onPress={save}/>
   {editing&&<Button label="수정 취소" disabled={disabled} onPress={reset}/>}
  </View>
  {favorites.map(f=><View key={f.id} style={styles.card}>
   <Text style={styles.bold}>{routeName(f)}</Text>
   <Text style={styles.body}>{formatSchedule(f.schedule)} · {f.enabled?'자동 감지 사용':'자동 감지 꺼짐'}</Text>
   <View style={styles.row}>
    <Button label="선택" route={routeName(f)} disabled={disabled} onPress={()=>onSelect(f)}/>
    <Button label="요일·시간 수정" route={routeName(f)} disabled={disabled} onPress={()=>edit(f)}/>
    <Button label={f.enabled?'자동 끄기':'자동 켜기'} route={routeName(f)} checked={!!f.enabled} disabled={disabled}
     onPress={()=>run(()=>onUpdate(s=>({...s,favorites:s.favorites.map(x=>x.id===f.id?{...x,enabled:!x.enabled}:x)})))}/>
    <Button label="삭제" danger route={routeName(f)} disabled={disabled} onPress={()=>confirmRemove(f)}/>
   </View>
  </View>)}
 </>;
}

function panelStyles({c,type,space,radius}){
 return StyleSheet.create({
  heading:{...type.section,color:c.ink,marginTop:space.xl,marginBottom:space.md},
  card:{backgroundColor:c.paper,borderRadius:radius.lg,padding:space.lg,marginBottom:space.md,gap:space.sm},
  bold:{...type.heading,color:c.ink},label:{...type.label,color:c.ink,fontWeight:'700'},
  body:{...type.body,color:c.ink},help:{...type.small,color:c.sub},warning:{...type.small,color:c.warning},
  row:{flexDirection:'row',alignItems:'center',gap:space.sm,flexWrap:'wrap'},
  day:{minWidth:48,minHeight:48,justifyContent:'center',alignItems:'center',borderRadius:radius.md,
   padding:space.sm,borderWidth:1,borderColor:c.outline,backgroundColor:c.paper},
  selectedDay:{backgroundColor:c.accent,borderColor:c.accent},
  field:{flexGrow:1,flexBasis:100,gap:space.xs},
  input:{...type.body,minHeight:48,minWidth:48,color:c.ink,paddingHorizontal:space.md,paddingVertical:space.sm,
   backgroundColor:c.paper,borderColor:c.outline,borderWidth:1,borderRadius:radius.md,fontVariant:['tabular-nums']},
  disabled:{backgroundColor:c.disabled,borderColor:c.disabledText},disabledText:{color:c.disabledText}
 });
}
