package local.catbox.workbench;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Timer;
import java.util.TimerTask;
import java.util.concurrent.CopyOnWriteArrayList;

// 一个文件往电脑传的全过程（不碰安卓接口，方便单测）：一次尝试、清理没传成的那一份、要不要再试。
// 地址、请求头里的 {nonce} 每次尝试换一个新的；没传成的那个编号交给清理请求告诉电脑别留。
final class UploadEngine {
  static final int BODY_MAX = 64 * 1024;
  static final int FULL_TRIES = 8;                       // 整个发完了电脑还回可重试的错，最多传这么多遍
  private static final long[] BACKOFF = { 2000, 5000, 10000, 20000, 30000, 60000 };

  static final class Request {
    String url = "", method = "POST";
    final Map<String, String> headers = new LinkedHashMap<>();
  }

  static final class Task {
    String id = "", host = "", pin = "", tag = "", data = "", name = "", mime = "", uri = "";
    long size = -1;
    final Request send = new Request();
    Request abort;                                       // 可没有
    final List<String> origins = new ArrayList<>();       // 这台电脑的几个地址（协议://主机:端口），断了换下一个
    int originAt;
    long giveUpMs = 30 * 60000L, replyMs = 120000;
    volatile String state = "queued";                    // queued uploading waiting done failed cancelled
    String error = "";                                   // file network stalled auth http host expired
    int status, attempt, fails, fullFails;
    volatile int run, running;                           // 取消、重试换一轮；还在跑的旧那次回来的结果不认
    volatile boolean removed;                            // 页面收掉了：不再列出来
    String body = "", nonce = "";
    volatile long loaded;
    long best, failingSince, nextAt, createdAt, updatedAt;
    final List<String> drops = new CopyOnWriteArrayList<>(); // 还没告诉电脑别留的编号
    long dropsSince;

    boolean finished() { return state.equals("done") || state.equals("failed") || state.equals("cancelled"); }
  }

  interface Env {
    InputStream open(Task t) throws Exception;
    // 建好连接（认证书指纹、带配对凭据）；请求头由引擎来加
    HttpURLConnection connect(Task t, URL url) throws Exception;
    void progress(Task t);
    long now();
  }

  private final Env env;
  private final long stallMs;
  private volatile HttpURLConnection live;
  private volatile Task current;
  private volatile boolean stalled;

  UploadEngine(Env env, long stallMs) { this.env = env; this.stallMs = stallMs; }

  static String nonce() {
    byte[] b = new byte[16];
    new SecureRandom().nextBytes(b);
    StringBuilder s = new StringBuilder();
    for (byte x : b) s.append(String.format("%02x", x));
    return s.toString();
  }

  static String originOf(URL u) {
    return u.getProtocol() + "://" + u.getHost().toLowerCase(Locale.ROOT) + ":" + (u.getPort() < 0 ? u.getDefaultPort() : u.getPort());
  }

  // 页面能自己定的请求头：凭据、来源、长度这些由 App 管，带换行的不收
  static boolean headerOk(String k, String v) {
    if (k == null || v == null || !k.matches("[A-Za-z0-9\\-]{1,64}") || v.length() > 2000) return false;
    for (int i = 0; i < v.length(); i++) { char c = v.charAt(i); if (c != '\t' && (c < 0x20 || c > 0x7e)) return false; }
    String low = k.toLowerCase(Locale.ROOT);
    return !low.matches("cookie2?|host|origin|referer|content-length|transfer-encoding|connection|expect|upgrade|te|trailer|proxy-.*");
  }

  private URL target(Task t, String template, String nonce) throws Exception {
    URL u = new URL(template.replace("{nonce}", nonce));
    if (t.origins.isEmpty()) return u;
    return new URL(t.origins.get(Math.floorMod(t.originAt, t.origins.size())) + u.getFile());
  }

  private HttpURLConnection prepare(Task t, Request r, String nonce) throws Exception {
    URL url = target(t, r.url, nonce);
    HttpURLConnection c = env.connect(t, url);
    c.setInstanceFollowRedirects(false);   // 跟着跳就可能带着凭据跳到别处
    c.setConnectTimeout(15000);
    c.setRequestMethod(r.method);
    for (Map.Entry<String, String> h : r.headers.entrySet()) c.setRequestProperty(h.getKey(), h.getValue().replace("{nonce}", nonce));
    c.setRequestProperty("Origin", originOf(url).replaceAll(url.getProtocol().equals("https") ? ":443$" : ":80$", ""));
    return c;
  }

  // 并发断开连接时 JDK 的 HttpURLConnection.disconnect() 可能抛 NPE，统一兜底
  private static void close(HttpURLConnection c) {
    if (c != null) try { c.disconnect(); } catch (Throwable ignored) { }
  }

  // 正在传的这个不要了（取消、换掉）：断开连接，传的那个线程马上出来
  void abort(Task t) {
    HttpURLConnection c = live;
    if (current == t && c != null) new Thread(() -> close(c)).start();   // 可能在界面线程上调的，关连接不能在那儿做
  }

  synchronized void cancel(Task t) {
    if (t.finished() && !t.state.equals("failed")) return;
    if (t.state.equals("uploading")) queueDrop(t, t.nonce);
    t.run++;
    t.state = "cancelled";
    t.error = "";
    t.updatedAt = env.now();
  }

  // 失败、取消过的重新排队
  synchronized void retry(Task t) {
    if (!t.state.equals("failed") && !t.state.equals("cancelled")) return;
    t.state = "queued"; t.error = ""; t.status = 0; t.body = ""; t.loaded = 0; t.best = 0;
    t.run++; t.fullFails = 0; t.fails = 0; t.failingSince = 0; t.nextAt = 0; t.createdAt = t.updatedAt = env.now();
  }

  // 这一次尝试已经不算数了（取消过，或取消后又重试了）
  private static boolean stale(Task t) { return t.state.equals("cancelled") || t.run != t.running; }

  synchronized void queueDrop(Task t, String nonce) {
    if (t.abort == null || nonce.isEmpty() || t.drops.contains(nonce)) return;
    if (t.drops.isEmpty()) t.dropsSince = env.now();
    t.drops.add(nonce);
  }

  // 把欠着的清理请求发出去；都发到了回 true。电脑回了话（不管什么状态）就算到了，连不上才留着
  boolean flushDrops(Task t) {
    if (t.abort == null) return true;
    List<String> pending;
    synchronized (this) { pending = new ArrayList<>(t.drops); }
    for (String n : pending) {
      try {
        HttpURLConnection c = prepare(t, t.abort, n);
        c.setReadTimeout(15000);
        if (!c.getRequestMethod().equals("GET") && !c.getRequestMethod().equals("DELETE")) { c.setDoOutput(true); c.setFixedLengthStreamingMode(0); c.getOutputStream().close(); }
        int code = c.getResponseCode();
        close(c);
        if (code >= 500) return false;
        synchronized (this) { t.drops.remove(n); }
      } catch (Exception e) { t.originAt++; return false; }
    }
    return true;
  }

  void attempt(final Task t) {
    synchronized (this) {
      if (t.finished()) return;
      t.running = t.run;
      t.state = "uploading"; t.error = ""; t.status = 0; t.loaded = 0; t.attempt++;
      t.nonce = nonce(); t.updatedAt = env.now();
    }
    env.progress(t);
    final long[] last = { System.nanoTime() };
    final boolean[] sending = { true };
    stalled = false;
    Timer watch = new Timer(true);
    InputStream in = null;
    HttpURLConnection c = null;
    try {
      try { in = env.open(t); if (in == null) throw new IOException("no stream"); }
      catch (Exception e) { fail(t, "file"); return; }
      c = prepare(t, t.send, t.nonce);
      c.setReadTimeout((int) Math.min(t.replyMs, Integer.MAX_VALUE));
      c.setDoOutput(true);
      if (t.size >= 0) c.setFixedLengthStreamingMode(t.size); else c.setChunkedStreamingMode(64 * 1024);
      current = t; live = c;
      if (stale(t)) return;
      // 写是没有超时的：网络悄悄断了会一直卡着，这么久没写出去就自己断开
      final HttpURLConnection conn = c;
      long tick = Math.max(50, stallMs / 4);
      watch.schedule(new TimerTask() { @Override public void run() {
        if (sending[0] && System.nanoTime() - last[0] > stallMs * 1000000L) { stalled = true; close(conn); }
      } }, tick, tick);
      byte[] buf = new byte[64 * 1024];
      boolean readFailed = false;
      try (OutputStream out = c.getOutputStream()) {
        while (true) {
          int n;
          try { n = in.read(buf); } catch (IOException e) { readFailed = true; throw e; }
          if (n < 0) break;
          if (stale(t) || stalled) throw new IOException("aborted");
          // 文件变大了：再往下写会超过报过去的长度，当网络错的话要白白重试半小时
          if (t.size >= 0 && t.loaded + n > t.size) { readFailed = true; throw new IOException("size changed"); }
          out.write(buf, 0, n);
          last[0] = System.nanoTime();
          t.loaded += n;
          env.progress(t);
        }
        if (t.size >= 0 && t.loaded != t.size) { readFailed = true; throw new IOException("size changed"); }
      } catch (IOException e) {
        if (readFailed) { close(c); fail(t, "file"); return; }
        // 电脑没读完就回了话（比如直接拒收）：照它回的算
        if (stale(t) || stalled || !replied(t, c)) throw e;
        return;
      }
      sending[0] = false;
      finish(t, c.getResponseCode(), c);
    } catch (Exception e) {
      again(t, stalled ? "stalled" : "network");
    } finally {
      watch.cancel();
      live = null; current = null;
      if (in != null) try { in.close(); } catch (IOException ignored) { }
      close(c);
      if (stale(t)) queueDrop(t, t.nonce);
      t.updatedAt = env.now();
      env.progress(t);
    }
  }

  private boolean replied(Task t, HttpURLConnection c) {
    try { int code = c.getResponseCode(); if (code < 300) return false; finish(t, code, c); return true; }
    catch (Exception e) { return false; }
  }

  private void finish(Task t, int code, HttpURLConnection c) throws IOException {
    String body = "";
    try (InputStream r = code >= 400 ? c.getErrorStream() : c.getInputStream()) {
      if (r != null) {
        ByteArrayOutputStream o = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        for (int n; o.size() < BODY_MAX && (n = r.read(buf)) > 0; ) o.write(buf, 0, Math.min(n, BODY_MAX - o.size()));
        body = o.toString("UTF-8");
      }
    } catch (IOException e) { if (code < 300) throw e; }
    synchronized (this) {
      if (stale(t)) return;
      t.status = code; t.body = body;
      if (code >= 200 && code < 300) { t.state = "done"; return; }
    }
    if (code == 408 || code == 429 || code >= 500) again(t, "http");
    else fail(t, code == 401 || code == 403 ? "auth" : "http");
  }

  private synchronized void fail(Task t, String why) {
    if (stale(t)) return;
    t.state = "failed"; t.error = why; t.updatedAt = env.now();
  }

  // 没传成但值得再试：清理这一份，过一会儿换个编号从头传；一直传不上超过 giveUpMs 才算失败
  private synchronized void again(Task t, String why) {
    if (stale(t)) return;
    queueDrop(t, t.nonce);
    // 比如电脑磁盘满了：每遍都把整个文件发完才回错，半小时里反复重发太费流量
    if (why.equals("http") && t.size > 0 && t.loaded >= t.size && ++t.fullFails >= FULL_TRIES) { fail(t, why); return; }
    long now = env.now();
    if (t.loaded > t.best) { t.best = t.loaded; t.failingSince = now; t.fails = 0; }   // 比哪次都传得远：重新计时
    if (t.failingSince == 0) t.failingSince = now;
    if (why.equals("network")) t.originAt++;
    if (now - t.failingSince >= t.giveUpMs) { fail(t, why); return; }
    t.state = "waiting"; t.error = why;
    t.nextAt = now + BACKOFF[Math.min(t.fails++, BACKOFF.length - 1)];
  }
}
