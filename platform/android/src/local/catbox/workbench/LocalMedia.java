package local.catbox.workbench;

import android.content.Context;
import android.content.Intent;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.webkit.CookieManager;
import android.webkit.WebResourceResponse;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

import javax.net.ssl.HttpsURLConnection;

// 手机本地素材桥（local.*）：
// 1. 相册原片：登记上传任务对应的 content:// 引用和大小，App 重开、手机重启后照样能放，不复制文件。
// 2. 电脑小版本：后台断点续传到 App 私有目录，统一按 2 GB 上限 LRU 淘汰，绝不动相册。
// 3. 播放：分配仅本会话有效、绑定当前电脑的随机令牌 URL（/_catbox_local/<token>），在 WebView 拦截并支持 HTTP Range 拖拽。
final class LocalMedia implements LocalMediaEngine.Env {
  static final String PATH_PREFIX = "/_catbox_local/";

  interface Listener { void changed(LocalMediaEngine.Entry e); }
  static volatile Listener listener;

  private static final class TokenRef {
    final String host, key;
    TokenRef(String h, String k) { host = h; key = k; }
  }

  private static LocalMedia instance;
  static synchronized LocalMedia get(Context c) {
    if (instance == null) instance = new LocalMedia(c.getApplicationContext());
    return instance;
  }

  // 给 Uploads.release 查：避免上传清单过期清理时把本地素材还在用的长期读权限撤掉
  static boolean usesUri(Context c, String uri) {
    if (uri == null || uri.isEmpty()) return false;
    return get(c).engine.usesUri(uri);
  }

  private final Context ctx;
  private final File indexFile;
  final LocalMediaEngine engine;
  private final ExecutorService dlPool = Executors.newFixedThreadPool(2);
  private final Object tokenLock = new Object();
  private final ConcurrentHashMap<String, TokenRef> byToken = new ConcurrentHashMap<>();
  private final ConcurrentHashMap<String, String> byKey = new ConcurrentHashMap<>();

  private LocalMedia(Context c) {
    ctx = c;
    indexFile = new File(c.getFilesDir(), "local-media.json");
    engine = new LocalMediaEngine(new File(c.getFilesDir(), "local-media"), this);
    load();
    Uploads.uriGuard = uri -> engine.usesUri(uri);
  }

  @Override public HttpURLConnection connect(LocalMediaEngine.Entry e, URL url) throws Exception {
    HttpURLConnection c = (HttpURLConnection) url.openConnection();
    String cookie = CookieManager.getInstance().getCookie(url.toString());
    if (cookie != null) c.setRequestProperty("Cookie", cookie);
    if (c instanceof HttpsURLConnection && e.pin != null && !e.pin.isEmpty()) Saver.pinned((HttpsURLConnection) c, e.pin);
    return c;
  }

  @Override public boolean isMetered() {
    ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
    return cm != null && cm.isActiveNetworkMetered();
  }

  @Override public void releaseUri(String uri) {
    if (uri == null || uri.isEmpty()) return;
    if (Uploads.get(ctx).usesUri(uri)) return;
    try { ctx.getContentResolver().releasePersistableUriPermission(Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (Exception ignored) { }
  }

  @Override public void changed(LocalMediaEngine.Entry e) {
    Listener l = listener;
    if (l != null) l.changed(e);
  }

  @Override public void tokenRevoked(String host, String key) {
    synchronized (tokenLock) {
      String tok = byKey.remove(LocalMediaEngine.mapKey(host, key));
      if (tok != null) byToken.remove(tok);
    }
  }

  @Override public long now() { return System.currentTimeMillis(); }

  JSONObject netState() {
    JSONObject o = new JSONObject();
    try {
      ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
      Network active = cm != null ? cm.getActiveNetwork() : null;
      NetworkCapabilities nc = cm != null && active != null ? cm.getNetworkCapabilities(active) : null;
      boolean online = nc != null && nc.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
      boolean wifi = nc != null && nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
      boolean cellular = nc != null && nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR);
      boolean ethernet = nc != null && nc.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET);
      String type = !online ? "offline" : wifi ? "wifi" : cellular ? "cellular" : ethernet ? "ethernet" : "other";
      boolean metered = cm != null && cm.isActiveNetworkMetered();
      o.put("metered", metered);
      o.put("wifi", wifi);
      o.put("online", online);
      o.put("type", type);
    } catch (Exception ignored) { }
    return o;
  }

  // 1. 记住刚上传完的相册原片
  JSONObject keep(String host, String uploadId, String key) throws Exception {
    if (host == null || host.isEmpty()) throw new IllegalArgumentException("bad host");
    if (!LocalMediaEngine.validKey(key)) throw new IllegalArgumentException("bad key");
    UploadEngine.Task task = Uploads.get(ctx).findKeepable(uploadId, host);
    if (task == null || task.uri == null || task.uri.isEmpty()) throw new IllegalArgumentException("not found");
    Uri uri = Uri.parse(task.uri);
    JSONObject desc = Uploads.describe(ctx, uri);
    if (desc == null) throw new IllegalStateException("file");
    long size = desc.optLong("size", task.size);
    if (size < 0) size = task.size;
    String mime = desc.optString("mime", task.mime);
    if (mime.isEmpty() || "application/octet-stream".equals(mime)) {
      if (task.mime != null && !task.mime.isEmpty()) mime = task.mime;
    }
    // 先登记进清单使 Uploads.uriGuard 立刻感知，再申请持久读权限；若撞上系统上限，先腾出一个最久未用的相册登记再试一次
    LocalMediaEngine.Entry e = engine.keepGallery(host, key, task.uri, size, mime);
    try {
      ctx.getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
    } catch (SecurityException se) {
      if (engine.evictOneGallery(host, key)) {
        try { ctx.getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (Exception ignored) { }
      }
    } catch (Exception ignored) { }
    return view(e);
  }

  // 2. 打开已登记的本地素材：相册里删了/大小变了/没权限了或缓存坏了，清掉并回 null
  JSONObject open(String host, String key, String activeOrigin) {
    if (host == null || host.isEmpty() || !LocalMediaEngine.validKey(key)) return null;
    LocalMediaEngine.Entry e = engine.get(host, key);
    if (e == null || !"ready".equals(e.state)) return null;
    long size = verifyReady(e);
    if (size < 0) {
      engine.drop(host, key);
      return null;
    }
    if (size > Integer.MAX_VALUE) return null;   // WebView 按 int 算长度，2 GB 以上的拖不动：回电脑原片放
    engine.touch(e);
    save();
    String token = tokenFor(host, key);
    String base = activeOrigin.endsWith("/") ? activeOrigin.substring(0, activeOrigin.length() - 1) : activeOrigin;
    JSONObject o = new JSONObject();
    try {
      o.put("url", base + PATH_PREFIX + token);
      o.put("size", size);
      o.put("mime", e.mime);
      o.put("kind", e.kind);
    } catch (Exception ignored) { }
    return o;
  }

  // 校验文件当前是否可读且大小未变；有效返回大小，失效返回 -1
  private long verifyReady(LocalMediaEngine.Entry e) {
    if ("cache".equals(e.kind)) {
      File f = engine.fileOf(e);
      if (f == null || !f.isFile()) return -1;
      long len = f.length();
      if (e.size >= 0 && len != e.size) return -1;
      return len;
    }
    if ("gallery".equals(e.kind)) {
      try (ParcelFileDescriptor fd = ctx.getContentResolver().openFileDescriptor(Uri.parse(e.uri), "r")) {
        if (fd == null) return -1;
        long liveSize = fd.getStatSize();
        if (liveSize < 0) {
          JSONObject d = Uploads.describe(ctx, Uri.parse(e.uri));
          liveSize = d != null ? d.optLong("size", -1) : -1;
        }
        if (liveSize < 0) return -1;
        if (e.size >= 0 && liveSize != e.size) return -1;
        return liveSize;
      } catch (Exception ex) {
        return -1;
      }
    }
    return -1;
  }

  private String tokenFor(String host, String key) {
    String id = LocalMediaEngine.mapKey(host, key);
    synchronized (tokenLock) {
      String existing = byKey.get(id);
      if (existing != null && byToken.containsKey(existing)) return existing;
      String tok = LocalMediaEngine.hexId();
      byToken.put(tok, new TokenRef(host, key));
      byKey.put(id, tok);
      return tok;
    }
  }

  // 3. 后台下载电脑小版本（断点续传）
  JSONObject fetch(String host, String pin, List<String> origins, String key, String url, String mime, boolean wifiOnly) {
    LocalMediaEngine.Prepared prep = engine.prepareFetchWithFlag(host, pin, origins, key, url, mime, wifiOnly);
    if (prep.shouldStart) dlPool.execute(() -> engine.fetchOnce(prep.entry));
    return view(prep.entry);
  }

  JSONObject cancel(String host, String key) {
    LocalMediaEngine.Entry e = engine.cancel(host, key);
    return e == null ? null : view(e);
  }

  boolean drop(String host, String key) {
    return engine.drop(host, key);
  }

  void dropHost(String host) {
    engine.dropHost(host);
  }

  void dropCache(String host) {
    engine.dropCache(host);
  }

  JSONObject list(String host) {
    JSONObject o = new JSONObject();
    JSONArray arr = new JSONArray();
    for (LocalMediaEngine.Entry e : engine.list(host)) arr.put(view(e));
    try {
      o.put("items", arr);
      o.put("cacheBytes", engine.totalCacheBytes());
      o.put("maxCacheBytes", engine.maxCacheBytes);
    } catch (Exception ignored) { }
    return o;
  }

  // 4. WebView 拦截 /_catbox_local/<token>：支持 HTTP Range 拖拽、HEAD、按电脑隔离
  WebResourceResponse serve(String token, String currentHost, String method, Map<String, String> reqHeaders) {
    if (token == null || token.isEmpty() || currentHost == null || currentHost.isEmpty()) return emptyResp(404, "Not Found");
    TokenRef ref = byToken.get(token);
    if (ref == null || !currentHost.equals(ref.host)) return emptyResp(404, "Not Found");
    LocalMediaEngine.Entry e = engine.get(ref.host, ref.key);
    if (e == null || !"ready".equals(e.state)) return emptyResp(404, "Not Found");
    long totalSize = verifyReady(e);
    if (totalSize < 0) {
      engine.drop(ref.host, ref.key);
      return emptyResp(404, "Not Found");
    }
    String rangeHeader = null;
    if (reqHeaders != null) {
      for (Map.Entry<String, String> h : reqHeaders.entrySet()) {
        if ("range".equalsIgnoreCase(h.getKey())) { rangeHeader = h.getValue(); break; }
      }
    }
    LocalMediaEngine.ByteRange range = LocalMediaEngine.parseRange(rangeHeader, totalSize);
    Map<String, String> headers = new HashMap<>();
    headers.put("Accept-Ranges", "bytes");
    headers.put("Cache-Control", "no-store");
    // Content-Length 不自己写：WebView 照正文流算好再加，写了会变成两份
    if (range != null && !range.satisfiable) {
      headers.put("Content-Range", "bytes */" + totalSize);
      return new WebResourceResponse(e.mime, null, 416, "Range Not Satisfiable", headers, new LocalMediaEngine.RangeInputStream(null, 0, 0, null));
    }
    long start = range != null ? range.start : 0L;
    long end = range != null ? range.end : (totalSize - 1);
    int status = range != null ? 206 : 200;
    String reason = range != null ? "Partial Content" : "OK";
    if (range != null) headers.put("Content-Range", "bytes " + start + "-" + end + "/" + totalSize);
    if ("HEAD".equalsIgnoreCase(method)) {
      return new WebResourceResponse(e.mime, null, status, reason, headers, new LocalMediaEngine.RangeInputStream(null, start, end + 1, null));
    }
    try {
      return new WebResourceResponse(e.mime, null, status, reason, headers, openBody(e, start, end + 1));
    } catch (Exception ex) {
      return emptyResp(404, "Not Found");
    }
  }

  private InputStream openBody(LocalMediaEngine.Entry e, long start, long end) throws IOException {
    if ("cache".equals(e.kind)) return new LocalMediaEngine.RangeInputStream(new FileInputStream(engine.fileOf(e)), start, end, null);
    ParcelFileDescriptor pfd = ctx.getContentResolver().openFileDescriptor(Uri.parse(e.uri), "r");
    if (pfd == null) throw new IOException("no fd");
    return new LocalMediaEngine.RangeInputStream(new FileInputStream(pfd.getFileDescriptor()), start, end, pfd);
  }

  private static WebResourceResponse emptyResp(int status, String reason) {
    Map<String, String> h = new HashMap<>();
    h.put("Cache-Control", "no-store");
    h.put("Content-Length", "0");
    return new WebResourceResponse("text/plain", "utf-8", status, reason, h, new ByteArrayInputStream(new byte[0]));
  }

  static JSONObject view(LocalMediaEngine.Entry e) {
    JSONObject o = new JSONObject();
    try {
      o.put("key", e.key);
      o.put("kind", e.kind);
      o.put("size", e.size);
      o.put("loaded", e.loaded);
      o.put("mime", e.mime);
      o.put("state", e.state);
      o.put("error", e.error);
      o.put("status", e.status);
      o.put("updatedAt", e.updatedAt);
      o.put("lastUsedAt", e.lastUsedAt);
    } catch (Exception ignored) { }
    return o;
  }

  @Override public synchronized void save() {
    try {
      JSONArray a = new JSONArray();
      for (LocalMediaEngine.Entry e : engine.snapshotAll()) {
        JSONObject o = view(e);
        o.put("host", e.host);
        o.put("uri", e.uri);
        o.put("fileName", e.fileName);
        o.put("url", e.url);
        o.put("pin", e.pin);
        o.put("etag", e.etag);
        o.put("wifiOnly", e.wifiOnly);
        o.put("createdAt", e.createdAt);
        o.put("origins", new JSONArray(e.origins));
        a.put(o);
      }
      File tmp = new File(indexFile.getPath() + ".tmp");
      try (FileOutputStream out = new FileOutputStream(tmp)) {
        out.write(a.toString().getBytes(StandardCharsets.UTF_8));
        out.getFD().sync();
      }
      if (!tmp.renameTo(indexFile)) tmp.delete();
    } catch (Exception ex) {
      android.util.Log.w("CatBox", "本地素材清单没存上", ex);
    }
  }

  private void load() {
    if (!indexFile.isFile()) return;
    try (FileInputStream in = new FileInputStream(indexFile)) {
      byte[] all = new byte[(int) indexFile.length()];
      for (int n, at = 0; at < all.length && (n = in.read(all, at, all.length - at)) > 0; ) at += n;
      JSONArray a = new JSONArray(new String(all, StandardCharsets.UTF_8));
      List<LocalMediaEngine.Entry> list = new ArrayList<>();
      for (int i = 0; i < a.length(); i++) {
        JSONObject o = a.getJSONObject(i);
        LocalMediaEngine.Entry e = new LocalMediaEngine.Entry();
        e.host = o.optString("host");
        e.key = o.optString("key");
        e.kind = o.optString("kind");
        e.uri = o.optString("uri");
        e.fileName = o.optString("fileName");
        e.url = o.optString("url");
        e.pin = o.optString("pin");
        e.mime = o.optString("mime", "application/octet-stream");
        e.etag = o.optString("etag");
        e.size = o.optLong("size", -1);
        e.loaded = o.optLong("loaded", 0);
        e.state = o.optString("state", "ready");
        e.error = o.optString("error");
        e.status = o.optInt("status");
        e.wifiOnly = o.optBoolean("wifiOnly", true);
        e.createdAt = o.optLong("createdAt");
        e.updatedAt = o.optLong("updatedAt");
        e.lastUsedAt = o.optLong("lastUsedAt");
        JSONArray origins = o.optJSONArray("origins");
        for (int k = 0; origins != null && k < origins.length(); k++) e.origins.add(origins.getString(k));
        list.add(e);
      }
      engine.restore(list);
    } catch (Exception ex) {
      android.util.Log.w("CatBox", "本地素材清单读不出来", ex);
    }
  }
}
