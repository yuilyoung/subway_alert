package com.subwayalert.server.monitor;

import com.subwayalert.server.access.ApiAccessFilter;
import com.subwayalert.server.live.SeoulTrainProvider;
import com.subwayalert.server.push.FirebaseNotificationGateway;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import static com.subwayalert.server.monitor.MonitorRegistrationRecoveryTest.*;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

class MonitorReadinessTest {
  private static final String PATH="/api/monitor-sessions";

  @Test void registrationAndReplayExposeExhaustionBeforeAnotherPollAndResumeOnSeoulMidnight() throws Exception {
    var f=new Fixture();
    f.clock.now=Instant.parse("2026-10-27T14:59:58Z");
    var first=f.created();
    var calls=new AtomicInteger();
    Supplier<SeoulTrainProvider.Result> fetch=()->{
      calls.incrementAndGet();
      return new SeoulTrainProvider.Result("SAMPLE",List.of(),"sample");
    };
    for(int i=0;i<600;i++)f.service.poll(fetch);
    f.clock.advance(1);
    var id=UUID.randomUUID().toString();
    f.start(id,SECRET,BODY).andExpect(status().isOk())
        .andExpect(jsonPath("$.status").value("TRACKING")).andExpect(jsonPath("$.mode").value("TEST"))
        .andExpect(jsonPath("$.pollStatus").value("DAILY_LIMIT"))
        .andExpect(jsonPath("$.deliveryStatus").value("NONE")).andExpect(jsonPath("$.fcmAvailable").value(true));
    f.start(ID,SECRET,BODY).andExpect(status().isOk())
        .andExpect(jsonPath("$.expiresAt").value(first.path("expiresAt").asText()))
        .andExpect(jsonPath("$.pollStatus").value("DAILY_LIMIT"));
    f.service.poll(fetch);
    assertEquals(600,calls.get());
    f.lookup(id,SECRET).andExpect(jsonPath("$.pollStatus").value("DAILY_LIMIT"));
    f.cancel(ID,SECRET).andExpect(jsonPath("$.status").value("CANCELLED"));
    f.start(ID,SECRET,BODY).andExpect(jsonPath("$.status").value("CANCELLED"));
    f.clock.advance(1);
    f.lookup(id,SECRET).andExpect(jsonPath("$.pollStatus").value("NOT_POLLED"));
    f.service.poll(fetch);
    assertEquals(601,calls.get());
    f.lookup(id,SECRET).andExpect(jsonPath("$.pollStatus").value("SAMPLE_PARTIAL"));
    assertEquals(0,f.sends.get());
  }

  @Test void clockRollbackCannotReopenYesterdayOrRefillToday() throws Exception {
    var f=new Fixture();
    f.clock.now=Instant.parse("2026-10-27T14:59:59Z");
    f.created();
    var calls=new AtomicInteger();
    Supplier<SeoulTrainProvider.Result> fetch=()->{
      calls.incrementAndGet();
      return new SeoulTrainProvider.Result("SAMPLE",List.of(),"sample");
    };
    for(int i=0;i<600;i++)f.service.poll(fetch);
    f.clock.advance(1); // 00:00 Seoul, first slot spent on the new date
    f.service.poll(fetch);
    f.clock.advance(-1);
    f.service.poll(fetch);
    int afterRollback=calls.get();
    var replay=f.created();
    f.clock.advance(1);
    for(int i=0;i<600;i++)f.service.poll(fetch);
    assertAll(
        ()->assertEquals(601,afterRollback,"yesterday must stay closed"),
        ()->assertEquals("DAILY_LIMIT",replay.path("pollStatus").asText()),
        ()->assertEquals(1200,calls.get(),"today must retain the slot already spent"));
  }

  @Test void disabledGatewayIsVisibleBeforeAnyAttemptWithoutClaimingDelivery() throws Exception {
    var service=new MonitorService(FirebaseNotificationGateway.disabled(),new MutableClock(),600);
    var mvc=MockMvcBuilders.standaloneSetup(new MonitorController(service))
        .addFilters(new ApiAccessFilter(API_KEY))
        .defaultRequest(get("/").header("Authorization","Bearer "+API_KEY).header("X-Session-Token",SECRET)).build();
    var registration=post(PATH).header("Idempotency-Key",ID).contentType("application/json").content(BODY);
    mvc.perform(registration).andExpect(status().isOk())
        .andExpect(jsonPath("$.fcmAvailable").value(false)).andExpect(jsonPath("$.pollStatus").value("NOT_POLLED"))
        .andExpect(jsonPath("$.deliveryStatus").value("NONE")).andExpect(jsonPath("$.fcmToken").doesNotExist());
    mvc.perform(get(PATH+"/"+ID)).andExpect(jsonPath("$.fcmAvailable").value(false))
        .andExpect(jsonPath("$.deliveryStatus").value("NONE")).andExpect(jsonPath("$.sessionToken").doesNotExist());
    mvc.perform(post(PATH+"/"+ID+"/test")).andExpect(jsonPath("$.fcmAvailable").value(false))
        .andExpect(jsonPath("$.deliveryStatus").value("UNAVAILABLE"));
    mvc.perform(registration).andExpect(jsonPath("$.deliveryStatus").value("UNAVAILABLE"));
    mvc.perform(delete(PATH+"/"+ID)).andExpect(jsonPath("$.fcmAvailable").value(false))
        .andExpect(jsonPath("$.status").value("CANCELLED"));
  }

  @Test void newAndMatchedSessionsNeverInheritAnotherSessionsPoll() throws Exception {
    var f=new Fixture();
    f.created();f.process();f.clock.advance(3600);
    var next=UUID.randomUUID().toString();
    f.start(next,SECRET,BODY).andExpect(status().isOk());
    f.lookup(next,SECRET).andExpect(jsonPath("$.pollStatus").value("NOT_POLLED"));
    f.service.poll(()->{throw new SeoulTrainProvider.ProviderException("offline");});
    f.lookup(next,SECRET).andExpect(jsonPath("$.pollStatus").value("PROVIDER_ERROR"));
    f.lookup(ID,SECRET).andExpect(jsonPath("$.pollStatus").value("SAMPLE_PARTIAL"));
    f.start(ID,SECRET,BODY).andExpect(jsonPath("$.status").value("SAMPLE_MATCHED"))
        .andExpect(jsonPath("$.pollStatus").value("SAMPLE_PARTIAL"))
        .andExpect(jsonPath("$.deliveryStatus").value("FCM_ACCEPTED"));
    assertEquals(1,f.sends.get());
  }

  @Test void pollInFlightCannotPublishToALaterRegistrationOrCancelledSession() {
    var f=new Fixture();
    var first=f.service.start(request());
    var cancelled=f.service.start(request());
    var later=new AtomicReference<MonitorService.StartResponse>();
    f.service.poll(()->{
      f.service.cancel(cancelled.id(),cancelled.sessionToken());
      later.set(f.service.start(request()));
      return new SeoulTrainProvider.Result("LIVE",List.of(),"blocked");
    });
    assertEquals("SOURCE_BLOCKED",f.service.status(first.id(),first.sessionToken()).pollStatus());
    for(var s:List.of(cancelled,later.get()))
      assertEquals("NOT_POLLED",f.service.status(s.id(),s.sessionToken()).pollStatus());
  }

  @Test void clockCorrectionCannotResurrectAnEvictedPollAfterCancellation() {
    var f=new Fixture();
    var id=UUID.fromString(ID);
    f.service.start(id,SECRET,request());
    f.service.poll(()->{
      f.clock.advance(10800); // expiry plus retention
      assertThrows(MonitorService.NotFound.class,()->f.service.status(id,SECRET));
      assertEquals("CANCELLED",f.service.cancel(id,SECRET).status());
      assertEquals(0,f.sends.get());
      f.clock.advance(-10799);
      var train=new SeoulTrainProvider.Train("2","선릉","0202","INNER","DEPARTED",f.clock.instant(),false,true);
      return new SeoulTrainProvider.Result("SAMPLE",List.of(train),"sample");
    });
    assertEquals("CANCELLED",f.service.status(id,SECRET).status());
    assertEquals(0,f.sends.get(),"an old fetch must not send after an acknowledged cancellation");
  }
}
