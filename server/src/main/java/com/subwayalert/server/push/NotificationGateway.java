package com.subwayalert.server.push;

/** Acceptance means the provider accepted the request, not that a phone displayed it. */
public interface NotificationGateway {
  long MAX_TTL_MILLIS=30_000L;
  enum Result { ACCEPTED, UNAVAILABLE, FAILED }
  boolean available();
  default Result send(String token, String previousStation, String destinationStation, String mode) {
    return send(token, previousStation, destinationStation, mode, MAX_TTL_MILLIS);
  }
  Result send(String token, String previousStation, String destinationStation, String mode, long ttlMillis);
}
