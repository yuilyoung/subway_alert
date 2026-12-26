package com.subwayalert.server.live;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import java.net.URI;
import java.nio.ByteBuffer;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.*;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.Flow;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;

/** Seoul Open Data API reader. This is not a passenger train-identification or alert service. */
public final class SeoulTrainProvider {
  private static final int MAX_RESPONSE_BYTES = 2_000_000;
  private static final int DAILY_LIVE_PAGES = 1000;
  private static final String HOST="swopenapi.seoul.go.kr";
  private static final DateTimeFormatter DATE=DateTimeFormatter.ofPattern("uuuu-MM-dd HH:mm:ss").withResolverStyle(java.time.format.ResolverStyle.STRICT);
  private static final ZoneId SEOUL=ZoneId.of("Asia/Seoul");
  @FunctionalInterface interface Transport { String get(URI uri) throws Exception; }
  public record Train(String lineId, String station, String trainId, String direction, String state, Instant observedAt, boolean express, boolean fresh) { }
  public record Page(int total,List<Train> trains) { }
  /** A single snapshot for browsing and monitoring. Never fall back to a superseded departure. */
  public record Result(String mode,List<Train> trains,String warning,Long checkedAtMs) {
    public Result(String mode,List<Train> trains,String warning){this(mode,trains,warning,null);}
    public Result {
      if(trains!=null){
        record Identity(String line,String number) {}
        var latest=new LinkedHashMap<Identity,Train>();
        var conflicts=new HashSet<Identity>();
        for(Train row:trains){
          if(row==null || row.observedAt()==null)continue;
          var id=new Identity(row.lineId(),row.trainId());
          Train previous=latest.get(id);
          if(previous==null || row.observedAt().isAfter(previous.observedAt())){
            latest.put(id,row);
            conflicts.remove(id);
          }else if(row.observedAt().equals(previous.observedAt()) && !row.equals(previous)){
            conflicts.add(id);
          }
        }
        if(!conflicts.isEmpty()){
          conflicts.forEach(latest::remove);
          warning=(warning==null?"":warning+" ")+"같은 시각의 관측이 충돌한 열차는 제외했습니다.";
        }
        trains=List.copyOf(latest.values());
      }
    }
  }
  public static final class ProviderException extends RuntimeException {
    public ProviderException(String message){super(message);}
  }
  static final class DailyLimit extends RuntimeException {
    final long retryAfter;
    DailyLimit(long retryAfter){this.retryAfter=retryAfter;}
  }
  private final String key;
  private final URI base;
  private final Transport transport;
  private final ObjectMapper mapper;
  private final Supplier<Instant> now;
  private LocalDate budgetDay;
  private int pagesUsed;

  SeoulTrainProvider(String key,URI base,Transport transport,ObjectMapper mapper,Supplier<Instant> now){
    this.key=key; this.base=base; this.transport=transport; this.mapper=mapper; this.now=now;
    endpoint(base,key,0,5); // fail before sending a credential
  }
  public static SeoulTrainProvider configured(ObjectMapper mapper){
    String configured=System.getenv("SEOUL_SUBWAY_KEY");
    String key=(configured==null || configured.isBlank())?"sample":configured.trim();
    return create(key,mapper);
  }
  /** Test monitoring must never spend a configured private credential's quota. */
  public static SeoulTrainProvider sample(ObjectMapper mapper){return create("sample",mapper);}
  static SeoulTrainProvider sample(ObjectMapper mapper,Transport transport,Supplier<Instant> now){
    return new SeoulTrainProvider("sample",URI.create("http://"+HOST),transport,mapper,now);
  }
  private static SeoulTrainProvider create(String key,ObjectMapper mapper){
    URI base=URI.create("sample".equals(key)?"http://"+HOST:"https://"+HOST);
    HttpClient http=HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).followRedirects(HttpClient.Redirect.NEVER).build();
    Transport transport=uri->{
      var request=HttpRequest.newBuilder(uri).timeout(Duration.ofSeconds(10)).GET().build();
      var pending=http.sendAsync(request, info -> new LimitedBody(MAX_RESPONSE_BYTES));
      try {
        var response=pending.get(10, TimeUnit.SECONDS);
        if(response.statusCode()!=200) throw new ProviderException("Upstream unavailable");
        return response.body();
      } finally {
        if(!pending.isDone()) pending.cancel(true);
      }
    };
    return new SeoulTrainProvider(key,base,transport,mapper,Instant::now);
  }
  /** Count actual bytes as they arrive, including responses with no Content-Length. */
  static final class LimitedBody implements HttpResponse.BodySubscriber<String> {
    private final HttpResponse.BodySubscriber<String> delegate =
        HttpResponse.BodySubscribers.ofString(StandardCharsets.UTF_8);
    private Flow.Subscription subscription;
    private long remaining;

    LimitedBody(int limit) { remaining=limit; }
    public CompletionStage<String> getBody() { return delegate.getBody(); }
    public void onSubscribe(Flow.Subscription subscription) {
      this.subscription=subscription;
      delegate.onSubscribe(subscription);
    }
    public void onNext(List<ByteBuffer> buffers) {
      for (ByteBuffer buffer : buffers) {
        remaining-=buffer.remaining();
        if (remaining<0) {
          subscription.cancel();
          delegate.onError(new ProviderException("Upstream response too large"));
          return;
        }
      }
      delegate.onNext(buffers);
    }
    public void onError(Throwable error) { delegate.onError(error); }
    public void onComplete() { delegate.onComplete(); }
  }
  static URI endpoint(URI base,String key,int from,int to){
    if(base==null || !HOST.equalsIgnoreCase(base.getHost()) || base.getRawUserInfo()!=null || base.getPort()!=-1 || base.getRawQuery()!=null || base.getRawFragment()!=null || !(base.getRawPath()==null || base.getRawPath().isEmpty() || base.getRawPath().equals("/")) || key==null || !key.matches("[A-Za-z0-9_-]{1,128}") || from<0 || to<from) throw new IllegalArgumentException("Invalid provider configuration");
    boolean https="https".equalsIgnoreCase(base.getScheme());
    if(!https && !("http".equalsIgnoreCase(base.getScheme()) && "sample".equals(key))) throw new IllegalArgumentException("HTTPS required for credentials");
    return URI.create(base.getScheme().toLowerCase()+"://"+HOST+"/api/subway/"+key+"/json/realtimePosition/"+from+"/"+to+"/"+URLEncoder.encode("2호선",StandardCharsets.UTF_8));
  }
  /** Shared by all callers of the singleton controller. A failed attempt still costs a page. */
  private synchronized void reserveLivePage(){
    Instant instant=now.get();
    LocalDate today=instant.atZone(SEOUL).toLocalDate();
    if(budgetDay==null || today.isAfter(budgetDay)){
      budgetDay=today;
      pagesUsed=0;
    }
    // A backwards clock adjustment must not spend a new day's balance on yesterday.
    if(today.isBefore(budgetDay) || pagesUsed>=DAILY_LIVE_PAGES){
      LocalDate next=pagesUsed>=DAILY_LIVE_PAGES ? budgetDay.plusDays(1) : budgetDay;
      Instant reset=next.atStartOfDay(SEOUL).toInstant();
      throw new DailyLimit(Duration.between(instant,reset).plusNanos(999_999_999).getSeconds());
    }
    pagesUsed++;
  }

  public Result fetch(String line){
    if(!"2".equals(line))throw new IllegalArgumentException("Only line 2 is supported");
    boolean sample="sample".equals(key);
    int start=sample?0:1, pageSize=sample?5:1000;
    List<Train> trains=new ArrayList<>();
    boolean truncated=false;
    try {
      do {
        URI url=endpoint(base,key,start,sample?5:start+pageSize-1);
        if(!sample)reserveLivePage();
        Page page=parse(transport.get(url),mapper,now.get());
        if(page.trains().size()>pageSize) throw new ProviderException("Unexpected Seoul API page size");
        trains.addAll(page.trains());
        if(sample || page.trains().isEmpty() || start+pageSize-1>=page.total()) break;
        start+=pageSize;
        if(start>5000){truncated=true;break;}
      } while(true);
    } catch (InterruptedException e) {
      Thread.currentThread().interrupt();
      throw new ProviderException("Seoul API request interrupted");
    } catch (ProviderException | DailyLimit e) { throw e; }
      catch (Exception e) { throw new ProviderException("Seoul API request failed or timed out"); }
    String warning=sample?"공개 샘플키: 최대 5건만 반환되며 탑승 열차나 알림을 확인할 수 없습니다.":"수신 시각은 서울 시간으로 추정합니다. 탑승 여부와 실시간 정확도는 검증되지 않았습니다.";
    if(truncated) warning+=" 5000건으로 결과가 제한되었습니다.";
    // Earlier pages can age out while later ones load. Never upgrade a rejected observation.
    Instant checkedAt=now.get();
    Instant cutoff=checkedAt.minusSeconds(60);
    trains.replaceAll(t->t.fresh() && t.observedAt().isBefore(cutoff)
        ? new Train(t.lineId(),t.station(),t.trainId(),t.direction(),t.state(),t.observedAt(),t.express(),false)
        : t);
    return new Result(sample?"SAMPLE":"LIVE",trains,warning,checkedAt.toEpochMilli());
  }
  static Page parse(String json,ObjectMapper mapper,Instant now){
    try {
      JsonNode root=mapper.readTree(json), error=root.path("errorMessage");
      String code=error.path("code").asText();
      if("INFO-200".equals(code)) return new Page(0,List.of());
      if(!"INFO-000".equals(code))throw new ProviderException("Seoul API returned an error");
      int total=error.path("total").asInt(-1);
      JsonNode rows=root.path("realtimePositionList");
      if(total<0 || !rows.isArray())throw new ProviderException("Invalid Seoul API response");
      List<Train> trains=new ArrayList<>();
      for(JsonNode row:rows){
        if(!"1002".equals(row.path("subwayId").asText()))throw new ProviderException("Unexpected line in Seoul response");
        JsonNode number=row.path("trainNo");
        if(!row.path("statnNm").isTextual() || !(number.isTextual() || number.isIntegralNumber()))
          throw new ProviderException("Invalid train identity");
        String station=row.path("statnNm").textValue(), trainId=number.asText();
        if(station.isBlank() || trainId.isBlank())throw new ProviderException("Invalid train identity");
        String direction=switch(row.path("updnLine").asText()){case "0"->"INNER";case "1"->"OUTER";default->throw new ProviderException("Unknown direction");};
        String state=switch(row.path("trainSttus").asText()){case "0"->"ENTERING";case "1"->"ARRIVED";case "2"->"DEPARTED";case "3"->"PREVIOUS_DEPARTED";default->throw new ProviderException("Unknown train state");};
        String express=row.path("directAt").asText();
        if(!express.equals("0") && !express.equals("1") && !express.equals("7"))throw new ProviderException("Unknown express status");
        Instant observed=LocalDateTime.parse(row.path("recptnDt").asText(),DATE).atZone(SEOUL).toInstant();
        boolean fresh=!observed.isBefore(now.minusSeconds(60)) && !observed.isAfter(now.plusSeconds(5));
        trains.add(new Train("2",station,trainId,direction,state,observed,!express.equals("0"),fresh));
      }
      return new Page(total,List.copyOf(trains));
    }catch(ProviderException e){throw e;}catch(Exception e){throw new ProviderException("Invalid Seoul API response");}
  }
}
