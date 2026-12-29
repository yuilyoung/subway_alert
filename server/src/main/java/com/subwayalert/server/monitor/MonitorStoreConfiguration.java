package com.subwayalert.server.monitor;

import java.net.URI;
import java.net.URISyntaxException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Set;

import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;

@Configuration
public class MonitorStoreConfiguration {
  @Bean(destroyMethod="close")
  MonitorReceiptStore monitorReceiptStore(Environment environment) {
    String mode=environment.getProperty("MONITOR_STORE","memory");
    if("memory".equals(mode))return MonitorReceiptStore.memory();
    boolean managed = "postgres-managed".equals(mode);
    if(!managed && !"postgres".equals(mode))throw new IllegalStateException("Invalid monitor store configuration");
    String url=environment.getProperty("MONITOR_DB_URL"),user=environment.getProperty("MONITOR_DB_USER"),password=environment.getProperty("MONITOR_DB_PASSWORD");
    if(!validDatabaseUrl(url)||user==null||user.isBlank()||password==null||password.isBlank())
      throw new IllegalStateException("Invalid monitor store configuration");
    if (!managed) return new PostgresMonitorReceiptStore(url,user,password);
    String trust = environment.getProperty("MONITOR_DB_SSL_ROOT_CERT");
    if (!validManagedDatabaseUrl(url) || !validManagedRole(user) || !readableCertificate(trust))
      throw new IllegalStateException("Invalid managed monitor store configuration");
    return new PostgresMonitorReceiptStore(url,user,password,trust);
  }
  static boolean validManagedDatabaseUrl(String url) {
    if (!validDatabaseUrl(url)) return false;
    URI uri = URI.create(url.substring(5));
    // Known transaction pooling port. A physical-session check also runs inside each transaction.
    return "sslmode=verify-full".equals(uri.getRawQuery()) && uri.getPort() != 6543;
  }

  static boolean validManagedRole(String user) {
    return user != null && user.matches("subway_receipt_runtime(?:\\.[a-z0-9]{20})?");
  }

  private static boolean readableCertificate(String file) {
    if (file == null || file.isBlank()) return false;
    try {
      Path path = Path.of(file);
      return path.isAbsolute() && Files.isRegularFile(path) && Files.isReadable(path);
    } catch (RuntimeException e) {
      return false;
    }
  }
  /** Restrict parsing before JDBC can log an invalid URL containing credentials. */
  static boolean validDatabaseUrl(String url) {
    if(url==null||!url.startsWith("jdbc:postgresql://")||url.chars().anyMatch(Character::isISOControl))return false;
    try {
      URI uri=new URI(url.substring(5));
      String path=uri.getRawPath(),query=uri.getRawQuery();
      if(uri.getHost()==null||uri.getRawUserInfo()!=null||uri.getRawFragment()!=null||
         uri.getPort()==0||uri.getPort()>65535||path==null||path.length()<2||path.substring(1).contains("/"))return false;
      return query==null||Set.of("sslmode=disable","sslmode=allow","sslmode=prefer","sslmode=require","sslmode=verify-ca","sslmode=verify-full").contains(query);
    } catch(URISyntaxException e) {return false;}
  }
}
