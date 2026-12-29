import React,{useEffect,useMemo,useRef,useState} from 'react';
import {AccessibilityInfo,Animated,Keyboard,Platform,StyleSheet,Text,TextInput,TouchableOpacity,View} from 'react-native';
const {LINE_STATIONS,STATION_LINE_SOURCE,lineObservations}=require('./lineObservations');
const {getStationFacts}=require('./stationFacts');
const {transferOptions,findTransfer}=require('./transferGuide');
const {fareGuide}=require('./fareGuide');
const {seoulStamp,windowOf,shiftStation,describe,identity}=require('./boardState');

const {useUI,type,space,radius}=require('../UIProvider');

// A parent ScrollView measures these native views. A standalone web preview
// instead scrolls its own nearest scroll container, without a fixed offset.
function reveal(anchor,onReveal){
 if(onReveal)onReveal(anchor);
 else anchor.current?.scrollIntoView?.({block:'start',behavior:'auto'});
}
function useInputAnchor(onReveal){
 const anchor=useRef(null);
 const focused=useRef(false);
 const show=React.useCallback(()=>{if(focused.current)reveal(anchor,onReveal);},[onReveal]);
 useEffect(()=>{
  const keyboard=Keyboard?.addListener?.('keyboardDidShow',show);
  return ()=>keyboard?.remove?.();
 },[show]);
 return {
  container:{ref:anchor,collapsable:false,onLayout:show},
  input:{onFocus:()=>{focused.current=true;show();},onBlur:()=>{focused.current=false;}},
 };
}
const routeNames={MAIN:'본선',SEONGSU:'성수지선',SINJEONG:'신정지선'};
const noTrains=[];
const firstId=LINE_STATIONS.find(s=>s.name==='선릉')?.id||LINE_STATIONS[0]?.id;
function Action({c,onPress,children,active=false,disabled=false,label}){
 return <TouchableOpacity accessibilityRole="button" accessibilityLabel={label||children}
  accessibilityState={{selected:active,disabled}} disabled={disabled} onPress={onPress}
  style={[b.action,{backgroundColor:disabled?c.disabled:active?c.accent:c.soft}]}>
   <Text style={[b.actionText,{color:disabled?c.disabledText:active?c.paper:c.ink}]}>{children}</Text>
 </TouchableOpacity>;
}
function Label({c,children,strong=false,warn=false}){
 return <Text style={[strong?b.heading:b.small,{color:warn?c.warning:strong?c.ink:c.sub}]}>{children}</Text>;
}

// A static, hand-built train. The rails show the line, never an inferred journey.
export function LittleTrain(){
 return <View accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={b.cab}>
  <View style={b.roof}/><View style={b.shell}>
   <View style={b.sign}><View style={b.led}/><View style={b.led}/><View style={b.led}/></View>
   <View style={b.glass}>
    <View style={b.eye}/><View style={b.smile}/><View style={b.eye}/>
   </View>
   <View style={b.bumper}><View style={b.lamp}/><View style={b.plate}/><View style={b.lamp}/></View>
  </View>
  <View style={b.wheels}><View style={b.wheel}/><View style={b.wheel}/></View>
 </View>;
}
// A short acknowledgement for a newer observation, never a moving position.
// Stay still on first paint, unknown motion preferences, web or static hosts.
function BoardTrain({mode,latest}){
 const previous=useRef({mode,latest});
 const [motion,setMotion]=useState(false);
 const [opacity]=useState(()=>Platform?.OS!=='web'&&Animated?.View&&Animated?.Value&&Animated?.timing&&AccessibilityInfo?.isReduceMotionEnabled?new Animated.Value(1):null);
 useEffect(()=>{
  if(!opacity)return;
  let pending=true;
  AccessibilityInfo.isReduceMotionEnabled().then(reduced=>{if(pending)setMotion(reduced===false);}).catch(()=>{});
  const listener=AccessibilityInfo.addEventListener?.('reduceMotionChanged',reduced=>{pending=false;setMotion(reduced===false);});
  return ()=>{pending=false;listener?.remove?.();};
 },[opacity]);
 useEffect(()=>{
  const prior=previous.current;
  if(prior.mode!==mode||latest>prior.latest)previous.current={mode,latest};
  if(!motion||prior.mode!==mode||!prior.latest||latest<=prior.latest)return;
  opacity.setValue(0.65);
  const fade=Animated.timing(opacity,{toValue:1,duration:150,useNativeDriver:true});
  fade.start();
  return ()=>{fade.stop();opacity.setValue(1);};
 },[mode,latest,motion,opacity]);
 return opacity?<Animated.View style={{opacity}}><LittleTrain/></Animated.View>:<LittleTrain/>;
}
function TrainMarker({muted}){
 return <View accessible={false} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden
   style={[b.marker,{backgroundColor:muted?'#D6E0DD':'#BDFBD4'}]}>
  <View style={b.miniScreen}><View style={b.pupil}/><View style={b.pupil}/></View>
  <View style={[b.miniStripe,muted&&{backgroundColor:'#607570'}]}/>
 </View>;
}
function Sources({c,rows}){
 return rows.filter(Boolean).map((source,i)=><View style={b.block} key={i}>
  <Label c={c}>{source.title} · 자료 기준 {source.asOf||'미확인'} · 확인 {source.checkedAt||'미확인'}</Label>
  <Text selectable style={[b.small,{color:c.accent}]}>{source.url}</Text>
 </View>);
}
function CityHallTransfer({station,options,c,choice,setChoice}){
 const picked=findTransfer(station,choice);
 return <View style={b.block}>
  <Label c={c} strong>시청역 빠른 환승</Label>
  <View style={b.wrap}>
   <Action c={c} active={choice?.fromCode===options.fromCode}
    onPress={()=>setChoice({fromCode:options.fromCode,toCode:options.toCode})}>1호선 → 2호선</Action>
   <Action c={c} active={choice?.fromCode===options.toCode}
    onPress={()=>setChoice({fromCode:options.toCode,toCode:options.fromCode})}>2호선 → 1호선</Action>
  </View>
  {!choice?<Label c={c}>타고 온 노선과 갈아탈 노선을 선택하세요.</Label>:
   choice.fromCode!==options.fromCode?<Label c={c} warn>2호선 → 1호선은 칸과 문 위치 미확인</Label>:<>
    <Label c={c}>타고 온 1호선 열차의 진행 방향</Label>
    <View style={b.wrap}>
     {options.arrivals.map(name=><Action c={c} key={name} active={choice.arrivalTowards===name}
      onPress={()=>setChoice({...choice,arrivalTowards:name,departTowards:null})}>{name+' 방면'}</Action>)}
    </View>
    {!!choice.arrivalTowards&&<>
     <Label c={c}>갈아탈 2호선 열차의 진행 방향</Label>
     <View style={b.wrap}>
      {options.departures.map(name=><Action c={c} key={name} active={choice.departTowards===name}
       onPress={()=>setChoice({...choice,departTowards:name})}>{name+' 방면'}</Action>)}
     </View>
    </>}
    {picked?<View accessibilityLiveRegion="polite" style={[b.entry,{backgroundColor:c.paper}]}>
     <Label c={c} strong>1호선 {picked.arrivalTowards} 방면 하차 · {picked.alight}</Label>
     <Label c={c} strong>2호선 {picked.departTowards} 방면 승차 · {picked.board}</Label>
     <Label c={c}>승차 위치는 환승 통로에서 가까운 문입니다. 서울교통공사 환승표 {picked.row}행 기준입니다.</Label>
    </View>:<Label c={c}>두 열차의 진행 방향을 모두 선택하면 칸과 문을 표시합니다.</Label>}
   </>}
  <Label c={c}>통로 이동 방향은 현장 표지판을 확인하세요.</Label>
 </View>;
}
function StationPanel({station,c,onClose,onReveal}){
 const [choice,setChoice]=useState(null);
 const panel=useRef(null),revealed=useRef(false);
 const fare=useInputAnchor(onReveal);
 // Only reveal a newly opened station. Changing tabs, font scale or input
 // must not scroll back up to the title while reading the details.
 function showPanel(){
  if(revealed.current)return;
  revealed.current=true;
  if(Platform?.OS==='web')panel.current?.focus?.({preventScroll:true});
  reveal(panel,onReveal);
 }
 useEffect(showPanel,[onReveal]);
 const [tab,setTab]=useState('facility');
 const [kind,setKind]=useState('reentry');
 const [minutes,setMinutes]=useState('');
 const [showSources,setShowSources]=useState(false);
 const facts=getStationFacts(station);
 const options=transferOptions(station);
 const validMinutes=/^[0-9]{0,3}$/.test(minutes);
 const guide=fareGuide({kind,stationId:station.id,route:station.route,line:'2호선',elapsedMinutes:!validMinutes||minutes===''?undefined:Number(minutes)});
 return <View ref={panel} collapsable={false} onLayout={showPanel} tabIndex={Platform?.OS==='web'?-1:undefined}
  style={[b.details,{backgroundColor:c.tint}]}>
  <View style={b.wrap}>
   <Text accessibilityRole="header" style={[b.heading,{color:c.ink,flexGrow:1}]}>{station.name}역 안내</Text>
   <Action c={c} onPress={onClose} label="역 상세 닫기">닫기</Action>
  </View>
  <Label c={c}>{facts?.operator||'운영기관 미확인'} · 2호선 {routeNames[station.route]} · 노선도 번호 {station.id}</Label>
  <Label c={c}>{facts?.stationCode?'시설 자료 역 코드 '+facts.stationCode:facts?'시설 자료에 외부역 코드 없음':'시설 자료 미확인'}</Label>
  <View style={b.wrap}>
   <Action c={c} active={tab==='facility'} onPress={()=>setTab('facility')}>시설·환승</Action>
   <Action c={c} active={tab==='fare'} onPress={()=>setTab('fare')}>요금 안내</Action>
  </View>
  {tab==='facility'?<>
   <Label c={c} strong>화장실</Label>
   {facts?.restrooms?.length?facts.restrooms.map((r,i)=><View key={i} style={[b.entry,{backgroundColor:c.paper}]}>
    <Label c={c} strong>{r.gate||'개찰구 안팎 미확인'}</Label>
    <Label c={c}>{r.location||'세부 위치 미확인'}</Label>
    <Label c={c}>화장실 인근 출구 · {r.nearestExit||'미확인'}</Label>
   </View>):<Label c={c}>위치와 개찰구 안팎을 확인하지 못했습니다.</Label>}
   <Label c={c}>개찰구 방향과 전체 출구 위치는 미확인입니다.</Label>
   <Label c={c} strong>갈아타기</Label>
   <Label c={c}>{station.transfers.length?'노선도상 연결 · '+station.transfers.join(' · '):'확인된 연결 노선 없음'}</Label>
   {options?<CityHallTransfer station={station} options={options} c={c} choice={choice} setChoice={setChoice}/>:facts?.fastTransfers?.length?facts.fastTransfers.map((r,i)=>
    <Label key={i} c={c}>{r.direction} → {r.toLine} · {r.position}</Label>):
    <Label c={c}>빠른 환승 칸·문과 통로 방향 미확인</Label>}
   <Label c={c}>운행 시간과 통로 개방 여부는 역 안내를 확인하세요.</Label>
   <Action c={c} onPress={()=>setShowSources(!showSources)}>{showSources?'출처 접기':'자료 출처·확인일'}</Action>
   {showSources&&<Sources c={c} rows={[STATION_LINE_SOURCE,...(facts?.sources||[]),options?.source]}/>}
  </>:<>
   <View style={b.wrap}>
    <Action c={c} active={kind==='reentry'} onPress={()=>setKind('reentry')}>같은 역 재승차</Action>
    <Action c={c} active={kind==='transfer'} onPress={()=>setKind('transfer')}>버스 환승</Action>
   </View>
   <Label c={c} strong>{guide.title}</Label>
   <View {...fare.container} style={b.block}>
    <Label c={c}>하차 태그 후 경과 시간 (분)</Label>
    <TextInput {...fare.input} accessibilityLabel="하차 태그 후 경과 시간, 분" keyboardType="number-pad" maxLength={12}
     value={minutes} onChangeText={setMinutes}
     placeholder="하차 태그 후 몇 분 지났나요?" placeholderTextColor={c.sub}
     style={[b.input,{color:c.ink,borderColor:c.outline,backgroundColor:c.paper}]}/>
   </View>
   <Text accessibilityLiveRegion="polite" style={[b.body,{color:c.ink}]}>{validMinutes?guide.message:'0부터 999까지의 정수로 입력하세요.'}</Text>
   {guide.rules.map((rule,i)=><Label key={i} c={c}>· {rule}</Label>)}
   <Label c={c} warn>교통카드의 실제 기록을 읽지 않습니다. 추가 운임이 생길 수 있습니다.</Label>
   <Sources c={c} rows={[{title:'운임 안내',asOf:guide.effectiveOn,url:guide.sourceUrl,checkedAt:guide.checkedOn},guide.cardSource]}/>
  </>}
 </View>;
}
function Observation({c,row,history,now,focused,onPick}){
 const info=describe(row,now,history);
 const t=row.train;
 return <TouchableOpacity disabled={history} accessibilityRole="button"
  accessibilityState={{disabled:history,selected:focused}} onPress={()=>onPick(t)}
  style={[b.observation,{borderColor:focused?c.accent:c.edge,backgroundColor:focused?c.tint:c.paper}]}>
  <Text style={[b.strong,{color:c.ink}]}>{focused?(info.valid?'관심 · ':'선택 · '):''}{info.way} {t.trainId}편 · {info.state}</Text>
  <Label c={c} warn={!info.valid}>{info.label}{info.stamp==='시각 미확인'?'':' · '+info.stamp+' 서울'}</Label>
  {!!info.next&&<Label c={c}>본선 기준 다음 역 · {info.next}</Label>}
 </TouchableOpacity>;
}
function StationRow({c,station,first,last,panel,panelRevision,onPress,now,history,onPick,highlight,onReveal}){
 const [limit,setLimit]=useState(3);
 const displayed=station.observations.slice(0,limit);
 const pin=station.observations.find(o=>o.train===highlight);
 if(pin&&!displayed.includes(pin))displayed.unshift(pin);
 return <View>
  <View style={b.row}>
   <View accessible={false} style={b.track}>
    <View style={[b.line,{top:first?31:0,bottom:last?undefined:0,height:last?31:undefined,backgroundColor:c.rail}]}/>
    {displayed.length?<TrainMarker muted={history||!displayed.some(row=>row.freshness==='fresh')}/>:
    <View style={[b.dot,{borderColor:c.rail,backgroundColor:panel?c.rail:c.paper}]}>
     {station.transfers.length>0&&<View style={[b.inner,{backgroundColor:panel?c.paper:c.rail}]}/>}
    </View>}
   </View>
   <View style={b.stretch}>
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={station.name+'역 '+station.id+' 상세 · '+(station.transfers.join(', ')||'연결 노선 정보 없음')}
      accessibilityState={{expanded:panel}} onPress={onPress} style={[b.stop,panel&&{backgroundColor:c.tint}]}>
     <View style={b.stretch}>
      <View style={b.wrap}><Text style={[b.code,{color:c.lineInk,backgroundColor:c.lineTint}]}>{station.id}</Text>
       <Text style={[b.station,{color:c.ink}]}>{station.name}</Text></View>
      {!!station.transfers.length&&<Text style={[b.small,{color:c.sub}]}>환승 · {station.transfers.join(' · ')}</Text>}
     </View>
     <Text accessible={false} style={[b.arrow,{color:c.accent}]}>{panel?'−':'＋'}</Text>
    </TouchableOpacity>
    {displayed.map((row,i)=><Observation key={i} c={c} row={row} now={now}
      history={history} focused={highlight===row.train} onPick={onPick}/>)}
    {station.observations.length>displayed.length&&<Action c={c} onPress={()=>setLimit(limit+5)}>{'열차 더 보기 · '+(station.observations.length-displayed.length)}</Action>}
   </View>
  </View>
  {panel&&<StationPanel key={panelRevision} station={station} c={c} onClose={onPress} onReveal={onReveal}/>}
 </View>;
}

export default function LineBoard({snapshot,history=false,now,loading,error,canRefresh,onRefresh,onPick,selected,initialStation,onReveal}){
 const {c}=useUI();
 const search=useInputAnchor(onReveal);
 const searchInput=useRef(null);
 const [query,setQuery]=useState(''),[center,setCenter]=useState(firstId);
 const [expanded,setExpanded]=useState(null),[reverse,setReverse]=useState(false);
 const [focus,setFocus]=useState(null);
 const [shown,setShown]=useState(6);
 const trains=snapshot?.trains||noTrains;
 const mode=snapshot?.mode;
 const map=useMemo(()=>lineObservations(trains,now),[trains,now]);
 const latest=useMemo(()=>{
  let stamp=0;
  if(!history)for(const station of map.stations)for(const row of station.observations){
   if(row.freshness==='fresh')stamp=Math.max(stamp,Date.parse(row.train.observedAt));
  }
  return stamp;
 },[map,history]);
 const searching=query.trim()!=='';
 const found=useMemo(()=>searching?lineObservations(trains,now,query.trim()).stations:[],[trains,now,query,searching]);
 const current=map.stations.find(s=>s.id===center)||map.stations[0];
 const route=map.stations.filter(s=>s.route===current.route);
 const main=current.route==='MAIN';
 const visible=windowOf(route,current.id,main&&reverse);
 const matchesFocus=o=>o.freshness==='fresh'&&identity(mode,o.train)===focus.key&&Date.parse(o.train.observedAt)>=focus.time;
 const chosen=!history&&focus&&map.stations.find(s=>s.route===focus.route&&s.observations.some(matchesFocus));
 // A direct tap may select an ambiguous row for inspection. Only fresh,
 // unambiguous observations can carry an interest pin through a refresh.
 const highlight=!history&&(selected||chosen&&chosen.observations.find(matchesFocus)?.train);
 function openResult(id){
  search.input.onBlur();
  searchInput.current?.blur?.();
  Keyboard?.dismiss?.();
  go(id,true);
 }
 function go(id,open=false){setCenter(id);setExpanded(open?id:null);setQuery('');}
 // Each route shortcut explicitly requests facilities, even for the same
 // open stop. Reopen just its details without resetting the train board.
 const [panelRevision,reopenPanel]=React.useReducer(n=>n+1,0);
 useEffect(()=>{if(initialStation?.id){reopenPanel();go(initialStation.id,true);}},[initialStation]);
 useEffect(()=>{if(!snapshot)setFocus(null);},[snapshot]);
 useEffect(()=>{
  if(!selected)return;
  const s=map.stations.find(item=>item.observations.some(o=>o.train===selected));
  if(s){
   const row=s.observations.find(o=>o.train===selected);
   setFocus(row.freshness==='fresh'?{key:identity(mode,selected),route:s.route,time:Date.parse(selected.observedAt)}:null);
   go(s.id);
  }else setFocus(null);
 },[selected,mode]);
 useEffect(()=>{
  if(snapshot&&!history&&!focus){
   const observed=map.stations.find(s=>s.observations.length);
   if(observed&&!expanded&&!searching)setCenter(observed.id);
  }
 },[snapshot]);
 function page(step){const s=shiftStation(route,current.id,main&&reverse,step);if(s)go(s.id);}
 const source=mode==='SAMPLE'?'서울시 공개 샘플':mode==='LIVE'?'서울시 실시간 조회':'역 정보';
 return <View style={[b.board,{backgroundColor:c.paper,borderColor:c.edge,borderRadius:radius.xl,marginVertical:space.md}]} testID="line-board">
  <View style={[b.hero,{backgroundColor:c.header}]}>
   <View style={b.wrap}>
    <View style={b.stretch}>
     <Text style={[b.lineLabel,{color:c.headerSub}]}>서울 지하철  /  02</Text>
     <View accessible accessibilityRole="header" accessibilityLabel="2호선 노선도"
      style={{flexDirection:'row',flexWrap:'wrap',columnGap:space.sm,marginTop:space.xs}}>
      <Text style={[type.title,{color:c.onHeader}]}>2호선</Text>
      <Text style={[type.title,{color:c.onHeader}]}>노선도</Text>
     </View>
    </View>
    <BoardTrain mode={mode} latest={latest}/>
   </View>
   <Text style={[type.label,{color:c.onHeader}]}>{history?'이전 조회 · ':''}{source}{snapshot?'  ·  '+trains.length+'건':loading?'  ·  조회 중':error?'  ·  '+(canRefresh?'조회 실패':'연결 확인 필요'):'  ·  열차 조회 전'}</Text>
   {!!snapshot&&<Text style={[type.label,{color:c.onHeader}]}>수신 {seoulStamp(snapshot.receivedAt)} 서울</Text>}
  </View>
  <View style={{padding:space.md,gap:space.md}}>
   <Label c={c}>{!snapshot?(canRefresh||error?'역을 눌러 시설과 환승을 확인하세요.':'역을 눌러 시설과 환승을 확인하세요. 열차는 아래 서버 연결 후 조회할 수 있습니다.'):
    mode==='SAMPLE'?'공개 샘플은 실제 운행 정보가 아닙니다.':'서버 조회 시점의 자료입니다. 운행 중 지연될 수 있습니다.'}</Label>
   {canRefresh&&<Action c={c} onPress={onRefresh} disabled={loading} active>{loading?'열차 정보 조회 중…':'열차 정보 새로고침'}</Action>}
   {!!error&&<Text selectable accessibilityRole="alert" style={[type.label,{color:c.danger}]}>{history?'조회 실패 · ':''}{error}</Text>}
   {history&&<Label c={c} warn>마지막 관측만 표시 중 · 현재 위치와 다음 역은 확인할 수 없습니다.</Label>}
   {snapshot&&!trains.length&&!history&&<Label c={c}>응답에 열차가 없습니다. 역 정보는 계속 볼 수 있습니다.</Label>}
   {!!snapshot&&<Label c={c}>관측 기준역을 표시합니다. 탑승·GPS 위치와 다를 수 있습니다. 관심 열차를 눌러도 알림은 켜지지 않습니다.</Label>}
   {focus&&(chosen?<Action c={c} onPress={()=>go(chosen.id)}>{'관심 열차 보기 · '+chosen.name+'역'}</Action>:
    <Label c={c} warn>관심 열차의 새 관측을 찾지 못했습니다.</Label>)}
   {map.unplaced.length>0&&<Label c={c} warn>{map.unplaced.length}건은 역 위치 미확인 · 노선도 배치 제외</Label>}
   <View {...search.container} style={b.block}>
    <Text style={[type.label,{color:c.ink}]}>역·열차 찾기</Text>
    <TextInput {...search.input} ref={searchInput} accessibilityLabel="노선도 역명, 역번호 또는 열차번호 검색"
     style={[b.input,{borderColor:c.outline,color:c.ink,backgroundColor:c.soft}]}
     value={query} maxLength={100} onChangeText={v=>{setQuery(v);setShown(6);}} placeholder="역명 · 역번호 · 열차번호" placeholderTextColor={c.sub}/>
   </View>
   {searching?<View style={b.block}>
    <View style={b.wrap}>
     <Text accessibilityLiveRegion="polite" style={[b.strong,{color:c.ink,flexGrow:1}]}>검색 결과 {found.length}개</Text>
     <Action c={c} onPress={()=>setQuery('')}>검색 지우기</Action>
    </View>
    {!found.length&&<Label c={c}>일치하는 역이 없습니다. 다른 이름이나 번호를 입력하세요.</Label>}
    {found.slice(0,shown).map(s=><Action key={s.id} c={c} onPress={()=>openResult(s.id)}>{s.name+' · '+s.id+' · '+routeNames[s.route]}</Action>)}
    {found.length>shown&&<Action c={c} onPress={()=>setShown(shown+6)}>검색 결과 더 보기</Action>}
   </View>:<>
    <View style={b.wrap}>
     {Object.entries(routeNames).map(([k,title])=><Action c={c} key={k} active={k===current.route}
      onPress={()=>{if(k!==current.route)go(k==='MAIN'?firstId:map.stations.find(s=>s.route===k).id);}}>{title}</Action>)}
    </View>
    {main?<View style={b.wrap}>
      <Action c={c} active={!reverse} onPress={()=>setReverse(false)}>내선 순서 ↓</Action>
      <Action c={c} active={reverse} onPress={()=>setReverse(true)}>외선 순서 ↓</Action>
     </View>:<Label c={c}>{current.route==='SEONGSU'?'성수':'신도림'}역 분기 · 역번호 순서</Label>}
    <Label c={c}>{main?'순환 본선 · ':''}{visible[0].name} → {visible[visible.length-1].name} · {route.length}역 중 {visible.length}역</Label>
    <View>{visible.map((s,i)=><StationRow key={s.id} station={s} c={c} first={!i} last={i===visible.length-1}
      panel={expanded===s.id} panelRevision={panelRevision} onPress={()=>setExpanded(expanded===s.id?null:s.id)}
      history={history} now={now} highlight={highlight} onPick={onPick} onReveal={onReveal}/>)}</View>
    {route.length>visible.length&&<View style={b.wrap}>
     <Action c={c} label="이전 구간으로 이동" onPress={()=>page(-4)}>↑ 이전 구간</Action>
     <Action c={c} label="다음 구간으로 이동" onPress={()=>page(4)}>↓ 다음 구간</Action>
    </View>}
    <Label c={c}>서울시 노선도 · {STATION_LINE_SOURCE.asOf} 공개 자료 · 역번호는 탐색용</Label>
   </>}
  </View>
 </View>;
}
const b=StyleSheet.create({
 board:{borderWidth:1,overflow:'hidden'},
 hero:{padding:space.lg,gap:space.xs},
 lineLabel:{...type.caption,fontWeight:'800',letterSpacing:1.2},
 block:{gap:space.sm},details:{padding:space.md,borderRadius:radius.lg,gap:space.md,marginVertical:space.sm},
 row:{flexDirection:'row',alignItems:'stretch'},wrap:{flexDirection:'row',flexWrap:'wrap',alignItems:'center',gap:space.sm},
 stretch:{flex:1,minWidth:0},small:{...type.small,flexShrink:1},body:type.body,
 strong:{...type.label,fontWeight:'700',flexShrink:1},heading:{...type.heading,flexShrink:1},
 station:{...type.section,flexShrink:1},code:{...type.small,fontWeight:'700',fontVariant:['tabular-nums'],paddingHorizontal:space.sm,paddingVertical:2,borderRadius:radius.sm},
 arrow:{fontSize:22,fontWeight:'600'},track:{width:26,alignItems:'center'},line:{position:'absolute',width:5,left:10},
 dot:{height:19,width:19,borderRadius:10,borderWidth:4,marginTop:22,alignItems:'center',justifyContent:'center'},
 inner:{width:5,height:5,borderRadius:3},stop:{minHeight:64,paddingHorizontal:space.sm,paddingVertical:space.md,borderRadius:radius.md,alignItems:'center',flexDirection:'row',gap:space.xs},
 input:{borderWidth:1,borderRadius:radius.md,paddingHorizontal:space.md,paddingVertical:space.md,minHeight:52,fontSize:type.body.fontSize},
 action:{borderRadius:radius.md,minWidth:48,minHeight:48,paddingHorizontal:space.md,paddingVertical:space.md,alignItems:'center',justifyContent:'center',flexGrow:1,flexShrink:1},
 actionText:{...type.label,fontWeight:'700',textAlign:'center',flexShrink:1},
 observation:{gap:space.xs,borderWidth:1,borderRadius:radius.md,minHeight:52,marginBottom:space.sm,padding:space.md},
 entry:{borderRadius:radius.md,padding:space.md,gap:space.xs},
 marker:{width:25,height:27,marginTop:18,borderWidth:2,borderRadius:8,borderColor:'#125348',alignItems:'center',justifyContent:'center',gap:3},
 miniScreen:{width:16,height:10,borderRadius:4,backgroundColor:'#143F3A',flexDirection:'row',alignItems:'center',justifyContent:'space-evenly'},
 pupil:{width:3,height:4,backgroundColor:'#FFFFFF',borderRadius:2},miniStripe:{width:12,height:3,backgroundColor:'#007954',borderRadius:1},
 cab:{width:64,height:69,alignItems:'center',justifyContent:'center'},
 roof:{width:32,height:6,backgroundColor:'#92DABE',borderTopLeftRadius:7,borderTopRightRadius:7},
 shell:{width:58,height:54,backgroundColor:'#BDFBD4',borderRadius:15,paddingHorizontal:5,alignItems:'center',justifyContent:'center',gap:4},
 sign:{flexDirection:'row',gap:3,backgroundColor:'#173D39',borderRadius:5,paddingHorizontal:5,paddingVertical:3},
 led:{backgroundColor:'#FFD966',width:4,height:3,borderRadius:2},glass:{width:46,height:20,backgroundColor:'#143F3A',borderRadius:8,flexDirection:'row',alignItems:'center',justifyContent:'center',gap:6},
 eye:{height:7,width:5,borderRadius:3,backgroundColor:'#FFFEF5'},
 smile:{width:9,height:6,borderWidth:2,borderTopWidth:0,borderColor:'#FFFEF5',borderBottomLeftRadius:8,borderBottomRightRadius:8,marginTop:4},
 bumper:{width:45,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},lamp:{width:9,height:6,backgroundColor:'#FFD966',borderRadius:4},
 plate:{width:14,height:4,backgroundColor:'#007954',borderRadius:2},wheels:{width:42,flexDirection:'row',justifyContent:'space-between'},
 wheel:{width:10,height:6,borderBottomLeftRadius:4,borderBottomRightRadius:4,backgroundColor:'#A9C7C0'}
});
