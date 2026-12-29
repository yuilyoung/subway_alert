package com.subwayalert.server.live;

import com.subwayalert.server.live.SeoulTrainProvider.Result;
import com.subwayalert.server.live.SeoulTrainProvider.Train;
import com.subwayalert.server.monitor.MonitorService;
import com.subwayalert.server.push.NotificationGateway;
import java.net.URI;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class SeoulObservationTest {
  private static final Instant BASE=Instant.parse("2026-12-25T15:00:00Z");
  private static String page(String train,String time){
    return """
      {"errorMessage":{"code":"INFO-000","total":1001},"realtimePositionList":[
       {"subwayId":"1002","statnNm":"선릉","trainNo":"%s","recptnDt":"2026-12-26 %s",
        "updnLine":"0","trainSttus":"2","directAt":"0"}]}
      """.formatted(train,time);
  }

  @Test void freshnessExpiresDuringPaginationButTheSixtySecondBoundaryIsInclusive(){
    for(int elapsed:List.of(60,61)){
      var now=new AtomicReference<>(BASE.plusSeconds(59));
      var provider=new SeoulTrainProvider("offline",URI.create("https://swopenapi.seoul.go.kr"),uri->{
        if(uri.getPath().contains("/1/1000/"))return page("0202","00:00:00");
        now.set(BASE.plusSeconds(elapsed));
        return page("202","00:01:00");
      },new ObjectMapper(),now::get);
      var trains=provider.fetch("2").trains();
      assertEquals(List.of("0202","202"),trains.stream().map(Train::trainId).toList());
      assertEquals(elapsed==60,trains.get(0).fresh());
      assertTrue(trains.get(1).fresh());
    }
  }

  @Test void responseIncludesTheServerClockAfterPagination(){
    var now=new AtomicReference<>(BASE.plusSeconds(58));
    var provider=new SeoulTrainProvider("offline",URI.create("https://swopenapi.seoul.go.kr"),uri->{
      if(uri.getPath().contains("/1/1000/"))return page("0202","00:00:00");
      now.set(BASE.plusSeconds(59));
      return page("202","00:00:58");
    },new ObjectMapper(),now::get);
    var body=new ObjectMapper().valueToTree(provider.fetch("2"));
    assertEquals(BASE.plusSeconds(59).toEpochMilli(),body.path("checkedAtMs").asLong(-1));
  }

  private static Train at(String station,String state,Instant stamp){
    return new Train("2",station,"0202","INNER",state,stamp,false,true);
  }

  @Test void neverSendsForSupersededOrAmbiguousDepartureRegardlessOfRowOrder(){
    var sends=new AtomicInteger();
    var service=new MonitorService(new NotificationGateway(){
      public boolean available(){return true;}
      public NotificationGateway.Result send(String t,String p,String d,String m,long ttlMillis){
        sends.incrementAndGet();return NotificationGateway.Result.ACCEPTED;
      }
    });
    var session=service.start(new MonitorService.StartRequest("2","0202","INNER","선릉","삼성","fake","TEST"));
    Instant stamp=session.expiresAt().minusSeconds(7200);
    var departed=at("선릉","DEPARTED",stamp);
    var arrival=at("삼성","ARRIVED",stamp.plusMillis(100));
    var tie=at("삼성","ARRIVED",stamp);
    for(var rows:List.of(List.of(departed,arrival),List.of(arrival,departed),
        List.of(departed,tie,departed),List.of(tie,departed))){
      service.poll(()->new Result("SAMPLE",rows,"sample"));
      assertEquals(0,sends.get());
      assertEquals("TRACKING",service.status(session.id(),session.sessionToken()).status());
    }
    var newerDeparture=at("선릉","DEPARTED",stamp.plusMillis(200));
    service.poll(()->new Result("SAMPLE",List.of(tie,departed,newerDeparture,newerDeparture),"sample"));
    assertEquals(1,sends.get());
    assertEquals("SAMPLE_MATCHED",service.status(session.id(),session.sessionToken()).status());
  }

  @Test void ambiguousNewestRowsNeverFallBackOrHideUnrelatedTrains(){
    var older=at("선릉","DEPARTED",BASE.minusSeconds(3));
    var a=at("선릉","DEPARTED",BASE);
    var b=new Train("2","선릉","0202","OUTER","DEPARTED",BASE,false,true);
    var other=new Train("2","선릉","202","INNER","DEPARTED",BASE,false,true);
    var snapshot=new Result("SAMPLE",List.of(a,b,older,a,other),"sample");
    assertEquals(List.of(other),snapshot.trains());
    assertTrue(snapshot.warning().contains("충돌"));
    assertEquals(List.of(a),new Result("SAMPLE",List.of(a,a),"sample").trains());
  }
}
