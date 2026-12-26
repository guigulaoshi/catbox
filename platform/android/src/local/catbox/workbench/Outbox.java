package local.catbox.workbench;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import org.json.JSONException;
import org.json.JSONObject;

// 没网时写的、还没交给电脑的（网页那头是 web/outbox.js）：一条一个文件，按电脑（证书指纹）分目录。
// 不放网页自己的存储里：那是按地址分的，同一台电脑换个地址连就看不到了，系统还可能清掉。
// 写进磁盘（sync）再改名盖过去，才回「写好了」：断电、被收掉不留半截。
final class Outbox {
  private final File root;

  Outbox(File filesDir) { root = new File(filesDir, "outbox"); }

  private static String hex(String s) {
    try {
      StringBuilder out = new StringBuilder();
      for (byte b : MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8))) out.append(String.format("%02x", b));
      return out.toString();
    } catch (Exception e) { throw new IllegalStateException(e); }
  }

  // 页面打开时记下是哪台电脑，写和删时带来：正在换电脑的那一下，旧页面最后几个字不会存到新电脑名下。老页面不带的照旧
  static String tag(String pin) { return hex(pin); }
  static void same(String want, String pin) throws IOException { if (!want.isEmpty() && !want.equals(hex(pin))) throw new IOException("host changed"); }

  private File dir(String pin) { return new File(root, hex(pin)); }

  synchronized void put(String pin, String key, String value) throws IOException, JSONException {
    File d = dir(pin);
    if (!d.isDirectory() && !d.mkdirs()) throw new IOException("mkdir");
    File to = new File(d, hex(key)), tmp = new File(d, to.getName() + ".tmp");
    try (FileOutputStream o = new FileOutputStream(tmp)) {
      o.write(new JSONObject().put("key", key).put("value", value).toString().getBytes(StandardCharsets.UTF_8));
      o.getFD().sync();
    }
    if (!tmp.renameTo(to)) throw new IOException("rename");
  }

  synchronized void del(String pin, String key) throws IOException {
    File f = new File(dir(pin), hex(key));
    if (f.exists() && !f.delete()) throw new IOException("delete");
  }

  synchronized JSONObject all(String pin) throws IOException, JSONException {
    JSONObject out = new JSONObject();
    File[] list = dir(pin).listFiles((d, n) -> !n.endsWith(".tmp"));
    if (list != null) for (File f : list) {
      byte[] buf = new byte[(int) f.length()];
      try (InputStream in = new FileInputStream(f)) { for (int at = 0, n; at < buf.length && (n = in.read(buf, at, buf.length - at)) > 0; at += n) { } }
      JSONObject x = new JSONObject(new String(buf, StandardCharsets.UTF_8));
      out.put(x.getString("key"), x.getString("value"));
    }
    return out;
  }

  // 还没交的有几条：新建的对话、要发的话都算；稿子只算改过没交的（平时预存的不算）
  synchronized int count(String pin) {
    int n = 0;
    try {
      JSONObject all = all(pin);
      for (java.util.Iterator<String> it = all.keys(); it.hasNext();) {
        String k = it.next();
        if (!k.startsWith("doc:")) { n++; continue; }
        JSONObject v = new JSONObject(all.getString(k));
        if (v.has("sent") || !v.optString("text").equals(v.getJSONObject("base").optString("text"))) n++;
      }
    } catch (Exception e) { return Math.max(n, 1); }   // 读不懂的当还有，别让人放心删
    return n;
  }

  synchronized void drop(String pin) {
    File d = dir(pin);
    File[] list = d.listFiles();
    if (list != null) for (File f : list) f.delete();
    d.delete();
  }
}
