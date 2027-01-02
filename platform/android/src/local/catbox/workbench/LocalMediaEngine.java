package local.catbox.workbench;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

// 手机本地素材的核心逻辑（不碰安卓接口，方便用本机 JDK 跑单测）：
// 1. 相册原片登记（kind="gallery"，只记 URI 和大小，不复制，超系统权限上限按最久未用退还权限）
// 2. 电脑小版本下载缓存（kind="cache"，后台断点续传，超上限按最久未用清理，绝不动相册）
// 3. HTTP Range 解析与定长流（给 WebView <video>/<audio>/<img> 拖拽播放用）
final class LocalMediaEngine {
  static final long DEFAULT_MAX_CACHE_BYTES = 2L * 1024 * 1024 * 1024; // 2 GB
  static final int DEFAULT_MAX_GALLERY = 100;                          // 留出余量低于安卓 10 的 128 上限
  static final int MAX_KEY_LEN = 200;

  static final class Entry {
    String host = "", key = "", kind = "";           // kind: "gallery" | "cache"
    String uri = "";                                  // gallery 用
    String fileName = "", url = "", pin = "";         // cache 用（fileName 为随机十六进制，不从 key 推导）
    final List<String> origins = new CopyOnWriteArrayList<>(); // 这台电脑的几个地址，断了换下一个
    int originAt;
    String mime = "application/octet-stream", etag = "";
    long size = -1;
    volatile long loaded;
    volatile String state = "ready";                  // ready | queued | downloading | paused | failed | cancelled
    String error = "";                                // "" | network | http | auth | metered | storage | cancelled | file
    int status;
    volatile boolean wifiOnly = true;
    volatile int run, running;                        // 取消、重新拉换一轮
    long createdAt, updatedAt, lastUsedAt;

    String mapId() { return mapKey(host, key); }
    boolean active() { return "queued".equals(state) || "downloading".equals(state); }
  }

  static final class ByteRange {
    final long start, end, length;
    final boolean satisfiable;
    ByteRange(long start, long end, boolean satisfiable) {
      this.start = start;
      this.end = end;
      this.length = satisfiable ? (end - start + 1) : 0;
      this.satisfiable = satisfiable;
    }
  }

  // 交给 WebView 的正文。WebView 收到拦截来的回应后，会照请求里的 Range 自己再往前跳 start 个字节，并拿 available() 当文件大小算长度：
  // 所以这里从 0 起算、到 end 为止，跳多少由它说了算；它没跳就读的（将来改了做法），第一次读时自己跳到 start，两种都不会错位
  static final class RangeInputStream extends InputStream {
    private final FileInputStream in;   // null：只有头没有正文（HEAD、416）
    private final AutoCloseable extra;
    private final long start, end;
    private long pos;
    private boolean placed, closed;
    RangeInputStream(FileInputStream in, long start, long end, AutoCloseable extra) {
      this.in = in; this.start = start; this.end = end; this.extra = extra;
    }
    private void place() throws IOException {
      if (placed) return;
      placed = true;
      if (pos < start) pos = start;
      if (pos == 0) return;
      try { in.getChannel().position(pos); } catch (IOException nonSeekable) {
        for (long rem = pos; rem > 0; ) {
          long s = in.skip(rem);
          if (s > 0) rem -= s;
          else if (in.read() < 0) break;
          else rem--;
        }
      }
    }
    @Override public int available() { return (int) Math.min(Integer.MAX_VALUE, Math.max(0L, end - pos)); }
    @Override public long skip(long n) throws IOException {
      if (n <= 0) return 0;
      if (end <= 0) return n;   // 416：没有正文，也别让 WebView 当成跳不过去、整个请求报错
      long want = Math.min(n, end - pos);
      if (want <= 0) return 0;
      if (placed) want = in.skip(want);
      pos += want;
      return want;
    }
    @Override public int read() throws IOException {
      byte[] one = new byte[1];
      return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
    }
    @Override public int read(byte[] b, int off, int len) throws IOException {
      if (in == null) return -1;
      if (len == 0) return 0;
      place();
      if (pos >= end) return -1;
      int n = in.read(b, off, (int) Math.min(len, end - pos));
      if (n > 0) pos += n;
      return n;
    }
    @Override public void close() throws IOException {
      if (closed) return;
      closed = true;
      try { if (in != null) in.close(); } finally {
        if (extra != null) try { extra.close(); } catch (Exception ignored) { }
      }
    }
  }

  interface Env {
    HttpURLConnection connect(Entry e, URL url) throws Exception;
    boolean isMetered();
    void releaseUri(String uri);
    void changed(Entry e);
    void save();
    void tokenRevoked(String host, String key);
    long now();
  }

  private static final Pattern RANGE_RE = Pattern.compile("^bytes=(\\d*)-(\\d*)$", Pattern.CASE_INSENSITIVE);
  private static final Pattern CONTENT_RANGE_RE = Pattern.compile("^bytes\\s+(\\d+)-(\\d+)/(\\d+|\\*)$", Pattern.CASE_INSENSITIVE);

  final File cacheDir;
  final long maxCacheBytes;
  final int maxGallery;
  private final Env env;
  private final Map<String, Entry> entries = new LinkedHashMap<>();
  private final Map<String, HttpURLConnection> live = new LinkedHashMap<>();

  LocalMediaEngine(File cacheDir, Env env) {
    this(cacheDir, env, DEFAULT_MAX_CACHE_BYTES, DEFAULT_MAX_GALLERY);
  }

  LocalMediaEngine(File cacheDir, Env env, long maxCacheBytes, int maxGallery) {
    this.cacheDir = cacheDir;
    this.env = env;
    this.maxCacheBytes = Math.max(1024L, maxCacheBytes);
    this.maxGallery = Math.max(1, maxGallery);
  }

  static String mapKey(String host, String key) { return host + "\0" + key; }

  static boolean validKey(String key) {
    if (key == null || key.isEmpty() || key.length() > MAX_KEY_LEN) return false;
    for (int i = 0; i < key.length(); i++) {
      char c = key.charAt(i);
      if (c < 0x20 || c == 0x7f) return false;
    }
    return true;
  }

  static String hexId() {
    byte[] b = new byte[16];
    new SecureRandom().nextBytes(b);
    StringBuilder s = new StringBuilder();
    for (byte x : b) s.append(String.format("%02x", x));
    return s.toString();
  }

  // 解析单个 HTTP Range 请求头：无头或语法不认回 null（按 200 全量回）；越界回 satisfiable=false（回 416）
  static ByteRange parseRange(String header, long totalSize) {
    if (header == null || header.trim().isEmpty()) return null;
    String s = header.trim();
    if (s.indexOf(',') >= 0) return null; // 多段 Range 按 RFC 退回 200
    Matcher m = RANGE_RE.matcher(s);
    if (!m.matches()) return null;
    String a = m.group(1), b = m.group(2);
    if (a.isEmpty() && b.isEmpty()) return null;
    if (totalSize <= 0) return new ByteRange(0, -1, false);
    try {
      long start, end;
      if (a.isEmpty()) {
        long suffix = Long.parseLong(b);
        if (suffix <= 0) return new ByteRange(0, -1, false);
        start = Math.max(0L, totalSize - suffix);
        end = totalSize - 1;
      } else {
        start = Long.parseLong(a);
        if (start >= totalSize) return new ByteRange(0, -1, false);
        end = b.isEmpty() ? (totalSize - 1) : Math.min(Long.parseLong(b), totalSize - 1);
        if (end < start) return new ByteRange(0, -1, false);
      }
      return new ByteRange(start, end, true);
    } catch (NumberFormatException e) {
      return null;
    }
  }

  File fileOf(Entry e) { return e == null || e.fileName.isEmpty() ? null : new File(cacheDir, e.fileName); }
  File partOf(Entry e) { return e == null || e.fileName.isEmpty() ? null : new File(cacheDir, e.fileName + ".part"); }

  synchronized void restore(List<Entry> loaded) {
    entries.clear();
    java.util.HashSet<String> keepFiles = new java.util.HashSet<>();
    for (Entry e : loaded) {
      if (e == null || e.host.isEmpty() || !validKey(e.key)) continue;
      if ("downloading".equals(e.state) || "queued".equals(e.state)) {
        e.state = "paused";
        e.error = "";
        File part = partOf(e);
        e.loaded = part != null && part.isFile() ? part.length() : 0;
      }
      entries.put(e.mapId(), e);
      if ("cache".equals(e.kind) && !e.fileName.isEmpty()) {
        keepFiles.add(e.fileName);
        keepFiles.add(e.fileName + ".part");
      }
    }
    // 清理未被引用的孤儿缓存文件和残留 .part
    File[] existing = cacheDir.isDirectory() ? cacheDir.listFiles() : null;
    if (existing != null) {
      for (File f : existing) if (f.isFile() && !keepFiles.contains(f.getName())) f.delete();
    }
  }

  synchronized List<Entry> snapshotAll() { return new ArrayList<>(entries.values()); }

  synchronized Entry get(String host, String key) { return entries.get(mapKey(host, key)); }

  synchronized boolean usesUri(String uri) {
    if (uri == null || uri.isEmpty()) return false;
    for (Entry e : entries.values()) if ("gallery".equals(e.kind) && uri.equals(e.uri)) return true;
    return false;
  }

  synchronized List<Entry> list(String host) {
    List<Entry> out = new ArrayList<>();
    for (Entry e : entries.values()) if (e.host.equals(host)) out.add(e);
    return out;
  }

  synchronized long totalCacheBytes() {
    long total = 0;
    for (Entry e : entries.values()) {
      if (!"cache".equals(e.kind)) continue;
      File f = fileOf(e);
      if (f != null && f.isFile()) total += f.length();
      File p = partOf(e);
      if (p != null && p.isFile()) total += p.length();
    }
    return total;
  }

  // 登记相册原片：若同 key 之前是下载缓存，先清掉旧缓存文件
  Entry keepGallery(String host, String key, String uri, long size, String mime) {
    if (!validKey(key)) throw new IllegalArgumentException("bad key");
    if (uri == null || uri.isEmpty()) throw new IllegalArgumentException("bad uri");
    List<String> toRelease = new ArrayList<>();
    Entry e;
    synchronized (this) {
      String id = mapKey(host, key);
      Entry prev = entries.get(id);
      if (prev != null) {
        abortLocked(prev);
        if ("cache".equals(prev.kind)) deleteFiles(prev);
        else if ("gallery".equals(prev.kind) && !prev.uri.equals(uri)) toRelease.add(prev.uri);
        env.tokenRevoked(prev.host, prev.key);
      }
      long now = env.now();
      e = new Entry();
      e.host = host;
      e.key = key;
      e.kind = "gallery";
      e.uri = uri;
      e.size = size;
      e.loaded = Math.max(0L, size);
      e.mime = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
      e.state = "ready";
      e.createdAt = now;
      e.updatedAt = now;
      e.lastUsedAt = now;
      entries.put(id, e);
      collectGalleryEvictionsLocked(id, toRelease);
    }
    for (String u : toRelease) if (!usesUri(u)) env.releaseUri(u);
    env.save();
    return e;
  }

  // 系统长期权限满时主动腾出一个最久未用的相册登记
  boolean evictOneGallery(String protectHost, String protectKey) {
    String protectId = mapKey(protectHost, protectKey);
    String releasedUri = null;
    Entry victim = null;
    synchronized (this) {
      for (Entry e : entries.values()) {
        if (!"gallery".equals(e.kind) || e.mapId().equals(protectId)) continue;
        if (victim == null || e.lastUsedAt < victim.lastUsedAt) victim = e;
      }
      if (victim == null) return false;
      entries.remove(victim.mapId());
      releasedUri = victim.uri;
    }
    env.tokenRevoked(victim.host, victim.key);
    if (releasedUri != null && !usesUri(releasedUri)) env.releaseUri(releasedUri);
    env.save();
    return true;
  }

  private void collectGalleryEvictionsLocked(String protectId, List<String> toRelease) {
    while (distinctGalleryUrisLocked() > maxGallery) {
      Entry oldest = null;
      for (Entry e : entries.values()) {
        if (!"gallery".equals(e.kind) || e.mapId().equals(protectId)) continue;
        if (oldest == null || e.lastUsedAt < oldest.lastUsedAt) oldest = e;
      }
      if (oldest == null) break;
      entries.remove(oldest.mapId());
      env.tokenRevoked(oldest.host, oldest.key);
      toRelease.add(oldest.uri);
    }
  }

  private int distinctGalleryUrisLocked() {
    java.util.HashSet<String> set = new java.util.HashSet<>();
    for (Entry e : entries.values()) if ("gallery".equals(e.kind) && !e.uri.isEmpty()) set.add(e.uri);
    return set.size();
  }

  static final class Prepared {
    final Entry entry;
    final boolean shouldStart;
    Prepared(Entry e, boolean s) { entry = e; shouldStart = s; }
  }

  // 登记或续传电脑小版本：仅在状态新转入 queued 时 shouldStart=true，避免重复入队
  Prepared prepareFetchWithFlag(String host, String pin, List<String> origins, String key, String url, String mime, boolean wifiOnly) {
    if (!validKey(key)) throw new IllegalArgumentException("bad key");
    if (url == null || url.isEmpty()) throw new IllegalArgumentException("bad url");
    String releaseUri = null;
    Entry e;
    boolean shouldStart = false;
    synchronized (this) {
      String id = mapKey(host, key);
      Entry prev = entries.get(id);
      long now = env.now();
      if (prev != null && "cache".equals(prev.kind) && url.equals(prev.url)) {
        // 已经下好且文件完好：直接复用
        File f = fileOf(prev);
        if ("ready".equals(prev.state) && f != null && f.isFile() && (prev.size < 0 || f.length() == prev.size)) {
          prev.lastUsedAt = now;
          return new Prepared(prev, false);
        }
        // 正在下或已在排队：更新 wifiOnly 设置，不重复入队
        if (prev.active()) {
          prev.wifiOnly = wifiOnly;
          return new Prepared(prev, false);
        }
        // 续传：保留原来的 fileName 和 .part
        e = prev;
        e.pin = pin == null ? "" : pin;
        e.origins.clear();
        if (origins != null) e.origins.addAll(origins);
        if (mime != null && !mime.isEmpty()) e.mime = mime;
        e.wifiOnly = wifiOnly;
        File part = partOf(e);
        e.loaded = part != null && part.isFile() ? part.length() : 0;
        e.run++;
        e.updatedAt = now;
        e.lastUsedAt = now;
      } else {
        if (prev != null) {
          abortLocked(prev);
          if ("cache".equals(prev.kind)) deleteFiles(prev);
          else if ("gallery".equals(prev.kind)) releaseUri = prev.uri;
          env.tokenRevoked(prev.host, prev.key);
        }
        e = new Entry();
        e.host = host;
        e.key = key;
        e.kind = "cache";
        e.fileName = hexId();
        e.url = url;
        e.pin = pin == null ? "" : pin;
        if (origins != null) e.origins.addAll(origins);
        e.mime = (mime == null || mime.isEmpty()) ? "application/octet-stream" : mime;
        e.wifiOnly = wifiOnly;
        e.size = -1;
        e.loaded = 0;
        e.createdAt = now;
        e.updatedAt = now;
        e.lastUsedAt = now;
        entries.put(id, e);
      }
      if (wifiOnly && env.isMetered()) {
        e.state = "paused";
        e.error = "metered";
      } else {
        e.state = "queued";
        e.error = "";
        e.status = 0;
        shouldStart = true;
      }
    }
    if (releaseUri != null && !usesUri(releaseUri)) env.releaseUri(releaseUri);
    env.save();
    env.changed(e);
    return new Prepared(e, shouldStart);
  }

  Entry prepareFetch(String host, String pin, List<String> origins, String key, String url, String mime, boolean wifiOnly) {
    return prepareFetchWithFlag(host, pin, origins, key, url, mime, wifiOnly).entry;
  }

  void fetchOnce(Entry e) {
    final int myRun;
    boolean pausedMetered = false;
    synchronized (this) {
      if (entries.get(e.mapId()) != e || !"queued".equals(e.state)) return;
      if (e.wifiOnly && env.isMetered()) {
        e.state = "paused";
        e.error = "metered";
        e.updatedAt = env.now();
        pausedMetered = true;
        myRun = e.run;
      } else {
        myRun = e.run;
        e.running = myRun;
        e.state = "downloading";
        e.error = "";
        e.status = 0;
        e.updatedAt = env.now();
      }
    }
    if (pausedMetered) {
      env.save();
      env.changed(e);
      return;
    }
    env.changed(e);

    if (!cacheDir.isDirectory() && !cacheDir.mkdirs()) {
      finishFetch(e, myRun, "failed", "storage", 0);
      return;
    }

    File part = partOf(e);
    File dest = fileOf(e);
    boolean retried416 = false;
    int originTries = 0;
    int maxOriginTries = Math.max(1, e.origins.size());
    while (true) {
      if (stale(e, myRun)) { cleanupIfDropped(e, part); return; }
      if (e.wifiOnly && env.isMetered()) {
        finishFetch(e, myRun, "paused", "metered", 0);
        return;
      }
      long existing = part.isFile() ? part.length() : 0L;
      HttpURLConnection c = null;
      try {
        URL u = targetUrl(e);
        c = env.connect(e, u);
        c.setInstanceFollowRedirects(false);
        c.setConnectTimeout(15000);
        c.setReadTimeout(30000);
        c.setRequestMethod("GET");
        if (existing > 0) {
          c.setRequestProperty("Range", "bytes=" + existing + "-");
          if (e.etag != null && !e.etag.isEmpty()) c.setRequestProperty("If-Range", e.etag);
        }
        synchronized (this) {
          if (stale(e, myRun)) { closeQuiet(c); cleanupIfDropped(e, part); return; }
          live.put(e.mapId(), c);
        }
        int code = c.getResponseCode();
        if (stale(e, myRun)) { cleanupIfDropped(e, part); return; }
        if (code == 416 && existing > 0 && !retried416) {
          retried416 = true;
          closeQuiet(c);
          part.delete();
          e.etag = "";
          e.loaded = 0;
          continue;
        }
        if (code == 401 || code == 403) { finishFetch(e, myRun, "failed", "auth", code); return; }
        if (code != 200 && code != 206) { finishFetch(e, myRun, "failed", "http", code); return; }

        boolean append = false;
        long total = -1;
        if (code == 206) {
          String cr = c.getHeaderField("Content-Range");
          Matcher m = cr == null ? null : CONTENT_RANGE_RE.matcher(cr.trim());
          if (m != null && m.matches()) {
            long rangeStart = Long.parseLong(m.group(1));
            if (rangeStart == existing) {
              // 电脑上的文件换过了（标记对不上）：接在旧的后面会拼出坏文件，从头下
              String now = c.getHeaderField("ETag");
              if (now == null || now.isEmpty()) now = c.getHeaderField("Last-Modified");
              append = e.etag == null || e.etag.isEmpty() || now == null || now.isEmpty() || e.etag.equals(now.trim());
              if (append && !"*".equals(m.group(3))) total = Long.parseLong(m.group(3));
            }
          }
          if (!append) {
            // 服务端回了不匹配的 206：清掉 .part 从头再试一次
            if (!retried416) {
              retried416 = true;
              closeQuiet(c);
              part.delete();
              e.etag = "";
              e.loaded = 0;
              continue;
            }
            finishFetch(e, myRun, "failed", "http", code);
            return;
          }
        } else {
          long cl = c.getContentLengthLong();
          if (cl >= 0) total = cl;
        }

        String ct = c.getContentType();
        if (ct != null && !ct.isEmpty()) {
          String baseMime = ct.split(";")[0].trim();
          if (!baseMime.isEmpty() && !"application/octet-stream".equalsIgnoreCase(baseMime)) e.mime = baseMime;
        }
        String etag = c.getHeaderField("ETag");
        if (etag == null || etag.isEmpty()) etag = c.getHeaderField("Last-Modified");
        if (etag != null && !etag.isEmpty()) e.etag = etag.trim();
        if (total >= 0) e.size = total;
        e.loaded = append ? existing : 0;

        byte[] buf = new byte[64 * 1024];
        long lastNotify = env.now();
        long sinceMeterCheck = 0;
        try (InputStream in = c.getInputStream(); FileOutputStream out = new FileOutputStream(part, append)) {
          for (int n; (n = in.read(buf)) > 0; ) {
            if (stale(e, myRun)) { cleanupIfDropped(e, part); return; }
            sinceMeterCheck += n;
            if (e.wifiOnly && sinceMeterCheck >= 256 * 1024) {
              sinceMeterCheck = 0;
              if (env.isMetered()) {
                out.flush();
                finishFetch(e, myRun, "paused", "metered", 0);
                return;
              }
            }
            out.write(buf, 0, n);
            e.loaded += n;
            long now = env.now();
            if (now - lastNotify >= 300) {
              lastNotify = now;
              e.updatedAt = now;
              env.changed(e);
            }
          }
          out.getFD().sync();
        }
        if (stale(e, myRun)) { cleanupIfDropped(e, part); return; }
        if (e.size >= 0 && e.loaded < e.size) {
          // 流提前断了：留着 .part 下次续传
          finishFetch(e, myRun, "failed", "network", code);
          return;
        }
        if (dest.exists()) dest.delete();
        if (!part.renameTo(dest)) {
          finishFetch(e, myRun, "failed", "storage", code);
          return;
        }
        synchronized (this) {
          if (stale(e, myRun)) { dest.delete(); return; }
          e.size = dest.length();
          e.loaded = e.size;
          e.state = "ready";
          e.error = "";
          e.status = code;
          e.updatedAt = env.now();
          e.lastUsedAt = e.updatedAt;
          evictCacheLocked(e.mapId());
        }
        env.save();
        env.changed(e);
        return;
      } catch (Exception ex) {
        if (stale(e, myRun)) { cleanupIfDropped(e, part); return; }
        e.originAt++;
        originTries++;
        if (originTries < maxOriginTries && !e.origins.isEmpty()) continue;
        finishFetch(e, myRun, "failed", "network", 0);
        return;
      } finally {
        synchronized (this) {
          if (live.get(e.mapId()) == c) live.remove(e.mapId());
        }
        closeQuiet(c);
      }
    }
  }

  private void cleanupIfDropped(Entry e, File part) {
    boolean dropped;
    synchronized (this) { dropped = entries.get(e.mapId()) != e; }
    if (dropped && part != null && part.exists()) part.delete();
  }

  private void finishFetch(Entry e, int myRun, String state, String error, int status) {
    synchronized (this) {
      if (stale(e, myRun)) return;
      e.state = state;
      e.error = error;
      e.status = status;
      e.updatedAt = env.now();
    }
    env.save();
    env.changed(e);
  }

  private boolean stale(Entry e, int myRun) {
    synchronized (this) {
      return entries.get(e.mapId()) != e || e.run != myRun || "cancelled".equals(e.state);
    }
  }

  private URL targetUrl(Entry e) throws Exception {
    URL u = new URL(e.url);
    if (e.origins.isEmpty()) return u;
    String origin = e.origins.get(Math.floorMod(e.originAt, e.origins.size()));
    return new URL(origin + u.getFile());
  }

  // 只清理 App 自己下载的缓存，按最久没用淘汰；绝不动相册原片、不动正在下的、不动刚用/刚下好的
  void evictCacheLocked(String protectId) {
    long total = totalCacheBytes();
    if (total <= maxCacheBytes) return;
    List<Entry> candidates = new ArrayList<>();
    for (Entry e : entries.values()) {
      if (!"cache".equals(e.kind) || e.mapId().equals(protectId) || e.active()) continue;
      candidates.add(e);
    }
    Collections.sort(candidates, Comparator.comparingLong(a -> a.lastUsedAt));
    for (Entry victim : candidates) {
      if (total <= maxCacheBytes) break;
      long freed = fileLen(fileOf(victim)) + fileLen(partOf(victim));
      deleteFiles(victim);
      entries.remove(victim.mapId());
      env.tokenRevoked(victim.host, victim.key);
      total -= freed;
    }
  }

  Entry cancel(String host, String key) {
    Entry e;
    synchronized (this) {
      e = entries.get(mapKey(host, key));
      if (e == null || !"cache".equals(e.kind)) return null;
      if ("ready".equals(e.state)) return e;
      e.run++;
      e.state = "cancelled";
      e.error = "";
      e.updatedAt = env.now();
      abortLocked(e);
    }
    env.save();
    env.changed(e);
    return e;
  }

  boolean drop(String host, String key) {
    String releaseUri = null;
    synchronized (this) {
      String id = mapKey(host, key);
      Entry e = entries.remove(id);
      if (e == null) return false;
      e.run++;
      abortLocked(e);
      if ("cache".equals(e.kind)) deleteFiles(e);
      else if ("gallery".equals(e.kind)) releaseUri = e.uri;
    }
    env.tokenRevoked(host, key);
    if (releaseUri != null && !usesUri(releaseUri)) env.releaseUri(releaseUri);
    env.save();
    return true;
  }

  void dropHost(String host) { drop(host, false); }
  // 只清从电脑下来的小版本，相册原片的登记留着
  void dropCache(String host) { drop(host, true); }
  private void drop(String host, boolean cacheOnly) {
    List<String> toRelease = new ArrayList<>();
    List<String> droppedKeys = new ArrayList<>();
    synchronized (this) {
      for (Iterator<Entry> it = entries.values().iterator(); it.hasNext(); ) {
        Entry e = it.next();
        if (!e.host.equals(host) || (cacheOnly && !"cache".equals(e.kind))) continue;
        it.remove();
        e.run++;
        abortLocked(e);
        droppedKeys.add(e.key);
        if ("cache".equals(e.kind)) deleteFiles(e);
        else if ("gallery".equals(e.kind)) toRelease.add(e.uri);
      }
    }
    for (String k : droppedKeys) env.tokenRevoked(host, k);
    for (String u : toRelease) if (!usesUri(u)) env.releaseUri(u);
    if (!droppedKeys.isEmpty()) env.save();
  }

  synchronized void touch(Entry e) {
    if (e != null) e.lastUsedAt = env.now();
  }

  private void abortLocked(Entry e) {
    HttpURLConnection c = live.remove(e.mapId());
    if (c != null) new Thread(() -> closeQuiet(c)).start();
  }

  private void deleteFiles(Entry e) {
    File f = fileOf(e);
    if (f != null && f.exists()) f.delete();
    File p = partOf(e);
    if (p != null && p.exists()) p.delete();
  }

  private static long fileLen(File f) { return f != null && f.isFile() ? f.length() : 0L; }

  private static void closeQuiet(HttpURLConnection c) {
    if (c != null) try { c.disconnect(); } catch (Throwable ignored) { }
  }
}
