package com.subwayalert.server.monitor;

import java.time.Instant;

/** Last observation at lookup time. A later lookup and device delivery are never promised. */
public record SampleCheck(long intervalMs,long freshnessMs,Instant lastCheckedAt,Instant lastObservedAt,
                          String observation,Instant nextCheckNotBefore,int remaining,String automatic) { }
