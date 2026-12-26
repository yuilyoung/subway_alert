package com.subwayalert.server.monitor;

import com.subwayalert.server.live.SeoulTrainProvider;
import com.subwayalert.server.push.NotificationGateway;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class FairDeliveryTest {
  static final class Scenario implements NotificationGateway {
    final MonitorServiceTest.FakeClock clock=new MonitorServiceTest.FakeClock();
    final List<String> attempted=new ArrayList<>();
    final List<MonitorService.StartResponse> sessions=new ArrayList<>();
    final MonitorService service=new MonitorService(this,clock,600);
    Runnable first=()->{};
    boolean failFirst;
    public boolean available(){return true;}
    public Result send(String token,String previous,String destination,String mode){
      assertEquals("TEST",mode);
      attempted.add(token);
      if(attempted.size()==1){
        first.run();
        if(failFirst)throw new IllegalStateException("ambiguous outcome");
      }
      return Result.ACCEPTED;
    }
    void register(int count){
      for(int i=0;i<count;i++) sessions.add(service.start(new MonitorService.StartRequest(
          "2","0202","INNER","선릉","삼성","device-"+i,"TEST")));
    }
    SeoulTrainProvider.Result sample(String state,Instant at){
      return new SeoulTrainProvider.Result("SAMPLE", List.of(
          new SeoulTrainProvider.Train("2","선릉","0202","INNER",state,at,false,true)),"sample");
    }
    void tick(){
      clock.advance(1);
      new MonitorScheduler(service,new tools.jackson.databind.ObjectMapper()).dispatch();
    }
    void poll(){service.poll(()->sample("DEPARTED",clock.instant()));}
    MonitorService.StatusResponse view(int index){
      var s=sessions.get(index);
      return service.status(s.id(),s.sessionToken());
    }
    void cancel(int index){
      var s=sessions.get(index);
      service.cancel(s.id(),s.sessionToken());
    }
  }

  @Test void elevenSessionsGetOneTestEachInRegistrationOrderFromOneLookup(){
    var f=new Scenario();f.register(11);var calls=new AtomicInteger();
    var result=f.sample("DEPARTED",f.clock.instant());
    f.service.poll(()->{calls.incrementAndGet();return result;});
    assertEquals(10,f.attempted.size());f.tick();
    System.out.printf("FANOUT shared=%d delivered=%d distinct=%d%n",calls.get(),f.attempted.size(),f.attempted.stream().distinct().count());
    assertEquals(11,f.attempted.size());
    f.service.process(result);
    f.service.poll(()->{calls.incrementAndGet();return result;});
    assertEquals(1,calls.get());
    assertEquals(11,f.attempted.size());
    for(int i=0;i<11;i++){
      assertEquals("device-"+i,f.attempted.get(i));
      assertEquals("FCM_ACCEPTED",f.view(i).deliveryStatus());
      assertEquals("SAMPLE_MATCHED",f.view(i).status());
    }
  }

  @Test void manualOverlapPreservesSeparateAutomaticMatchOnlyWhileFresh(){
    for(int delay:List.of(0,61)){
      var f=new Scenario();f.register(1);var s=f.sessions.get(0);
      f.first=()->{f.poll();f.clock.advance(delay);};
      f.service.test(s.id(),s.sessionToken());
      assertEquals(delay==0?2:1,f.attempted.size());
      assertEquals("SAMPLE_MATCHED",f.view(0).status());
    }
  }

  @Test void laterArrivalDuringManualDeliveryOrCancellationInvalidatesWaitingMatch(){
    for(boolean cancel:List.of(false,true)){
      var f=new Scenario();f.register(1);var s=f.sessions.get(0);
      f.first=()->{
        f.poll();
        if(cancel)f.cancel(0);
        else{
          f.clock.advance(1);
          f.service.process(f.sample("ARRIVED",f.clock.instant()));
        }
      };
      f.service.test(s.id(),s.sessionToken());
      assertEquals(1,f.attempted.size());
      assertEquals(cancel?"CANCELLED":"SAMPLE_MATCHED",f.view(0).status());
    }
  }

  @Test void cancellationDuringFirstNetworkCallPreventsAnyLaterClaimForThatSession(){
    var f=new Scenario();f.register(11);
    f.first=()->f.cancel(10);
    f.poll();f.tick();
    assertEquals(10,f.attempted.size());
    assertFalse(f.attempted.contains("device-10"));
    assertEquals("CANCELLED",f.view(10).status());
  }

  @Test void ambiguousFailureDoesNotRetryAndDoesNotStarveLaterSessions(){
    var f=new Scenario();f.register(11);f.failFirst=true;f.poll();f.tick();
    assertEquals(11,f.attempted.size());
    f.poll();
    assertEquals(11,f.attempted.size());
    assertEquals("FAILED",f.view(0).deliveryStatus());
    assertEquals("SAMPLE_MATCHED",f.view(0).status());
    assertEquals("FCM_ACCEPTED",f.view(10).deliveryStatus());
  }

  @Test void delayedDepartureCannotOverruleANewerArrivalFromAnotherPoll(){
    var f=new Scenario();f.register(1);Instant old=f.clock.instant();
    f.clock.advance(10);
    f.service.poll(()->f.sample("ARRIVED",f.clock.instant()));
    f.service.poll(()->f.sample("DEPARTED",old));
    assertEquals(0,f.attempted.size());
  }

  @Test void slowReceiptWriteExhaustingFreshnessMustNotSend(){
    var clock=new MonitorServiceTest.FakeClock();var gateway=new MonitorServiceTest.Gateway();
    MonitorReceiptStore slow=new MonitorReceiptStore(){
      public void checkAvailable(){}
      public void close(){}
      public void delete(java.util.UUID id){}
      public List<MonitorReceipt> restore(Instant now){return List.of();}
      public void save(MonitorReceipt r){if("SENDING".equals(r.deliveryStatus()))clock.advance(2);}
    };
    var service=new MonitorService(gateway,clock,600,slow);
    var s=service.start(MonitorDurabilityTest.REQUEST);
    Instant observed=clock.instant();
    clock.advance(59);
    var t=new SeoulTrainProvider.Train("2","선릉","0202","INNER","DEPARTED",observed,false,true);
    var result=new SeoulTrainProvider.Result("SAMPLE",List.of(t),"sample");
    service.poll(()->result);
    service.process(result);
    assertEquals(0,gateway.calls.get());
    assertNotEquals("FCM_ACCEPTED",service.status(s.id(),s.sessionToken()).deliveryStatus());
  }
}
