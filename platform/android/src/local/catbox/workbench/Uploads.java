package local.catbox.workbench;

import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import javax.net.ssl.HttpsURLConnection;

// 上传任务的清单（网页那头是通用桥的 upload.*）：记在 App 自己的目录里，页面关了、重开、进程被收掉都查得到。
// 按电脑分（host = 证书指纹；本机回环用地址）：页面只看得到现在连着的这台的。凭据不记，每次发请求时现取。
final class Uploads implements UploadEngine.Env {
  static final long KEEP_MS = 24L * 3600000L;
  static final int KEEP_FINISHED = 100, MAX_PENDING = 300;

  interface Listener { void changed(UploadEngine.Task t); }
  interface UriGuard { boolean inUse(String uri); }
  static volatile Listener listener;       // 页面在时收事件
  static volatile Listener service;        // 上传服务画通知
  static volatile UriGuard uriGuard;       // 本地素材仍在用的相册 URI 不撤长期读权限

  private static Uploads instance;
  static synchronized Uploads get(Context c) {
    if (instance == null) instance = new Uploads(c.getApplicationContext());
    return instance;
  }

  private final Context ctx;
  private final File file;
  final UploadEngine engine = new UploadEngine(this, 30000);
  private final Map<String, UploadEngine.Task> tasks = new LinkedHashMap<>();
  private final Map<String, Long> told = new java.util.HashMap<>();

  private Uploads(Context c) {
    ctx = c;
    file = new File(c.getFilesDir(), "uploads.json");
    load();
  }

  @Override public InputStream open(UploadEngine.Task t) throws Exception { return ctx.getContentResolver().openInputStream(Uri.parse(t.uri)); }
  @Override public HttpURLConnection connect(UploadEngine.Task t, URL url) throws Exception {
    HttpURLConnection c = (HttpURLConnection) url.openConnection();
    String cookie = CookieManager.getInstance().getCookie(url.toString());
    if (cookie != null) c.setRequestProperty("Cookie", cookie);
    if (c instanceof HttpsURLConnection && !t.pin.isEmpty()) Saver.pinned((HttpsURLConnection) c, t.pin);
    return c;
  }
  @Override public void progress(UploadEngine.Task t) {
    long now = now();
    boolean first;
    synchronized (told) {
      String key = t.id + t.state + t.attempt;
      Long last = told.get(key);
      first = last == null;
      if (t.state.equals("uploading") && !first && now - last < 500) return;
      told.put(key, now);
    }
    // 一开始传就记下这次的编号：进程中途被收掉，下次才能告诉电脑别留那半截
    if (first || !t.state.equals("uploading")) save();
    tell(t);
  }
  @Override public long now() { return System.currentTimeMillis(); }

  private static void tell(UploadEngine.Task t) {
    Listener l = listener, s = service;
    if (l != null) l.changed(t);
    if (s != null) s.changed(t);
  }

  // 选中的文件叫什么、多大（跟网页里 File 的 name、size 是同一个来源）
  static JSONObject describe(Context c, Uri uri) {
    JSONObject o = new JSONObject();
    try {
      String name = "";
      long size = -1;
      try (Cursor cur = c.getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE }, null, null, null)) {
        if (cur != null && cur.moveToFirst()) {
          if (!cur.isNull(0)) name = cur.getString(0);
          if (!cur.isNull(1)) size = cur.getLong(1);
        }
      } catch (Exception ignored) { /* 问不到就从文件本身量 */ }
      try (ParcelFileDescriptor fd = c.getContentResolver().openFileDescriptor(uri, "r")) {
        if (fd != null && fd.getStatSize() >= 0) size = fd.getStatSize();
      }
      String mime = c.getContentResolver().getType(uri);
      if (name.isEmpty()) name = String.valueOf(uri.getLastPathSegment());
      o.put("name", name); o.put("size", size); o.put("mime", mime == null ? "application/octet-stream" : mime);
    } catch (Exception e) { return null; }
    return o;
  }

  synchronized void add(List<UploadEngine.Task> fresh) throws Exception {
    int pending = 0;
    for (UploadEngine.Task t : tasks.values()) if (!t.finished()) pending++;
    if (pending + fresh.size() > MAX_PENDING) throw new IllegalStateException("too many");
    for (UploadEngine.Task t : fresh) {
      // 长期读权限：进程被收掉、手机重启后还能接着传（不给长期权限的来源就只在 App 活着时能传）
      try { ctx.getContentResolver().takePersistableUriPermission(Uri.parse(t.uri), Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (Exception ignored) { }
      t.createdAt = t.updatedAt = now();
      tasks.put(t.id, t);
    }
    save();
  }

  // 下一个该干活的：先清欠着的清理请求，再挑到点的任务；没有回 null
  synchronized UploadEngine.Task next() {
    long now = now();
    for (UploadEngine.Task t : tasks.values()) {
      if (t.state.equals("queued") || (t.state.equals("waiting") && t.nextAt <= now)) return t;
      if (t.finished() && !t.drops.isEmpty() && t.nextAt <= now) return t;
    }
    return null;
  }

  // 还有没干完的（排队、在传、等重试、欠着清理）
  synchronized boolean busy() {
    for (UploadEngine.Task t : tasks.values()) if (!t.finished() || !t.drops.isEmpty()) return true;
    return false;
  }

  // 干一步（上传服务的线程里跑）
  void step(UploadEngine.Task t) {
    boolean clean = engine.flushDrops(t);
    if (t.finished()) {
      if (!clean) {
        t.nextAt = now() + 15000;
        if (now() - t.dropsSince > t.giveUpMs) synchronized (engine) { t.drops.clear(); }
      }
      save();
      return;
    }
    engine.attempt(t);
    engine.flushDrops(t);
    if (!t.drops.isEmpty() && t.finished()) t.nextAt = now() + 15000;
    save();
  }

  // 网络回来了：等着重试的马上试
  synchronized void networkBack() {
    for (UploadEngine.Task t : tasks.values()) if (t.state.equals("waiting") || !t.drops.isEmpty()) t.nextAt = 0;
  }

  synchronized UploadEngine.Task find(String id, String host) {
    UploadEngine.Task t = tasks.get(id);
    return t != null && t.host.equals(host) && !t.removed ? t : null;
  }

  // 给 local.keep 找刚传完的任务：即使网页先调了 upload.remove，只要清单里还没过期就能登记
  synchronized UploadEngine.Task findKeepable(String id, String host) {
    UploadEngine.Task t = tasks.get(id);
    return t != null && t.host.equals(host) ? t : null;
  }

  synchronized boolean usesUri(String uri) {
    if (uri == null || uri.isEmpty()) return false;
    for (UploadEngine.Task t : tasks.values()) if (uri.equals(t.uri)) return true;
    return false;
  }

  void cancel(UploadEngine.Task t) {
    engine.cancel(t);
    t.nextAt = 0;
    engine.abort(t);
    save();
    tell(t);
  }
  void cancelAll() {
    List<UploadEngine.Task> all;
    synchronized (this) { all = new ArrayList<>(tasks.values()); }
    for (UploadEngine.Task t : all) if (!t.finished()) cancel(t);
  }
  void retry(UploadEngine.Task t) {
    engine.retry(t);
    save();
    tell(t);
  }
  synchronized boolean remove(UploadEngine.Task t) {
    if (!t.finished()) return false;
    // 只从页面看得到的清单里拿掉：欠着的清理请求还要发，通知栏的总数和收尾通知也还要算它；到期由 prune 删
    t.removed = true;
    save();
    return true;
  }
  // 电脑从手机上移除了：它的任务一起清掉
  synchronized void dropHost(String host) {
    for (Iterator<UploadEngine.Task> it = tasks.values().iterator(); it.hasNext(); ) {
      UploadEngine.Task t = it.next();
      if (!t.host.equals(host)) continue;
      it.remove();
      engine.cancel(t);
      engine.abort(t);
      release(t.uri);
    }
    save();
  }
  private void release(String uri) {
    for (UploadEngine.Task t : tasks.values()) if (t.uri.equals(uri)) return;
    UriGuard g = uriGuard;
    if (g != null && g.inUse(uri)) return;
    try { ctx.getContentResolver().releasePersistableUriPermission(Uri.parse(uri), Intent.FLAG_GRANT_READ_URI_PERMISSION); } catch (Exception ignored) { }
  }

  synchronized List<UploadEngine.Task> all() { return new ArrayList<>(tasks.values()); }

  synchronized JSONArray list(String host, String tag) {
    prune();
    JSONArray a = new JSONArray();
    for (UploadEngine.Task t : tasks.values()) if (!t.removed && t.host.equals(host) && (tag.isEmpty() || tag.equals(t.tag))) a.put(view(t));
    return a;
  }

  static JSONObject view(UploadEngine.Task t) {
    JSONObject o = new JSONObject();
    try {
      o.put("id", t.id).put("tag", t.tag).put("data", t.data).put("name", t.name).put("size", t.size).put("loaded", t.loaded)
        .put("state", t.state).put("error", t.error).put("status", t.status).put("response", t.body).put("attempt", t.attempt)
        .put("createdAt", t.createdAt).put("updatedAt", t.updatedAt);
    } catch (Exception ignored) { }
    return o;
  }

  // 做完的留一天、最多 100 条；一天还没传完的不再传
  private synchronized void prune() {
    long now = now();
    int finished = 0;
    for (UploadEngine.Task t : tasks.values()) {
      if (!t.finished() && !t.state.equals("uploading") && now - t.createdAt > KEEP_MS) { t.state = "failed"; t.error = "expired"; t.updatedAt = now; }
      if (t.finished()) finished++;
    }
    for (Iterator<UploadEngine.Task> it = tasks.values().iterator(); it.hasNext(); ) {
      UploadEngine.Task t = it.next();
      if (!t.finished() || !t.drops.isEmpty() || (finished <= KEEP_FINISHED && now - t.updatedAt <= KEEP_MS)) continue;
      it.remove();
      finished--;
      release(t.uri);
    }
  }

  private static JSONObject request(UploadEngine.Request r) throws Exception {
    JSONObject h = new JSONObject();
    for (Map.Entry<String, String> e : r.headers.entrySet()) h.put(e.getKey(), e.getValue());
    return new JSONObject().put("url", r.url).put("method", r.method).put("headers", h);
  }
  private static void request(JSONObject o, UploadEngine.Request r) {
    r.url = o.optString("url"); r.method = o.optString("method", "POST");
    JSONObject h = o.optJSONObject("headers");
    if (h != null) for (Iterator<String> it = h.keys(); it.hasNext(); ) { String k = it.next(); r.headers.put(k, h.optString(k)); }
  }

  synchronized void save() {
    try {
      JSONArray a = new JSONArray();
      for (UploadEngine.Task t : tasks.values()) {
        JSONObject o = view(t);
        o.put("host", t.host).put("pin", t.pin).put("mime", t.mime).put("uri", t.uri).put("nonce", t.nonce)
          .put("giveUpMs", t.giveUpMs).put("replyMs", t.replyMs).put("originAt", t.originAt).put("dropsSince", t.dropsSince).put("removed", t.removed)
          .put("origins", new JSONArray(t.origins)).put("drops", new JSONArray(t.drops)).put("send", request(t.send));
        if (t.abort != null) o.put("abort", request(t.abort));
        a.put(o);
      }
      File tmp = new File(file.getPath() + ".tmp");
      try (FileOutputStream out = new FileOutputStream(tmp)) {
        out.write(a.toString().getBytes(StandardCharsets.UTF_8));
        out.getFD().sync();
      }
      if (!tmp.renameTo(file)) tmp.delete();
    } catch (Exception e) { android.util.Log.w("CatBox", "上传清单没存上", e); }
  }

  private void load() {
    if (!file.isFile()) return;
    try (FileInputStream in = new FileInputStream(file)) {
      byte[] all = new byte[(int) file.length()];
      for (int n, at = 0; at < all.length && (n = in.read(all, at, all.length - at)) > 0; ) at += n;
      JSONArray a = new JSONArray(new String(all, StandardCharsets.UTF_8));
      for (int i = 0; i < a.length(); i++) {
        JSONObject o = a.getJSONObject(i);
        UploadEngine.Task t = new UploadEngine.Task();
        t.id = o.getString("id"); t.host = o.optString("host"); t.pin = o.optString("pin"); t.tag = o.optString("tag"); t.data = o.optString("data");
        t.name = o.optString("name"); t.mime = o.optString("mime"); t.uri = o.optString("uri"); t.nonce = o.optString("nonce");
        t.size = o.optLong("size", -1); t.giveUpMs = o.optLong("giveUpMs", t.giveUpMs); t.replyMs = o.optLong("replyMs", t.replyMs);
        t.originAt = o.optInt("originAt"); t.dropsSince = o.optLong("dropsSince"); t.removed = o.optBoolean("removed");
        t.state = o.optString("state", "failed"); t.error = o.optString("error"); t.status = o.optInt("status"); t.body = o.optString("response");
        t.attempt = o.optInt("attempt"); t.loaded = o.optLong("loaded"); t.createdAt = o.optLong("createdAt"); t.updatedAt = o.optLong("updatedAt");
        JSONArray origins = o.optJSONArray("origins"), drops = o.optJSONArray("drops");
        for (int k = 0; origins != null && k < origins.length(); k++) t.origins.add(origins.getString(k));
        for (int k = 0; drops != null && k < drops.length(); k++) t.drops.add(drops.getString(k));
        request(o.getJSONObject("send"), t.send);
        JSONObject ab = o.optJSONObject("abort");
        if (ab != null) { t.abort = new UploadEngine.Request(); request(ab, t.abort); }
        // 上次传到一半进程没了：那半截告诉电脑别留，从头再传
        if (t.state.equals("uploading")) { engine.queueDrop(t, t.nonce); t.state = "queued"; t.loaded = 0; }
        if (t.state.equals("waiting")) { t.state = "queued"; t.loaded = 0; }
        tasks.put(t.id, t);
      }
      prune();
    } catch (Exception e) { android.util.Log.w("CatBox", "上传清单读不出来", e); }
  }
}
