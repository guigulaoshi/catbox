package local.catbox.workbench;

import android.content.ContentResolver;
import android.content.Context;
import java.io.File;
import java.lang.reflect.Field;
import java.util.Arrays;

// 单测用：上传清单（Uploads）对着 stubs/ 里的假安卓接口跑。参数：放清单的空目录。哪条不对就抛错退出。
public class RunUploads {
  static Context ctx;

  // 进程被收掉再起来：单例清掉，从盘上重读
  static Uploads reopen() throws Exception {
    Field f = Uploads.class.getDeclaredField("instance");
    f.setAccessible(true);
    f.set(null, null);
    return Uploads.get(ctx);
  }
  static UploadEngine.Task task(String id, String host, String tag, String uri) {
    UploadEngine.Task t = new UploadEngine.Task();
    t.id = id; t.host = host; t.tag = tag; t.uri = uri; t.name = id + ".mp4"; t.size = 10;
    t.send.url = "http://127.0.0.1:1/up?up={nonce}";
    t.send.headers.put("X-Name", "引号\" 反斜杠\\ 换行\n");
    t.abort = new UploadEngine.Request(); t.abort.url = "http://127.0.0.1:1/drop?drop={nonce}";
    t.origins.add("http://127.0.0.1:1");
    return t;
  }
  static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); }

  public static void main(String[] args) throws Exception {
    ctx = new Context(new File(args[0]));
    Uploads u = Uploads.get(ctx);

    UploadEngine.Task a = task("a", "h1", "x", "content://m/1"), b = task("b", "h1", "y", "content://m/2"),
      c = task("c", "h2", "x", "content://m/1"), d = task("d", "h1", "x", "content://m/4");
    u.add(Arrays.asList(a, b, c, d));
    check(u.list("h1", "").length() == 3 && u.list("h1", "x").length() == 2 && u.list("h2", "").length() == 1, "按电脑、按标签分");
    check(u.find("c", "h1") == null && u.find("c", "h2") != null, "别的电脑的任务拿不到");
    check(!u.remove(a), "没结束的不能收掉");

    // 传到一半、等重试、传完时进程没了
    a.state = "uploading"; a.nonce = "n-a"; a.loaded = 5;
    b.state = "waiting"; b.loaded = 3; b.nextAt = Long.MAX_VALUE;
    d.state = "done"; d.body = "{\"name\":\"d.mp4\"}"; d.updatedAt = u.now();
    u.save();
    String saved = new String(java.nio.file.Files.readAllBytes(new File(args[0], "uploads.json").toPath()), "UTF-8");
    check(!saved.contains("secret"), "配对凭据不落盘");
    u = reopen();
    a = u.find("a", "h1"); b = u.find("b", "h1"); d = u.find("d", "h1");
    check(a.state.equals("queued") && a.loaded == 0 && a.drops.equals(Arrays.asList("n-a")), "传到一半的从头排，那半截记着要清");
    check(b.state.equals("queued") && b.loaded == 0, "等重试的重新排");
    check(d.state.equals("done") && d.body.equals("{\"name\":\"d.mp4\"}"), "传完的结果还在");
    check(a.send.headers.get("X-Name").equals("引号\" 反斜杠\\ 换行\n") && a.abort.url.endsWith("drop={nonce}") && a.origins.size() == 1, "请求原样读回");

    // 收掉：清单里看不到，任务本身还在
    check(u.remove(d) && u.find("d", "h1") == null && u.list("h1", "").length() == 2 && u.all().size() == 4, "收掉的只从页面清单里拿掉");

    // 取消：传着的要告诉电脑别留；清理没送到前还算有活干
    a.drops.clear(); a.state = "uploading"; a.nonce = "n2";
    u.cancel(a);
    check(a.state.equals("cancelled") && a.drops.equals(Arrays.asList("n2")) && a.nextAt == 0, "取消传着的记一条清理");
    u.cancelAll();
    check(b.state.equals("cancelled") && u.busy() && u.next() == a, "欠着清理还算有活");
    u.step(a);   // 电脑连不上
    check(a.drops.size() == 1 && a.nextAt > u.now(), "清理没送到，过一会儿再试");
    u.networkBack();
    check(a.nextAt == 0, "网络回来马上试");
    a.dropsSince = 0;
    u.step(a);
    check(a.drops.isEmpty() && !u.busy(), "一直送不到的过了放弃时间就算了");

    // 到期：结束超过一天的删掉并放掉读权限（还有别的任务用同一个文件就不放），没传完超过一天的算失败
    long old = u.now() - Uploads.KEEP_MS - 1000;
    UploadEngine.Task e = task("e", "h1", "", "content://m/5"), f = task("f", "h1", "", "content://m/6");
    u.add(Arrays.asList(e, f));
    e.createdAt = old;
    f.state = "done"; f.updatedAt = old; f.drops.add("still");
    a.updatedAt = old;
    ContentResolver.released.clear();
    u.list("h1", "");
    check(e.state.equals("failed") && e.error.equals("expired"), "一天没传完的不再传");
    check(u.find("a", "h1") == null && !ContentResolver.released.contains("content://m/1"), "别的任务还用着的文件不放权限");
    check(u.find("f", "h1") != null, "还欠着清理的不删");

    // 电脑移除了：它的任务一起清掉
    u.dropHost("h2");
    check(u.find("c", "h2") == null && ContentResolver.released.contains("content://m/1"), "没人用了才放权限");
    check(reopen().list("h2", "").length() == 0, "清掉的不会重读回来");

    // 没传完的最多 300 个
    u = reopen();
    UploadEngine.Task[] many = new UploadEngine.Task[Uploads.MAX_PENDING + 1];
    for (int i = 0; i < many.length; i++) many[i] = task("m" + i, "h3", "", "content://n/" + i);
    boolean refused = false;
    try { u.add(Arrays.asList(many)); } catch (IllegalStateException x) { refused = true; }
    check(refused && u.list("h3", "").length() == 0, "超过上限整批不收");
    System.out.println("ok");
  }
}
