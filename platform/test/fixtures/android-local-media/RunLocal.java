package local.catbox.workbench;

import java.io.File;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

// 单测驱动：直接编译运行 LocalMediaEngine，对着假电脑验证 Range、断点续传、计费网、LRU 淘汰和电脑隔离
public final class RunLocal {
  static void eq(Object a, Object b, String msg) {
    if (a == null ? b != null : !a.equals(b)) throw new AssertionError(msg + ": got=" + a + " want=" + b);
  }
  static void check(boolean ok, String msg) { if (!ok) throw new AssertionError(msg); }

  public static void main(String[] args) throws Exception {
    String mode = args[0];
    if ("range".equals(mode)) {
      testRange();
    } else if ("gallery".equals(mode)) {
      testGallery(new File(args[1]));
    } else if ("fetch".equals(mode)) {
      testFetch(new File(args[1]), args[2]);
    } else {
      throw new IllegalArgumentException("unknown mode: " + mode);
    }
    System.out.println("ok");
  }

  private static void testRange() throws Exception {
    eq(LocalMediaEngine.parseRange(null, 1000), null, "null header");
    eq(LocalMediaEngine.parseRange("bytes=0-10, 20-30", 1000), null, "multi range");
    eq(LocalMediaEngine.parseRange("items=0-10", 1000), null, "bad unit");

    LocalMediaEngine.ByteRange r1 = LocalMediaEngine.parseRange("bytes=0-", 1000);
    check(r1 != null && r1.satisfiable && r1.start == 0 && r1.end == 999 && r1.length == 1000, "open end");

    LocalMediaEngine.ByteRange r2 = LocalMediaEngine.parseRange("bytes=100-199", 1000);
    check(r2 != null && r2.satisfiable && r2.start == 100 && r2.end == 199 && r2.length == 100, "closed");

    LocalMediaEngine.ByteRange r3 = LocalMediaEngine.parseRange("bytes=-50", 1000);
    check(r3 != null && r3.satisfiable && r3.start == 950 && r3.end == 999 && r3.length == 50, "suffix");

    LocalMediaEngine.ByteRange r4 = LocalMediaEngine.parseRange("bytes=500-99999", 1000);
    check(r4 != null && r4.satisfiable && r4.start == 500 && r4.end == 999 && r4.length == 500, "clamped");

    LocalMediaEngine.ByteRange r5 = LocalMediaEngine.parseRange("bytes=1000-", 1000);
    check(r5 != null && !r5.satisfiable, "past eof");

    LocalMediaEngine.ByteRange r6 = LocalMediaEngine.parseRange("bytes=-0", 1000);
    check(r6 != null && !r6.satisfiable, "zero suffix");

    AtomicBoolean closed = new AtomicBoolean(false);
    File f = File.createTempFile("range", ".bin");
    try (java.io.FileOutputStream o = new java.io.FileOutputStream(f)) { o.write(new byte[] { 10, 20, 30, 40, 50 }); }
    // WebView 的做法：拿 available() 当文件大小，照 Range 跳到起点再读
    try (LocalMediaEngine.RangeInputStream in = new LocalMediaEngine.RangeInputStream(new java.io.FileInputStream(f), 1, 4, () -> closed.set(true))) {
      eq(in.available(), 4, "size up to range end");
      eq(in.skip(1), 1L, "webview skips to start");
      eq(in.available(), 3, "left after skip");
      byte[] buf = new byte[10];
      eq(in.read(buf), 3, "bounded read");
      eq(buf[0], (byte) 20, "starts at range start");
      eq(buf[2], (byte) 40, "stops at range end");
      eq(in.read(), -1, "eof after bound");
    }
    check(closed.get(), "extra resource closed");
    // 没先跳就读的：自己落到起点，不会给错位的内容
    try (LocalMediaEngine.RangeInputStream in = new LocalMediaEngine.RangeInputStream(new java.io.FileInputStream(f), 3, 5, null)) {
      eq(in.read(), 40, "self placed");
      eq(in.read(), 50, "next");
      eq(in.read(), -1, "end");
    }
    // HEAD：有大小、没正文；416：跳得过去、没正文
    try (LocalMediaEngine.RangeInputStream in = new LocalMediaEngine.RangeInputStream(null, 0, 5, null)) { eq(in.available(), 5, "head size"); eq(in.read(), -1, "head body"); }
    try (LocalMediaEngine.RangeInputStream in = new LocalMediaEngine.RangeInputStream(null, 0, 0, null)) { eq(in.skip(9), 9L, "416 skip"); eq(in.read(), -1, "416 body"); }
    f.delete();
  }

  private static void testGallery(File dir) {
    List<String> released = new ArrayList<>();
    List<String> revoked = new ArrayList<>();
    AtomicLong clock = new AtomicLong(1000);
    LocalMediaEngine eng = new LocalMediaEngine(dir, new LocalMediaEngine.Env() {
      @Override public HttpURLConnection connect(LocalMediaEngine.Entry e, URL url) throws Exception { return (HttpURLConnection) url.openConnection(); }
      @Override public boolean isMetered() { return false; }
      @Override public void releaseUri(String uri) { released.add(uri); }
      @Override public void changed(LocalMediaEngine.Entry e) { }
      @Override public void save() { }
      @Override public void tokenRevoked(String host, String key) { revoked.add(host + ":" + key); }
      @Override public long now() { return clock.addAndGet(10); }
    }, 1024 * 1024, 3);

    eng.keepGallery("hostA", "k1", "content://media/1", 100, "video/mp4");
    eng.keepGallery("hostA", "k2", "content://media/2", 200, "video/mp4");
    eng.keepGallery("hostB", "k1", "content://media/1", 100, "video/mp4"); // 另一台电脑也登记同一 URI

    eq(eng.list("hostA").size(), 2, "hostA count");
    eq(eng.list("hostB").size(), 1, "hostB count");
    check(eng.get("hostB", "k2") == null, "host isolation");

    // 摸一下 k1，让 k2 成为最久未用
    eng.touch(eng.get("hostA", "k1"));
    eng.keepGallery("hostA", "k3", "content://media/3", 300, "video/mp4");
    eng.keepGallery("hostA", "k4", "content://media/4", 400, "video/mp4");
    // distinctGalleryUris 上限 3：k2（uri 2）最久未用应被淘汰并还权限
    check(eng.get("hostA", "k2") == null, "k2 evicted");
    check(released.contains("content://media/2"), "uri 2 released");
    check(revoked.contains("hostA:k2"), "k2 token revoked");

    // 删掉 hostA 的 k1：因为 hostB 还在用 content://media/1，不能还权限
    released.clear();
    check(eng.drop("hostA", "k1"), "drop hostA k1");
    check(released.isEmpty(), "shared uri kept while hostB uses it");

    // 移除 hostB：现在无人使用 content://media/1，应还权限；hostA 的 k3/k4 仍在
    eng.dropCache("hostB");
    eq(eng.list("hostB").size(), 1, "dropCache keeps gallery entries");
    eng.dropHost("hostB");
    check(released.contains("content://media/1"), "uri 1 released after hostB dropped");
    eq(eng.list("hostB").size(), 0, "hostB empty");
    eq(eng.list("hostA").size(), 2, "hostA intact");
  }

  private static void testFetch(File dir, String base) throws Exception {
    AtomicBoolean metered = new AtomicBoolean(false);
    AtomicLong clock = new AtomicLong(1000);
    List<String> events = new ArrayList<>();
    List<String> revoked = new ArrayList<>();
    // 缓存上限设 700 KB，方便测 3 个 300 KB 文件的 LRU 淘汰
    LocalMediaEngine eng = new LocalMediaEngine(dir, new LocalMediaEngine.Env() {
      @Override public HttpURLConnection connect(LocalMediaEngine.Entry e, URL url) throws Exception { return (HttpURLConnection) url.openConnection(); }
      @Override public boolean isMetered() { return metered.get(); }
      @Override public void releaseUri(String uri) { }
      @Override public void changed(LocalMediaEngine.Entry e) { events.add(e.key + ":" + e.state + ":" + e.error); }
      @Override public void save() { }
      @Override public void tokenRevoked(String host, String key) { revoked.add(host + ":" + key); }
      @Override public long now() { return clock.addAndGet(100); }
    }, 700 * 1024L, 10);

    // 1. 计费网络 + wifiOnly=true -> 直接 paused/metered，不发起网络请求
    metered.set(true);
    LocalMediaEngine.Entry m1 = eng.prepareFetch("h1", "", Collections.singletonList(base), "metered1", base + "/clip1", "video/mp4", true);
    eq(m1.state, "paused", "metered paused");
    eq(m1.error, "metered", "metered error");

    // 2. 计费网络 + wifiOnly=false -> 照常下载完成
    LocalMediaEngine.Entry m2 = eng.prepareFetch("h1", "", Collections.singletonList(base), "metered1", base + "/clip1", "video/mp4", false);
    eq(m2.state, "queued", "wifiOnly false queued");
    eng.fetchOnce(m2);
    eq(m2.state, "ready", "clip1 ready");
    eq(m2.size, 300 * 1024L, "clip1 size");
    check(eng.fileOf(m2).isFile() && eng.fileOf(m2).length() == 300 * 1024L, "clip1 on disk");

    // 3. 断点续传：第一次传一半被假电脑断开，留着 .part；第二次发 Range 206 续传完成
    metered.set(false);
    LocalMediaEngine.Entry cut = eng.prepareFetch("h1", "", Collections.singletonList(base), "cut1", base + "/cut", "video/mp4", true);
    eng.fetchOnce(cut);
    eq(cut.state, "failed", "cut failed first");
    eq(cut.error, "network", "cut network error");
    check(eng.partOf(cut).isFile() && eng.partOf(cut).length() > 0 && eng.partOf(cut).length() < 300 * 1024L, "part kept");

    LocalMediaEngine.Entry resumed = eng.prepareFetch("h1", "", Collections.singletonList(base), "cut1", base + "/cut", "video/mp4", true);
    eng.fetchOnce(resumed);
    eq(resumed.state, "ready", "cut resumed ready");
    eq(resumed.size, 300 * 1024L, "cut full size");
    check(!eng.partOf(resumed).exists(), "part renamed");

    // 4. 403 -> auth；302 -> 不跟随跳转、报 http
    LocalMediaEngine.Entry auth = eng.prepareFetch("h1", "", Collections.singletonList(base), "auth1", base + "/auth", "video/mp4", false);
    eng.fetchOnce(auth);
    eq(auth.state, "failed", "auth failed");
    eq(auth.error, "auth", "auth error");
    eng.drop("h1", "auth1");

    LocalMediaEngine.Entry redir = eng.prepareFetch("h1", "", Collections.singletonList(base), "redir1", base + "/redir", "video/mp4", false);
    eng.fetchOnce(redir);
    eq(redir.state, "failed", "redir failed");
    eq(redir.error, "http", "redir http");
    eng.drop("h1", "redir1");

    // 5. 缓存上限 LRU 淘汰：当前已有 clip1(300K) + cut1(300K) = 600K；同时登记一条相册原片，证明绝不动相册
    eng.keepGallery("h1", "gal1", "content://media/99", 500 * 1024 * 1024L, "video/mp4");
    // 摸一下 clip1，让 cut1 成为最久未用
    eng.touch(eng.get("h1", "metered1"));
    LocalMediaEngine.Entry c3 = eng.prepareFetch("h1", "", Collections.singletonList(base), "clip3", base + "/clip3", "video/mp4", false);
    eng.fetchOnce(c3);
    eq(c3.state, "ready", "clip3 ready");
    check(eng.get("h1", "cut1") == null, "oldest cache cut1 evicted");
    check(eng.get("h1", "metered1") != null, "recently touched clip1 kept");
    check(eng.get("h1", "gal1") != null, "gallery entry never evicted by cache cap");
    check(eng.totalCacheBytes() <= 700 * 1024L, "within cache cap");
    check(revoked.contains("h1:cut1"), "evicted cache token revoked");

    // 5b. 下到一半电脑上的文件换了：不接在旧的后面，从头下新的
    LocalMediaEngine.Entry swap = eng.prepareFetch("h1", "", Collections.singletonList(base), "swap1", base + "/swap", "video/mp4", true);
    eng.fetchOnce(swap);
    eq(swap.state, "failed", "swap cut first");
    check(eng.partOf(swap).length() > 0, "swap part kept");
    swap = eng.prepareFetch("h1", "", Collections.singletonList(base), "swap1", base + "/swap", "video/mp4", true);
    eng.fetchOnce(swap);
    eq(swap.state, "ready", "swap ready");
    try (java.io.InputStream live = new URL(base + "/swap").openStream()) {
      check(java.util.Arrays.equals(live.readAllBytes(), java.nio.file.Files.readAllBytes(eng.fileOf(swap).toPath())), "swap is the new file, not a mix");
    }
    eng.drop("h1", "swap1");

    // 6. 孤儿文件清理 + 重复入队防重 + 并发 save 不死锁
    File orphan = new File(dir, "orphan-leftover.part");
    try (java.io.FileOutputStream fos = new java.io.FileOutputStream(orphan)) { fos.write(1); }
    check(orphan.isFile(), "orphan created");
    eng.restore(eng.snapshotAll());
    check(!orphan.exists(), "restore cleans orphan files");

    LocalMediaEngine.Prepared p1 = eng.prepareFetchWithFlag("h1", "", Collections.singletonList(base), "dup1", base + "/clip1", "video/mp4", false);
    LocalMediaEngine.Prepared p2 = eng.prepareFetchWithFlag("h1", "", Collections.singletonList(base), "dup1", base + "/clip1", "video/mp4", false);
    check(p1.shouldStart && !p2.shouldStart, "already queued entry should not enqueue twice");
    eng.cancel("h1", "dup1");
    eq(eng.get("h1", "dup1").state, "cancelled", "cancel sets cancelled");

    // 7. 电脑把手机移除了：下到手机的小版本连文件一起清掉，别的电脑的不动
    LocalMediaEngine.Entry other = eng.prepareFetch("h2", "", Collections.singletonList(base), "o1", base + "/clip1", "video/mp4", false);
    eng.fetchOnce(other);
    eng.dropCache("h1");
    for (LocalMediaEngine.Entry e : eng.list("h1")) check(!"cache".equals(e.kind), "dropCache clears downloads");
    eq(dir.listFiles().length, 1, "only the other computer's file is left");
    check(eng.fileOf(other).isFile(), "other computer untouched");
  }
}
