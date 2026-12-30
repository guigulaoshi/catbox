package local.catbox.workbench;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.content.Context;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.net.http.X509TrustManagerExtensions;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.CookieManager;
import android.webkit.MimeTypeMap;
import android.webkit.URLUtil;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509TrustManager;

// 把页面里的图片、下载链接存到手机：图片进相册「Pictures/CatBox」，别的文件进「下载」。
// 配过对的那台电脑：带上 WebView 里的登录凭据，局域网自签证书只认配对时记下的指纹；别的地址照系统证书、不带凭据。
final class Saver {
  // data: 地址整个在内存里，最多这么大；网上下的边下边写，不限
  static final long MAX = 200L * 1024 * 1024;

  static boolean zh() { return Locale.getDefault().getLanguage().startsWith("zh"); }
  static String t(String zh, String en) { return zh() ? zh : en; }

  static final class Saved { final String name; final boolean image, video, existed; Saved(String n, boolean i, boolean v, boolean e) { name = n; image = i; video = v; existed = e; } }
  static final class Downloaded { final File file; final String mime; Downloaded(File f, String m) { file = f; mime = m; } }
  interface Progress { void onProgress(long done, long total); }
  // 叫停一次保存：正在连、正在下都当场断开，写到一半的由 save 删掉
  static final class Stopped extends Exception { }
  static final class Stop {
    private boolean on;
    private HttpURLConnection at;
    void now() { HttpURLConnection c; synchronized (this) { on = true; c = at; } if (c != null) c.disconnect(); }
    synchronized boolean asked() { return on; }
    synchronized void check() throws Stopped { if (on) throw new Stopped(); }
    synchronized void use(HttpURLConnection c) throws Stopped { check(); at = c; }
  }

  static String formatSize(long bytes) {
    long b = Math.max(0L, bytes);
    if (b >= 1024L * 1024L * 1024L) return String.format(Locale.US, "%.1f GB", b / (1024.0 * 1024.0 * 1024.0));
    if (b >= 1024L * 1024L) return String.format(Locale.US, "%.1f MB", b / (1024.0 * 1024.0));
    return String.format(Locale.US, "%d KB", Math.round(b / 1024.0));
  }

  static String formatProgress(long done, long total) {
    long d = Math.max(0L, done);
    if (total > 0) {
      int pct = d >= total ? 100 : (int) Math.min(99L, Math.round((d * 100.0) / total));
      String span;
      if (total >= 1024L * 1024L * 1024L) {
        double div = 1024.0 * 1024.0 * 1024.0;
        span = String.format(Locale.US, "%.1f / %.1f GB", d / div, total / div);
      } else if (total >= 1024L * 1024L) {
        double div = 1024.0 * 1024.0;
        span = String.format(Locale.US, "%.1f / %.1f MB", d / div, total / div);
      } else {
        span = String.format(Locale.US, "%d / %d KB", Math.round(d / 1024.0), Math.max(1L, Math.round(total / 1024.0)));
      }
      return t("正在存到手机 ", "Saving to phone ") + pct + "% · " + span;
    }
    return t("正在存到手机 · 已下 ", "Saving to phone · ") + formatSize(d);
  }
  // 同一个目录里已经存好的一条
  private static final class Row { final Uri uri; final String name; final long size; Row(Uri u, String n, long s) { uri = u; name = n; size = s; } }

  // 是否为空或通用二进制 MIME，需要进一步用响应头或扩展名细化
  static boolean isGenericMime(String m) {
    if (m == null) return true;
    String s = m.trim().toLowerCase(Locale.ROOT);
    return s.isEmpty() || s.equals("application/octet-stream") || s.equals("*/*");
  }

  // 按文件名扩展名兜底推断常见图片/视频 MIME，避免视频误落入 Download/
  static String mimeFromName(String name) {
    if (name == null) return "";
    int dot = name.lastIndexOf('.');
    if (dot < 0 || dot == name.length() - 1) return "";
    String ext = name.substring(dot + 1).toLowerCase(Locale.ROOT);
    switch (ext) {
      case "mp4": return "video/mp4";
      case "mov": return "video/quicktime";
      case "m4v": return "video/x-m4v";
      case "webm": return "video/webm";
      case "png": return "image/png";
      case "jpg": case "jpeg": return "image/jpeg";
      case "webp": return "image/webp";
      case "gif": return "image/gif";
      default:
        String mapped = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext);
        return mapped != null ? mapped : "";
    }
  }

  private static String pathOf(ContentResolver cr, Uri item) {
    try (Cursor cur = cr.query(item, new String[] { MediaStore.MediaColumns.DATA }, null, null, null)) {
      if (cur != null && cur.moveToNext() && cur.getString(0) != null) return cur.getString(0);
    } catch (Exception ignored) { }
    return "";
  }

  // 去掉系统给重名文件编的「 (1)」：同一个名字的一家
  static String family(String name) { return name == null ? "" : name.replaceAll(" \\(\\d+\\)(\\.[^.]*)?$", "$1").toLowerCase(Locale.ROOT); }

  // 这个目录里跟 name 同一家、已经存完的条目，新的在前（RELATIVE_PATH 末尾有无斜杠都认）
  private static List<Row> siblings(ContentResolver cr, Uri where, String name, String relPath) {
    List<Row> out = new ArrayList<>();
    String[] cols = { MediaStore.MediaColumns._ID, MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DISPLAY_NAME };
    String sel = "(" + MediaStore.MediaColumns.RELATIVE_PATH + "=? OR " + MediaStore.MediaColumns.RELATIVE_PATH + "=?) AND " + MediaStore.MediaColumns.IS_PENDING + "=0";
    try (Cursor cur = cr.query(where, cols, sel, new String[] { relPath + "/", relPath }, MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
      while (cur != null && cur.moveToNext()) {
        if (family(cur.getString(2)).equals(family(name))) out.add(new Row(ContentUris.withAppendedId(where, cur.getLong(0)), cur.getString(2), cur.isNull(1) ? -1L : cur.getLong(1)));
      }
    } catch (Exception ignored) { /* 查不到就当不存在，照常保存 */ }
    return out;
  }

  // 系统最后给它起的名字（重名会编「 (1)」）
  private static String nameOf(ContentResolver cr, Uri item, String fallback) {
    try (Cursor cur = cr.query(item, new String[] { MediaStore.MediaColumns.DISPLAY_NAME }, null, null, null)) {
      if (cur != null && cur.moveToNext() && cur.getString(0) != null) return cur.getString(0);
    } catch (Exception ignored) { /* 问不到就用要的那个名字 */ }
    return fallback;
  }

  // 两条内容一个字节不差才算同一份；读不了的不算
  private static boolean sameBytes(ContentResolver cr, Uri a, Uri b) {
    try (InputStream x = cr.openInputStream(a); InputStream y = cr.openInputStream(b)) {
      byte[] p = new byte[1 << 16], q = new byte[1 << 16];
      for (int n; ; ) { n = fill(x, p); if (n != fill(y, q) || !Arrays.equals(p, q)) return false; if (n < p.length) return true; }
    } catch (Exception e) { return false; }
  }
  private static int fill(InputStream in, byte[] buf) throws IOException {
    int have = 0;
    for (int n; have < buf.length && (n = in.read(buf, have, buf.length - have)) > 0; ) have += n;
    return have;
  }

  // 成片从哪个地址来的：只去掉不影响内容的参数，别的参数不同就当不是同一个来源
  static String sourceOf(String url) {
    if (url.startsWith("data:")) return "";
    int h = url.indexOf('#'), q = url.indexOf('?');
    if (h >= 0) url = url.substring(0, h);
    if (q < 0 || q >= url.length()) return url;
    StringBuilder rest = new StringBuilder();
    for (String kv : url.substring(q + 1).split("&")) if (!kv.isEmpty() && !kv.matches("(?:download|v|t|_|_cb)(?:=.*)?")) rest.append(rest.length() == 0 ? '?' : '&').append(kv);
    return url.substring(0, q) + rest;
  }

  // 起名：响应头说了叫什么就用它（filename*= 优先，inline 的也认），没说再按地址猜
  static String pickName(String url, String disposition, String type) {
    String name = dispositionName(disposition);
    if (name.isEmpty()) name = URLUtil.guessFileName(url.startsWith("data:") ? "" : url, disposition, type);
    if (name == null || name.isEmpty() || name.equals("downloadfile.bin")) {
      String ext = MimeTypeMap.getSingleton().getExtensionFromMimeType(type);
      name = "catbox-" + new SimpleDateFormat("yyyyMMdd-HHmmss", Locale.US).format(new Date()) + (ext != null ? "." + ext : "");
    }
    return name;
  }
  static String dispositionName(String disposition) {
    if (disposition == null) return "";
    Matcher star = Pattern.compile(";\\s*filename\\*\\s*=\\s*UTF-8'[^']*'([^;\\s]+)", Pattern.CASE_INSENSITIVE).matcher(disposition);
    Matcher plain = Pattern.compile(";\\s*filename\\s*=\\s*(?:\"([^\"]*)\"|([^;\\s]+))", Pattern.CASE_INSENSITIVE).matcher(disposition);
    String name = star.find() ? new String(percentBytes(star.group(1)), StandardCharsets.UTF_8) : plain.find() ? (plain.group(1) != null ? plain.group(1) : plain.group(2)) : "";
    return name.replaceAll("[/\\\\:*?\"<>|\\p{Cntrl}]", "_").trim();
  }

  // 把 data: 或 http(s) 资源下载到指定本地目录（供系统分享面板等临时文件场景复用配对 Cookie 与自签证书指纹）
  static Downloaded downloadToDir(Context ctx, String url, String mime, String wantName, boolean ours, String pin, File dir) throws Exception {
    byte[] data = null;
    InputStream in = null;
    HttpURLConnection c = null;
    String type = mime == null ? "" : mime.split(";")[0].trim();
    String disposition = null;
    if (url.startsWith("data:")) {
      int comma = url.indexOf(',');
      if (comma < 0) throw new IllegalArgumentException("bad data url");
      String head = url.substring(5, comma), body = url.substring(comma + 1);
      if (isGenericMime(type)) type = head.split(";")[0].trim();
      data = head.endsWith(";base64") ? Base64.decode(body, Base64.DEFAULT) : percentBytes(body);
      if (data.length > MAX) throw new IllegalStateException("too large");
    } else if (url.startsWith("https://") || url.startsWith("http://")) {
      c = open(url, ours, pin, new Stop());
      int code = c.getResponseCode();
      if (code < 200 || code >= 300) { c.disconnect(); throw new IllegalStateException("HTTP " + code); }
      if (isGenericMime(type) && c.getContentType() != null) type = c.getContentType().split(";")[0].trim();
      disposition = c.getHeaderField("Content-Disposition");
      in = c.getInputStream();
    } else {
      throw new IllegalArgumentException("unsupported url");
    }
    try {
      if (type.isEmpty()) type = "application/octet-stream";
      String name = (wantName != null && !wantName.trim().isEmpty()) ? wantName.trim() : pickName(url, disposition, type);
      if (isGenericMime(type)) {
        String byExt = mimeFromName(name);
        if (!byExt.isEmpty()) type = byExt;
      }
      name = name.replaceAll("[/\\\\:*?\"<>|]", "_");
      if (!dir.exists()) dir.mkdirs();
      File outFile = new File(dir, System.currentTimeMillis() + "-" + name);
      try (FileOutputStream out = new FileOutputStream(outFile)) {
        if (data != null) out.write(data);
        else {
          byte[] buf = new byte[128 * 1024];
          long total = 0;
          for (int n; (n = in.read(buf)) > 0; ) {
            total += n;
            if (total > MAX) throw new IllegalStateException("too large");
            out.write(buf, 0, n);
          }
        }
      } catch (Exception e) { outFile.delete(); throw e; }
      return new Downloaded(outFile, type);
    } finally {
      if (in != null) try { in.close(); } catch (Exception ignored) { }
      if (c != null) c.disconnect();
    }
  }

  // data: 地址里不是 base64 的那种：按百分号逐字节解。「+」照原样（URLDecoder 会把它当成空格），%FF 这类不成 UTF-8 的字节也原样保留
  static byte[] percentBytes(String s) {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    for (int i = 0; i < s.length(); ) {
      int h, l;
      if (s.charAt(i) == '%' && i + 2 < s.length() && (h = Character.digit(s.charAt(i + 1), 16)) >= 0 && (l = Character.digit(s.charAt(i + 2), 16)) >= 0) { out.write(h * 16 + l); i += 3; continue; }
      int j = s.indexOf('%', i + 1);
      if (j < 0) j = s.length();
      byte[] b = s.substring(i, j).getBytes(StandardCharsets.UTF_8);
      out.write(b, 0, b.length);
      i = j;
    }
    return out.toByteArray();
  }

  // ours：这个地址是不是配过对的那台电脑（同源才带凭据、才认指纹）。
  // 图片进相册「Pictures/CatBox」，视频进相册「Movies/CatBox」（发布用的 App 都从相册里挑视频），别的进「下载」；网上下的边下边写，不整个读进内存，大视频也存得下
  static Saved save(Context ctx, String url, String mime, String disposition, boolean ours, String pin) throws Exception {
    return save(ctx, url, mime, disposition, ours, pin, null, new Stop());
  }

  static Saved save(Context ctx, String url, String mime, String disposition, boolean ours, String pin, Progress cb, Stop stop) throws Exception {
    try { return saveTo(ctx, url, mime, disposition, ours, pin, cb, stop); }
    catch (Exception e) { if (stop.asked()) throw new Stopped(); throw e; }   // 断开连接会冒出各种读写错误，都算叫停
  }

  private static Saved saveTo(Context ctx, String url, String mime, String disposition, boolean ours, String pin, Progress cb, Stop stop) throws Exception {
    byte[] data = null;
    InputStream in = null;
    HttpURLConnection c = null;
    String type = mime == null ? "" : mime.split(";")[0].trim();
    if (url.startsWith("data:")) {
      int comma = url.indexOf(',');
      if (comma < 0) throw new IllegalArgumentException("bad data url");
      String head = url.substring(5, comma), body = url.substring(comma + 1);
      if (isGenericMime(type)) type = head.split(";")[0].trim();
      data = head.endsWith(";base64") ? Base64.decode(body, Base64.DEFAULT) : percentBytes(body);
      if (data.length > MAX) throw new IllegalStateException("too large");
    } else if (url.startsWith("https://") || url.startsWith("http://")) {
      c = open(url, ours, pin, stop);
      int code = c.getResponseCode();
      if (code < 200 || code >= 300) { c.disconnect(); throw new IllegalStateException("HTTP " + code); }
      if (isGenericMime(type) && c.getContentType() != null) type = c.getContentType().split(";")[0].trim();
      if (disposition == null || disposition.isEmpty()) disposition = c.getHeaderField("Content-Disposition");
      in = c.getInputStream();
    } else {
      throw new IllegalArgumentException("unsupported url");
    }
    try {
      if (type.isEmpty()) type = "application/octet-stream";
      String name = pickName(url, disposition, type);
      if (isGenericMime(type)) {
        String byExt = mimeFromName(name);
        if (!byExt.isEmpty()) type = byExt;
      }
      boolean image = type.startsWith("image/"), video = type.startsWith("video/");
      String relPath = image ? Environment.DIRECTORY_PICTURES + "/CatBox" : video ? Environment.DIRECTORY_MOVIES + "/CatBox" : Environment.DIRECTORY_DOWNLOADS;
      ContentResolver cr = ctx.getContentResolver();
      Uri where = image ? MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        : video ? MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
        : MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
      long now = System.currentTimeMillis();
      ContentValues v = new ContentValues();
      v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
      v.put(MediaStore.MediaColumns.MIME_TYPE, type);
      v.put(MediaStore.MediaColumns.RELATIVE_PATH, relPath);
      if (image || video) v.put(MediaStore.MediaColumns.DATE_TAKEN, now);
      v.put(MediaStore.MediaColumns.IS_PENDING, 1);
      Uri item = cr.insert(where, v);
      if (item == null) throw new IllegalStateException("insert failed");
      long want = data != null ? data.length : c.getContentLengthLong(), total = 0;
      String source = video ? sourceOf(url) : "";
      SharedPreferences from = ctx.getSharedPreferences("saved-films", Context.MODE_PRIVATE);
      try {
        if (cb != null) cb.onProgress(0, want);
        long lastAt = System.nanoTime(), lastDone = 0;
        int lastPct = 0;
        try (OutputStream out = cr.openOutputStream(item)) {
          if (data != null) {
            out.write(data);
            total = data.length;
          } else {
            byte[] buf = new byte[256 * 1024];
            for (int n; (n = in.read(buf)) > 0; ) {
              stop.check();
              out.write(buf, 0, n);
              total += n;
              if (cb != null) {
                long nowNs = System.nanoTime();
                int pct = want > 0 ? (int) Math.min(100L, (total * 100L) / want) : -1;
                boolean pctStep = want > 0 && pct - lastPct >= 2;
                boolean timeStep = (nowNs - lastAt) >= 200_000_000L;
                if (pctStep || timeStep) {
                  lastAt = nowNs;
                  lastDone = total;
                  if (pct >= 0) lastPct = pct;
                  cb.onProgress(total, want);
                }
              }
            }
          }
        }
        if (want >= 0 && total != want) throw new IllegalStateException("incomplete");
        stop.check();   // 过了这里就算存成，再叫停也不删了
        if (cb != null && total != lastDone) cb.onProgress(total, want);
      } catch (Exception e) { cr.delete(item, null, null); throw e; }
      List<Row> rows = siblings(cr, where, nameOf(cr, item, name), relPath);
      // 手机里已经有内容一样的：不另存一份
      for (Row r : rows) if ((r.size < 0 || r.size == total) && sameBytes(cr, item, r.uri)) {
        cr.delete(item, null, null);
        if (!source.isEmpty()) from.edit().putString(source, ContentUris.parseId(r.uri) + " " + total).apply();
        return new Saved(r.name, image, video, true);
      }
      ContentValues done = new ContentValues();
      done.put(MediaStore.MediaColumns.IS_PENDING, 0);
      if (image || video) done.put(MediaStore.MediaColumns.DATE_TAKEN, now);
      cr.update(item, done, null, null);
      // 新的存完了才处理旧的：只有同一个来源重新导出的成片换掉上一版，别的同名都留着（系统编「 (1)」）
      String last = source.isEmpty() ? "" : from.getString(source, "");
      for (Row r : rows) if (last.equals(ContentUris.parseId(r.uri) + " " + r.size)) {
        try {
          if (cr.delete(r.uri, null, null) > 0) {
            ContentValues rename = new ContentValues();
            rename.put(MediaStore.MediaColumns.DISPLAY_NAME, r.name);
            cr.update(item, rename, null, null);
          }
        } catch (Exception ignored) { /* 删不掉旧的、改不了名：两份都留着 */ }
      }
      // 主动通知媒体库并按需触发扫描，缩短相册（如 Google Photos）识别延迟
      try {
        cr.notifyChange(item, null);
        cr.notifyChange(where, null);
        if (image || video) {
          String filePath = pathOf(cr, item);
          if (!filePath.isEmpty()) MediaScannerConnection.scanFile(ctx, new String[] { filePath }, new String[] { type }, null);
        }
      } catch (Exception ignored) { }
      if (!source.isEmpty()) from.edit().putString(source, ContentUris.parseId(item) + " " + total).apply();
      return new Saved(nameOf(cr, item, name), image, video, false);
    } finally {
      if (in != null) try { in.close(); } catch (Exception ignored) { }
      if (c != null) c.disconnect();
    }
  }

  // 自己跟重定向（最多 5 跳）：每一跳重新看是不是还在配过对的那台电脑上，不是就不带凭据、不认指纹；https 不降到 http
  private static HttpURLConnection open(String url, boolean ours, String pin, Stop stop) throws Exception {
    URL first = new URL(url), at = first;
    for (int hop = 0; ; hop++) {
      boolean mine = ours && at.getProtocol().equalsIgnoreCase(first.getProtocol()) && at.getHost().equalsIgnoreCase(first.getHost()) && port(at) == port(first);
      HttpURLConnection c = (HttpURLConnection) at.openConnection();
      stop.use(c);
      c.setInstanceFollowRedirects(false);
      c.setConnectTimeout(15000);
      c.setReadTimeout(120000);
      if (mine) {
        String cookie = CookieManager.getInstance().getCookie(at.toString());
        if (cookie != null) c.setRequestProperty("Cookie", cookie);
        if (c instanceof HttpsURLConnection && pin != null && !pin.isEmpty()) pinned((HttpsURLConnection) c, pin);
      }
      int code = c.getResponseCode();
      String to = c.getHeaderField("Location");
      if (code != 301 && code != 302 && code != 303 && code != 307 && code != 308 || to == null || to.isEmpty()) return c;
      c.disconnect();
      if (hop >= 5) throw new IllegalStateException("too many redirects");
      URL next = new URL(at, to);
      String scheme = next.getProtocol().toLowerCase(Locale.ROOT);
      if (!scheme.equals("https") && !(scheme.equals("http") && at.getProtocol().equalsIgnoreCase("http"))) throw new IllegalStateException("bad redirect");
      at = next;
    }
  }

  private static int port(URL u) { return u.getPort() < 0 ? u.getDefaultPort() : u.getPort(); }

  // 系统证书认的照认；不认的只有指纹等于配对时记下的那一张才认（跟 WebView 的 onReceivedSslError 一个规矩）
  static void pinned(HttpsURLConnection c, String pin) throws Exception {
    TrustManagerFactory f = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
    f.init((KeyStore) null);
    X509TrustManager sys = null;
    for (TrustManager m : f.getTrustManagers()) if (m instanceof X509TrustManager) sys = (X509TrustManager) m;
    final X509TrustManager base = sys;
    // 网络安全配置分了域名（本机回环单独放行 http），系统就只收带主机名的校验，不带的一律抛错：正规证书（Tailscale 这类）也会被拒
    final X509TrustManagerExtensions byHost = new X509TrustManagerExtensions(sys);
    final String host = c.getURL().getHost();
    final boolean[] byPin = { false };
    X509TrustManager tm = new X509TrustManager() {
      @Override public void checkClientTrusted(X509Certificate[] chain, String auth) throws java.security.cert.CertificateException { base.checkClientTrusted(chain, auth); }
      @Override public void checkServerTrusted(X509Certificate[] chain, String auth) throws java.security.cert.CertificateException {
        try { byHost.checkServerTrusted(chain, auth, host); }
        catch (java.security.cert.CertificateException e) {
          if (chain == null || chain.length == 0 || !pin.equalsIgnoreCase(sha256(chain[0]))) throw e;
          byPin[0] = true;
        }
      }
      @Override public X509Certificate[] getAcceptedIssuers() { return base.getAcceptedIssuers(); }
    };
    SSLContext ssl = SSLContext.getInstance("TLS");
    ssl.init(null, new TrustManager[] { tm }, null);
    c.setSSLSocketFactory(ssl.getSocketFactory());
    final HostnameVerifier sysHost = HttpsURLConnection.getDefaultHostnameVerifier();
    c.setHostnameVerifier((name, session) -> byPin[0] || sysHost.verify(name, session));
  }

  static String sha256(X509Certificate cert) {
    try {
      byte[] d = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
      StringBuilder sb = new StringBuilder();
      for (byte b : d) sb.append(String.format("%02x", b));
      return sb.toString();
    } catch (Exception e) { return ""; }
  }
}
