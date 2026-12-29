package com.subwayalert.server.live;

import com.subwayalert.server.access.ApiAccessFilter;
import java.io.IOException;
import java.net.URI;
import java.time.Instant;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

class SeoulTrainBudgetTest {
  private static final String DEVICE="x".repeat(32);
  private static final String EMPTY="{\"errorMessage\":{\"code\":\"INFO-200\"}}";
  private static final String MORE="""
      {"errorMessage":{"code":"INFO-000","total":5000},"realtimePositionList":[
       {"subwayId":"1002","statnNm":"선릉","trainNo":"0202","recptnDt":"2026-12-26 23:59:58",
        "updnLine":"0","trainSttus":"2","directAt":"0"}]}
      """;
  private final ObjectMapper json=new ObjectMapper();
  private final AtomicInteger calls=new AtomicInteger();
  private Instant now=Instant.parse("2026-12-26T14:59:58.250Z");

  private SeoulTrainProvider provider(SeoulTrainProvider.Transport transport){
    return new SeoulTrainProvider("offline",URI.create("https://swopenapi.seoul.go.kr"),uri->{
      calls.incrementAndGet();
      return transport.get(uri);
    },json,()->now);
  }
  private MockMvc api(SeoulTrainProvider provider){
    var controller=new LiveTrainController(json);
    ReflectionTestUtils.setField(controller,"provider",provider);
    return MockMvcBuilders.standaloneSetup(controller).addFilters(new ApiAccessFilter(DEVICE))
        .defaultRequest(get("/").header("Authorization","Bearer "+DEVICE)).build();
  }

  @Test void refusesPage1001WithoutReturningPartialDataAndReopensAtSeoulMidnight() throws Exception {
    var provider=provider(uri->calls.get()<=995 || calls.get()==1000 ? MORE : EMPTY);
    for(int i=0;i<199;i++)provider.fetch("2"); // 995 pages
    for(int i=0;i<4;i++)provider.fetch("2");   // four single-page responses
    assertEquals(999,calls.get());
    var mvc=api(provider);
    mvc.perform(get("/api/live/trains?line=2")).andExpect(status().isTooManyRequests())
        .andExpect(header().string("Retry-After","2")).andExpect(jsonPath("$.error").value("API_RATE_LIMITED"))
        .andExpect(jsonPath("$.trains").doesNotExist());
    assertEquals(1000,calls.get());
    now=Instant.parse("2026-12-26T14:59:59.999Z");
    mvc.perform(get("/api/live/trains")).andExpect(status().isTooManyRequests())
        .andExpect(header().string("Retry-After","1"));
    assertEquals(1000,calls.get());
    now=Instant.parse("2026-12-26T15:00:00Z");
    mvc.perform(get("/api/live/trains")).andExpect(status().isOk());
    assertEquals(1001,calls.get());
  }

  @Test void countsFailedAttemptsAndDoesNotReplenishOnClockRollback() throws Exception {
    var provider=provider(uri->{if(calls.get()==1000)throw new IOException();return EMPTY;});
    for(int i=0;i<999;i++)provider.fetch("2");
    var mvc=api(provider);
    mvc.perform(get("/api/live/trains")).andExpect(status().isBadGateway());
    now=now.minusSeconds(86400);
    mvc.perform(get("/api/live/trains")).andExpect(status().isTooManyRequests());
    now=now.plusSeconds(86400);
    mvc.perform(get("/api/live/trains")).andExpect(status().isTooManyRequests());
    assertEquals(1000,calls.get());
  }

  @Test void nextDaysBalanceCannotBeSpentOnThePreviousDay() throws Exception {
    var provider=provider(uri->EMPTY);
    for(int i=0;i<1000;i++)provider.fetch("2");
    var mvc=api(provider);
    now=Instant.parse("2026-12-26T15:00:00.100Z");
    mvc.perform(get("/api/live/trains")).andExpect(status().isOk());
    now=now.minusMillis(400);
    mvc.perform(get("/api/live/trains")).andExpect(status().isTooManyRequests())
        .andExpect(header().string("Retry-After","1"));
    assertEquals(1001,calls.get());
    now=now.plusMillis(300);
    mvc.perform(get("/api/live/trains")).andExpect(status().isOk());
    assertEquals(1002,calls.get());
  }

  @Test void concurrentFetchesCanSpendTheLastPageOnlyOnce() throws Exception {
    var provider=provider(uri->EMPTY);
    for(int i=0;i<999;i++)provider.fetch("2");
    var executor=Executors.newFixedThreadPool(8);
    var start=new CountDownLatch(1);
    try {
      var requests=java.util.stream.IntStream.range(0,8).mapToObj(i->executor.submit(()->{
        start.await();
        return api(provider).perform(get("/api/live/trains")).andReturn().getResponse().getStatus();
      })).toList();
      start.countDown();
      int allowed=0;
      for(var request:requests){
        int status=request.get();
        if(status==200)allowed++;
        else assertEquals(429,status);
      }
      assertEquals(1,allowed);
      assertEquals(1000,calls.get());
    } finally { executor.shutdownNow(); }
  }
}
