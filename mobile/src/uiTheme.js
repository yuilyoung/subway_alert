// Semantic roles keep the green Line 2 rail independent from action and status.
const palettes={
 light:{
  bg:'#F2F6F8', paper:'#FFFFFF', ink:'#142F40', sub:'#405D6D', muted:'#536A79',
  accent:'#11568A', soft:'#EDF4FB', tint:'#DFF1FF', edge:'#D3E1E8', outline:'#687F8C',
  disabled:'#E1E8ED',disabledText:'#506572',warning:'#81430E',warningSurface:'#FFF2D9',
  danger:'#A4293C', rail:'#00744A', lineTint:'#D7F7E7', lineInk:'#005536',
  header:'#073D43', onHeader:'#FFFFFF', headerSub:'#C2F8E1'
 },
 dark:{
  bg:'#0B161F', paper:'#122933', ink:'#F1FAFF', sub:'#C1D6E2', muted:'#A9C3D2',
  accent:'#93CCFF', soft:'#19394A', tint:'#19425D', edge:'#335462', outline:'#8EACBB',
  disabled:'#2B424F',disabledText:'#B6CBD4',warning:'#FFD090',warningSurface:'#423120',
  danger:'#FFADB6',rail:'#51DF9E',lineTint:'#144638',lineInk:'#A8FAD2',
  header:'#114749', onHeader:'#FFFFFF', headerSub:'#CCF9DF'
 }
};
const type={
 title:{fontSize:28,lineHeight:36,fontWeight:'800',letterSpacing:-0.5},
 section:{fontSize:20,lineHeight:28,fontWeight:'700'},
 heading:{fontSize:17,lineHeight:24,fontWeight:'700'},
 body:{fontSize:16,lineHeight:24},
 label:{fontSize:15,lineHeight:22,fontWeight:'600'},
 small:{fontSize:14,lineHeight:21},
 caption:{fontSize:13,lineHeight:19},
};
const space={xs:4,sm:8,md:12,lg:16,xl:24,xxl:32};
const radius={sm:8,md:12,lg:16,xl:22,pill:999};
module.exports={palettes,type,space,radius};
