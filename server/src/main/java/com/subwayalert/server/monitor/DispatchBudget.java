package com.subwayalert.server.monitor;

import java.util.concurrent.TimeUnit;
import java.util.function.LongSupplier;

/** Single dispatcher, at most two batches in a burst; refill at the old default 10 / 120 seconds. */
final class DispatchBudget {
  static final int BATCH=10;
  private static final int CAPACITY=2*BATCH;
  private static final long PERIOD=TimeUnit.SECONDS.toNanos(120)/BATCH;
  private final LongSupplier nanos;
  private long last;
  private int remaining=CAPACITY;

  DispatchBudget(LongSupplier nanos){
    this.nanos=nanos;
    last=nanos.getAsLong();
  }

  boolean reserve(){
    long now=nanos.getAsLong();
    long slots=(now-last)/PERIOD;
    if(slots>0){
      remaining=(int)Math.min(CAPACITY,remaining+slots);
      last+=slots*PERIOD;
    }
    if(remaining==0)return false;
    if(remaining==CAPACITY)last=now;
    remaining--;
    return true;
  }
}
