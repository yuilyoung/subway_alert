package com.subwayalert.server.monitor;

import com.subwayalert.server.live.SeoulTrainProvider;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import static com.subwayalert.server.monitor.MonitorRegistrationRecoveryTest.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;

class SampleCheckTest {
  private static SeoulTrainProvider.Result sample(Instant stamp,String state){
    return new SeoulTrainProvider.Result("SAMPLE",List.of(
        new SeoulTrainProvider.Train("2","선릉","0202","INNER",state,stamp,false,true)),"partial");
  }

  @Test void apiReportsOnlyACompletedSharedCheckAndNoGuaranteedNextArrival() throws Exception {
    var f=new Fixture();f.created();
    f.lookup(ID,SECRET).andExpect(jsonPath("$.sampleCheck.observation").value("NOT_CHECKED"))
      .andExpect(jsonPath("$.sampleCheck.remaining").value(600))
      .andExpect(jsonPath("$.sampleCheck.nextCheckNotBefore").doesNotExist());
    var calls=new AtomicInteger();
    var first=f.clock.instant();
    f.service.poll(()->{calls.incrementAndGet();return sample(first,"ARRIVED");});
    f.lookup(ID,SECRET).andExpect(jsonPath("$.sampleCheck.intervalMs").value(120000))
      .andExpect(jsonPath("$.sampleCheck.freshnessMs").value(60000))
      .andExpect(jsonPath("$.sampleCheck.lastCheckedAt").value(first.toString()))
      .andExpect(jsonPath("$.sampleCheck.lastObservedAt").value(first.toString()))
      .andExpect(jsonPath("$.sampleCheck.observation").value("FRESH"))
      .andExpect(jsonPath("$.sampleCheck.nextCheckNotBefore").value(first.plusSeconds(120).toString()))
      .andExpect(jsonPath("$.sampleCheck.remaining").value(599));
    f.clock.advance(120);
    f.lookup(ID,SECRET).andExpect(jsonPath("$.sampleCheck.nextCheckNotBefore").doesNotExist());
    f.service.poll(()->{calls.incrementAndGet();return sample(first.plusSeconds(1),"DEPARTED");});
    f.lookup(ID,SECRET).andExpect(jsonPath("$.sampleCheck.observation").value("STALE"))
      .andExpect(jsonPath("$.sampleCheck.remaining").value(598))
      .andExpect(jsonPath("$.sampleCheck.automatic").value("NONE"))
      .andExpect(jsonPath("$.deliveryStatus").value("NONE"));
    f.cancel(ID,SECRET).andExpect(jsonPath("$.sampleCheck.nextCheckNotBefore").doesNotExist());
    assertEquals(2,calls.get());assertEquals(0,f.sends.get());
    System.out.println("GAP interval=120s observationAge=119s STALE sends=0 sharedRemaining=598");
  }

  @Test void oneSnapshotDoesNotLeakPriorChecksToLaterSessionsAndErrorsNeverPromiseAPoll(){
    var f=new FairDeliveryTest.Scenario();f.register(2);
    f.service.poll(()->new SeoulTrainProvider.Result("SAMPLE",List.of(),"missing"));
    assertEquals("NOT_FOUND",f.view(1).sampleCheck().observation());
    assertEquals(599,f.view(0).sampleCheck().remaining());
    f.register(1);
    assertEquals("NOT_CHECKED",f.view(2).sampleCheck().observation());
    assertNull(f.view(2).sampleCheck().lastCheckedAt());
    assertNull(f.view(2).sampleCheck().nextCheckNotBefore());
    assertEquals(599,f.view(2).sampleCheck().remaining());
    f.service.poll(()->{throw new IllegalArgumentException();});
    assertEquals("PROVIDER_ERROR",f.view(2).pollStatus());
    assertNull(f.view(2).sampleCheck().nextCheckNotBefore());
    assertEquals(598,f.view(2).sampleCheck().remaining());
    f.service.poll(()->new SeoulTrainProvider.Result("LIVE",List.of(),"blocked"));
    assertEquals("SOURCE_BLOCKED",f.view(2).pollStatus());
    assertNull(f.view(2).sampleCheck().nextCheckNotBefore());
    assertTrue(f.attempted.isEmpty());
  }

  @Test void configuredDelayBudgetAndSessionExpirySuppressUnreachableNextChecks(){
    var f=new MonitorServiceTest.FakeClock();
    var s=new MonitorService(new MonitorServiceTest.Gateway(),f,2,MonitorReceiptStore.memory(),45_000L,System::nanoTime);
    var session=s.start(request());
    f.advance(7160);
    s.poll(()->sample(f.instant(),"ARRIVED"));
    var first=s.status(session.id(),session.sessionToken()).sampleCheck();
    assertEquals(45000,first.intervalMs());assertEquals(1,first.remaining());
    assertNull(first.nextCheckNotBefore());
    s.poll(()->sample(f.instant(),"ARRIVED"));
    var last=s.status(session.id(),session.sessionToken());
    assertEquals("DAILY_LIMIT",last.pollStatus());assertEquals(0,last.sampleCheck().remaining());
    assertNull(last.sampleCheck().nextCheckNotBefore());
  }

  @Test void exactDeadlineCanMatchButDoesNotStartTransport(){
    for(int age:List.of(60000,60001)){
      var f=new Fixture();
      var a=f.service.start(request());var seen=f.clock.instant();f.clock.now=seen.plusMillis(age);
      f.service.poll(()->sample(seen,"DEPARTED"));
      var view=f.service.status(a.id(),a.sessionToken());
      assertEquals(age==60000?"FRESH":"STALE",view.sampleCheck().observation());
      assertEquals(age==60000?"MISSED":"NONE",view.sampleCheck().automatic());
      assertEquals(0,f.sends.get());
    }
  }

  @Test void quotaRemainsBoundedAndQueueKeepsArrivalOrderWhenClockMoves(){
    AtomicLong elapsed=new AtomicLong();var gateway=new MonitorServiceTest.Gateway();
    var clock=new MonitorServiceTest.FakeClock();
    var service=new MonitorService(gateway,clock,600,MonitorReceiptStore.memory(),120_000,elapsed::get);
    var registrations=java.util.stream.IntStream.range(0,23).mapToObj(i->service.start(request())).toList();
    var first=clock.instant();
    var calls=new AtomicInteger();
    service.poll(()->{calls.incrementAndGet();return sample(first,"DEPARTED");});
    assertEquals(10,gateway.calls.get());
    var queued=registrations.get(10);
    assertEquals("WAITING",service.status(queued.id(),queued.sessionToken()).sampleCheck().automatic());
    assertNull(service.status(queued.id(),queued.sessionToken()).sampleCheck().nextCheckNotBefore());
    assertThrows(MonitorService.Conflict.class,()->service.test(queued.id(),queued.sessionToken()));
    service.cancel(queued.id(),queued.sessionToken());
    service.dispatchWaiting();
    assertEquals(20,gateway.calls.get());
    for(int i=0;i<3;i++)service.dispatchWaiting();
    assertEquals(20,gateway.calls.get());
    elapsed.set(TimeUnit.SECONDS.toNanos(12));clock.advance(12);
    service.dispatchWaiting();
    assertEquals(21,gateway.calls.get());
    var next=registrations.get(21);
    assertEquals("ATTEMPTED",service.status(next.id(),next.sessionToken()).sampleCheck().automatic());
    clock.advance(49);elapsed.set(TimeUnit.SECONDS.toNanos(61));
    service.dispatchWaiting();
    var late=registrations.get(22);
    var missed=service.status(late.id(),late.sessionToken());
    assertEquals("MISSED",missed.sampleCheck().automatic());
    assertEquals("NONE",missed.deliveryStatus());
    assertEquals(1,calls.get());assertEquals(21,gateway.calls.get());
    System.out.println("BOUNDARY total=23 sent=21 cancelled=1 missed=1 extraFetch=0");
  }

  @Test void delayedFetchThatReturnsAfterANewerSnapshotCannotPublishItsDeparture(){
    var f=new FairDeliveryTest.Scenario();f.register(1);
    var earlier=f.clock.instant();
    f.service.poll(()->{
      f.clock.advance(2);
      f.service.process(f.sample("ARRIVED",f.clock.instant()));
      return f.sample("DEPARTED",earlier);
    });
    assertTrue(f.attempted.isEmpty());
    assertEquals(earlier.plusSeconds(2),f.view(0).sampleCheck().lastObservedAt());
    assertNull(f.view(0).sampleCheck().nextCheckNotBefore());
  }

  @Test void restoredReceiptCannotAttributeAnInterruptedManualSendToAutomaticDelivery(){
    var f=new MonitorDurabilityTest.Fixture();
    var id=MonitorDurabilityTest.ID;var secret=MonitorDurabilityTest.SECRET;
    f.create().start(id,secret,MonitorDurabilityTest.REQUEST);
    var row=f.disk.rows.get(id);
    // A queued match may expire while a manual send is still in flight.
    f.disk.save(new MonitorReceipt(id,row.sessionHash(),row.fingerprintHash(),row.expiresAt(),"SAMPLE_MATCHED","SENDING"));
    var restored=f.create().status(id,secret);
    assertEquals("UNKNOWN",restored.deliveryStatus());
    assertEquals("NONE",restored.sampleCheck().automatic());
    assertEquals(0,f.sends.get());
  }
}
