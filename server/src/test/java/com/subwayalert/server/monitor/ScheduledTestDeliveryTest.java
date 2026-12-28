package com.subwayalert.server.monitor;

import com.subwayalert.server.live.SeoulTrainProvider;
import com.subwayalert.server.push.NotificationGateway;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.core.env.MapPropertySource;
import tools.jackson.databind.ObjectMapper;
import static org.junit.jupiter.api.Assertions.*;

class ScheduledTestDeliveryTest {
  @Test void realSpringTickDrainsOverflowWithoutAnotherProviderRequest() throws Exception {
    var clock=new MonitorServiceTest.FakeClock();
    var remaining=new CountDownLatch(11);var sent=new CopyOnWriteArrayList<String>();
    var fetches=new AtomicInteger();
    var service=new MonitorService(new NotificationGateway(){
      public boolean available(){return true;}
      public Result send(String token,String p,String d,String mode,long ttlMillis){
        if(!"TEST".equals(mode))throw new AssertionError("unexpected live send");
        sent.add(token);remaining.countDown();return Result.ACCEPTED;
      }
    },clock,600);
    for(int i=0;i<11;i++){
      service.start(new MonitorService.StartRequest("2","0202","INNER","선릉","삼성","device-"+i,"TEST"));
    }
    service.poll(()->{
      fetches.incrementAndGet();
      var t=new SeoulTrainProvider.Train("2","선릉","0202","INNER","DEPARTED",clock.instant(),false,true);
      return new SeoulTrainProvider.Result("SAMPLE",List.of(t),"partial");
    });
    assertEquals(10,sent.size());
    try(var context=new AnnotationConfigApplicationContext()){
      context.getEnvironment().getPropertySources().addFirst(
          new MapPropertySource("offline",Map.of("monitor.poll-interval-ms","3600000")));
      context.registerBean(MonitorService.class,()->service);
      context.registerBean(ObjectMapper.class,()->new ObjectMapper());
      context.register(MonitorScheduler.class);
      context.refresh();
      assertTrue(remaining.await(6,TimeUnit.SECONDS),"the real dispatch timer must wake the queue");
      assertEquals(1,fetches.get());
      assertEquals(11,sent.size());assertEquals(11,sent.stream().distinct().count());
      System.out.printf("SCHEDULED firstWave=10 afterTimer=%d distinct=%d fixtureFetches=%d%n",sent.size(),sent.stream().distinct().count(),fetches.get());
    }
  }
}
