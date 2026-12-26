package com.subwayalert.server.monitor;

import com.subwayalert.server.live.LiveTrainMatcher;
import com.subwayalert.server.live.SeoulTrainProvider;
import com.subwayalert.server.push.NotificationGateway;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.locks.ReentrantLock;
import java.util.function.LongSupplier;
import java.util.function.Supplier;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

/** TEST sessions with optional durable receipts; no live tracking is restored. */
@Service
public final class MonitorService {
  private static final int MAX_SESSIONS=500, MAX_DELIVERIES_PER_POLL=10, MANUAL_TESTS_PER_MINUTE=30;
  private static final Duration SESSION_LIFETIME=Duration.ofHours(2), RETENTION=Duration.ofHours(1);
  private static final ZoneId SEOUL=ZoneId.of("Asia/Seoul");
  private final NotificationGateway gateway;
  private final Clock clock;
  private final int dailyLimit;
  private final MonitorReceiptStore store;
  private volatile boolean storageFailed;
  private final Map<UUID, Session> sessions=new HashMap<>();
  private final SecureRandom random=new SecureRandom();
  private final ReentrantLock pollLock=new ReentrantLock();
  private final java.util.ArrayDeque<Instant> manualAttempts=new java.util.ArrayDeque<>();
  // Reserve under the store lock. Views can read the pair without taking that lock inside a session lock.
  private record PollBudget(LocalDate day,int used) {
    // A backwards clock adjustment must neither reopen yesterday nor refill today.
    boolean blockedOn(LocalDate date,int limit){
      return date.isBefore(day) || (date.equals(day) && used>=limit);
    }
  }
  private volatile PollBudget budget=new PollBudget(LocalDate.MIN,0);

  public record StartRequest(String lineId,String trainId,String direction,String previousStation,
                             String destinationStation,String fcmToken,String mode) {
    @Override public String toString(){return "StartRequest[redacted]";}
  }
  public record StartResponse(UUID id,String sessionToken,String status,String mode,Instant expiresAt,
                              String deliveryStatus,String pollStatus,boolean fcmAvailable) {
    @Override public String toString(){return "StartResponse[id="+id+", sessionToken=redacted, status="+status+"]";}
  }
  public record StatusResponse(UUID id,String status,String mode,Instant expiresAt,
                               String deliveryStatus,String pollStatus,boolean fcmAvailable) { }
  public static final class NotFound extends RuntimeException { }
  public static final class Conflict extends RuntimeException { public Conflict(String msg){super(msg);} }
  public static final class CapacityExceeded extends RuntimeException { }
  static final class CreationRateLimited extends RuntimeException {
    final long retryAfter;
    CreationRateLimited(long retryAfter){this.retryAfter=retryAfter;}
  }
  public static final class Unavailable extends RuntimeException { public Unavailable(){super("Monitor storage unavailable");} }

  private static final class Session {
    final UUID id; final byte[] tokenHash,requestFingerprint;
    final String previous,destination; final Instant expires; final LiveTrainMatcher matcher;
    String fcmToken; volatile String status; String delivery="NONE",pollStatus="NOT_POLLED";
    Instant lastManualTest; boolean inFlight,retired;
    private Session(UUID id,byte[] tokenHash,byte[] requestFingerprint,String previous,String destination,
                    Instant expires,String fcmToken,LiveTrainMatcher matcher,String status) {
      this.id=id;this.tokenHash=tokenHash;this.requestFingerprint=requestFingerprint;
      this.previous=previous;this.destination=destination;this.expires=expires;
      this.fcmToken=fcmToken;this.matcher=matcher;this.status=status;
    }
    static Session tracking(UUID id,byte[] tokenHash,byte[] fingerprint,StartRequest req,Instant now) {
      return new Session(id,tokenHash,fingerprint,req.previousStation(),req.destinationStation(),
          now.plus(SESSION_LIFETIME).truncatedTo(java.time.temporal.ChronoUnit.MICROS),req.fcmToken(),new LiveTrainMatcher("2",req.trainId(),req.direction(),
              req.previousStation(),now,"SAMPLE",false,false),"TRACKING");
    }
    static Session restored(MonitorReceipt receipt) {
      Session session=new Session(receipt.id(),HexFormat.of().parseHex(receipt.sessionHash()),
          receipt.fingerprintHash()==null?null:HexFormat.of().parseHex(receipt.fingerprintHash()),
          null,null,receipt.expiresAt(),null,null,receipt.state());
      session.delivery=receipt.deliveryStatus();return session;
    }
    static Session cancelled(UUID id,byte[] tokenHash,Instant now) {
      return new Session(id,tokenHash,null,null,null,now.plus(SESSION_LIFETIME).truncatedTo(java.time.temporal.ChronoUnit.MICROS),null,null,"CANCELLED");
    }
  }

  @Autowired
  public MonitorService(NotificationGateway gateway,MonitorReceiptStore store){this(gateway,Clock.systemUTC(),600,store);}
  public MonitorService(NotificationGateway gateway){this(gateway,Clock.systemUTC(),600,MonitorReceiptStore.memory());}
  MonitorService(NotificationGateway gateway,Clock clock,int dailyLimit){this(gateway,clock,dailyLimit,MonitorReceiptStore.memory());}
  MonitorService(NotificationGateway gateway,Clock clock,int dailyLimit,MonitorReceiptStore store){
    if(gateway==null||clock==null||store==null||dailyLimit<1)throw new IllegalArgumentException("Invalid configuration");
    this.gateway=gateway;this.clock=clock;this.dailyLimit=dailyLimit;this.store=store;
    try{for(MonitorReceipt receipt:store.restore(clock.instant()))sessions.put(receipt.id(),Session.restored(receipt));}
    catch(MonitorReceiptStore.Unavailable e){storageFailed=true;throw new Unavailable();}
  }

  /** Internal convenience entry point; HTTP registrations always supply their own identity. */
  public StartResponse start(StartRequest req) {
    byte[] bytes=new byte[32];random.nextBytes(bytes);
    return start(UUID.randomUUID(),HexFormat.of().formatHex(bytes),req);
  }

  /** Atomic creation/replay within the bounded receipt retention window. */
  public synchronized StartResponse start(UUID id,String secret,StartRequest req) {
    ready();validateIdentity(id,secret);
    Instant now=clock.instant();prune(now);
    Session existing=sessions.get(id);
    if(existing!=null)synchronized(existing){
      if(!MessageDigest.isEqual(existing.tokenHash,digest(secret)))throw registrationConflict();
      // Cancel-before-create deliberately has no request body or matcher to recreate.
      if(existing.requestFingerprint!=null){
        byte[] requestedFingerprint;
        try{requestedFingerprint=fingerprint(canonical(req));}
        catch(IllegalArgumentException e){throw registrationConflict();}
        if(!MessageDigest.isEqual(existing.requestFingerprint,requestedFingerprint))throw registrationConflict();
      }
      return startView(existing,secret);
    }
    StartRequest normalized=canonical(req);
    if(sessions.size()>=MAX_SESSIONS)throw new CapacityExceeded();
    Session created=Session.tracking(id,digest(secret),fingerprint(normalized),normalized,now);
    persist(created);sessions.put(id,created);
    return startView(created,secret);
  }

  public StatusResponse status(UUID id,String secret){
    Session s=authorized(id,secret);synchronized(s){expire(s,clock.instant());return view(s);}
  }
  /** Takes the store lock before any session lock, just like creation and pruning. */
  public StatusResponse cancel(UUID id,String secret){return cancel(id,secret,()->0L);}
  synchronized StatusResponse cancel(UUID id,String secret,LongSupplier creationBudget){
    ready();Instant now=clock.instant();prune(now);
    Session s=sessions.get(id);
    if(s==null){
      // Older servers chose the UUID themselves and issued 32 random bytes as unpadded base64url.
      // No delayed registration with that capability can create a session on this server.
      if(validUuid(id) && secret!=null && secret.matches("[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]"))
        return new StatusResponse(id,"CANCELLED","TEST",now,"NONE","NOT_POLLED",fcmAvailable());
      validateIdentity(id,secret);
      long retryAfter=creationBudget.getAsLong();
      if(retryAfter>0)throw new CreationRateLimited(retryAfter);
      if(sessions.size()>=MAX_SESSIONS)throw new CapacityExceeded();
      s=Session.cancelled(id,digest(secret),now);persist(s);sessions.put(id,s);
    }else if(!authorized(s,secret))throw new NotFound();
    synchronized(s){
      expire(s,now);
      if(s.status.equals("TRACKING") || s.status.equals("SAMPLE_MATCHED")){s.status="CANCELLED";s.fcmToken=null;persist(s);}
      return view(s);
    }
  }
  /** Explicitly labelled connectivity test. FCM acceptance is not device receipt. */
  public StatusResponse test(UUID id,String secret){
    Session s=authorized(id,secret);String target;
    synchronized(s){
      Instant now=clock.instant();expire(s,now);
      if(!s.status.equals("TRACKING"))throw new Conflict("Session is not active");
      if(s.inFlight || (s.lastManualTest!=null && now.isBefore(s.lastManualTest.plusSeconds(30))))throw new Conflict("Try again later");
      synchronized(manualAttempts){
        while(!manualAttempts.isEmpty()&&!manualAttempts.peekFirst().isAfter(now.minusSeconds(60)))manualAttempts.removeFirst();
        if(manualAttempts.size()>=MANUAL_TESTS_PER_MINUTE)throw new Conflict("Test rate limit reached");
        manualAttempts.addLast(now);
      }
      s.lastManualTest=now;target=claimDelivery(s);
    }
    deliverOutsideLock(s,target);
    synchronized(s){return view(s);}
  }

  /** Caller holds the store lock. A later registration must not inherit an in-flight poll. */
  private List<Session> activeSessions(Instant now){
    prune(now);
    return sessions.values().stream().filter(s->s.status.equals("TRACKING")).toList();
  }
  private void pollIssue(List<Session> snapshot,String issue){
    for(Session s:snapshot)synchronized(s){
      expire(s,clock.instant());
      if(s.status.equals("TRACKING"))s.pollStatus=issue;
    }
  }
  public void process(SeoulTrainProvider.Result result){
    if(storageFailed)return;
    try{ready();}catch(Unavailable e){return;}
    List<Session> snapshot;
    synchronized(this){snapshot=activeSessions(clock.instant());}
    process(snapshot,result);
  }
  /** Each sample event is claimed once; actual network delivery runs outside locks. */
  private void process(List<Session> snapshot,SeoulTrainProvider.Result result){
    if(result==null || !"SAMPLE".equals(result.mode()) || result.trains()==null){
      pollIssue(snapshot,"SOURCE_BLOCKED");return;
    }
    int deliveries=0;
    for(Session s:snapshot){
      if(deliveries>=MAX_DELIVERIES_PER_POLL)break;
      String target=null;
      synchronized(s){
        // Another delivery can be slow; re-read time before checking each candidate.
        Instant now=clock.instant();expire(s,now);
        if(!s.status.equals("TRACKING") || s.inFlight)continue;
        s.pollStatus="SAMPLE_PARTIAL";
        for(var train:result.trains()){
          if(s.matcher.consider("SAMPLE",train,now)==LiveTrainMatcher.Decision.SAMPLE_MATCH){
            s.status="SAMPLE_MATCHED";target=claimDelivery(s);s.fcmToken=null;break;
          }
        }
      }
      if(target!=null){deliveries++;deliverOutsideLock(s,target);}
    }
  }

  /** Shares one provider response between all active sessions; limit is process-local per Seoul day. */
  public void poll(Supplier<SeoulTrainProvider.Result> fetch){
    if(storageFailed || !pollLock.tryLock())return;
    try{
      List<Session> snapshot;
      synchronized(this){
        try{ready();}catch(Unavailable e){return;}
        Instant now=clock.instant();
        snapshot=activeSessions(now);
        if(snapshot.isEmpty())return;
        LocalDate today=now.atZone(SEOUL).toLocalDate();
        if(budget.blockedOn(today,dailyLimit))return;
        budget=new PollBudget(today,today.isAfter(budget.day())?1:budget.used()+1);
      }
      try{process(snapshot,fetch.get());}
      catch(RuntimeException e){pollIssue(snapshot,"PROVIDER_ERROR");}
    }finally{pollLock.unlock();}
  }
  /** Caller holds the individual session lock. */
  private String claimDelivery(Session s){ready();s.inFlight=true;s.delivery="SENDING";persist(s);return s.fcmToken;}
  private void deliverOutsideLock(Session s,String target){
    if(storageFailed)throw new Unavailable();
    NotificationGateway.Result result;
    try{result=gateway.available()?gateway.send(target,s.previous,s.destination,"TEST"):NotificationGateway.Result.UNAVAILABLE;}
    catch(RuntimeException e){result=NotificationGateway.Result.FAILED;}
    synchronized(s){
      s.delivery=result==null?"FAILED":switch(result){case ACCEPTED->"FCM_ACCEPTED";case UNAVAILABLE->"UNAVAILABLE";case FAILED->"FAILED";};
      s.inFlight=false;
      // This delivery was claimed before eviction. Its result belongs only to this generation.
      if(!s.retired)persist(s);
    }
  }
  private synchronized Session authorized(UUID id,String secret){
    ready();Session s=sessions.get(id);
    if(s!=null && !clock.instant().isBefore(s.expires.plus(RETENTION))){
      retire(s);sessions.remove(id);throw new NotFound();
    }
    if(s==null||!authorized(s,secret))throw new NotFound();
    return s;
  }
  private static boolean authorized(Session s,String secret){
    return secret!=null&&secret.length()<=128&&MessageDigest.isEqual(s.tokenHash,digest(secret));
  }
  private StartResponse startView(Session s,String secret){
    var v=view(s);
    return new StartResponse(v.id(),secret,v.status(),v.mode(),v.expiresAt(),v.deliveryStatus(),v.pollStatus(),v.fcmAvailable());
  }
  private static Conflict registrationConflict(){return new Conflict("Registration conflicts with an existing session");}
  private static boolean validUuid(UUID id){return id!=null && id.version()==4 && id.variant()==2;}
  private static void validateIdentity(UUID id,String secret){
    if(!validUuid(id)||secret==null||!secret.matches("[0-9a-f]{64}"))
      throw new IllegalArgumentException("Invalid registration identity");
  }
  private static StartRequest canonical(StartRequest req){
    if(req==null||!"TEST".equals(req.mode())||!"2".equals(req.lineId())||
       !("INNER".equals(req.direction())||"OUTER".equals(req.direction()))||
       !clean(req.trainId(),64)||!clean(req.previousStation(),64)||!clean(req.destinationStation(),64)||
       !clean(req.fcmToken(),4096)||req.previousStation().strip().equals(req.destinationStation().strip()))
      throw new IllegalArgumentException("Only an explicitly configured TEST session is supported");
    return new StartRequest(req.lineId(),req.trainId().strip(),req.direction(),req.previousStation().strip(),
        req.destinationStation().strip(),req.fcmToken(),req.mode());
  }
  private static byte[] fingerprint(StartRequest req){
    // All fields exclude control characters, making this separator unambiguous. The FCM token is exact.
    return digest(String.join("\u0000",req.lineId(),req.trainId(),req.direction(),req.previousStation(),
        req.destinationStation(),req.fcmToken(),req.mode()));
  }
  /** Local gateway configuration only. This neither sends a test nor confirms device receipt. */
  private boolean fcmAvailable(){
    try{return gateway.available();}catch(RuntimeException unavailable){return false;}
  }
  private StatusResponse view(Session s){
    ensureNotFailed();
    // The next poll is blocked as soon as the final slot is reserved. Never overwrite terminal history.
    boolean limited=s.status.equals("TRACKING") && budget.blockedOn(clock.instant().atZone(SEOUL).toLocalDate(),dailyLimit);
    return new StatusResponse(s.id,s.status,"TEST",s.expires,s.delivery,limited?"DAILY_LIMIT":s.pollStatus,fcmAvailable());
  }
  /** Caller holds the store lock. Outstanding fetches keep object references across clock changes. */
  private void retire(Session s){
    synchronized(s){
      if(s.status.equals("TRACKING"))s.status="EXPIRED";
      s.fcmToken=null;
      s.retired=true;
      try{store.delete(s.id);}catch(MonitorReceiptStore.Unavailable e){storageFailed=true;throw new Unavailable();}
    }
  }
  private void prune(Instant now){
    for(Session s:sessions.values())synchronized(s){expire(s,now);}
    var iterator=sessions.values().iterator();
    while(iterator.hasNext()){Session s=iterator.next();if(!now.isBefore(s.expires.plus(RETENTION))){
      retire(s);iterator.remove();
    }}
  }
  private void expire(Session s,Instant now){if(s.status.equals("TRACKING")&&!now.isBefore(s.expires)){s.status="EXPIRED";s.fcmToken=null;persist(s);}}
  private void ready(){
    ensureNotFailed();
    try{store.checkAvailable();}catch(MonitorReceiptStore.Unavailable e){storageFailed=true;throw new Unavailable();}
  }
  private void ensureNotFailed(){if(storageFailed)throw new Unavailable();}
  private void persist(Session s){
    if(storageFailed)throw new Unavailable();
    try{store.save(new MonitorReceipt(s.id,HexFormat.of().formatHex(s.tokenHash),
        s.requestFingerprint==null?null:HexFormat.of().formatHex(s.requestFingerprint),s.expires,s.status,s.delivery));}
    catch(MonitorReceiptStore.Unavailable e){storageFailed=true;throw new Unavailable();}
  }
  private static boolean clean(String s,int limit){return s!=null&&!s.isBlank()&&s.length()<=limit&&s.chars().noneMatch(Character::isISOControl);}
  private static byte[] digest(String s){try{return MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8));}catch(NoSuchAlgorithmException e){throw new IllegalStateException(e);}}
}
