package local.catbox.workbench;

import java.io.FileInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;

// 单测用：拿 UploadEngine 传一个文件到 node 起的假电脑，跳过重试间隔，打出每一步和结果
public class Run {
  // 参数：file 名 文件 上传地址 清理地址 备用地址(逗号分) giveUpMs 取消在传到多少字节时(-1 不取消) 最多尝试几次 [retry=取消后马上重试 | grew=文件比报的长]
  public static void main(String[] args) throws Exception {
    if (args[0].equals("accept")) {
      for (int i = 1; i < args.length; i++) {
        FileAccept a = FileAccept.of(args[i].split(" "), e -> e.equals("mp4") ? "video/mp4" : e.equals("jpg") ? "image/jpeg" : e.equals("pdf") ? "application/pdf" : null);
        System.out.println("media=" + a.media + " other=" + a.other + " any=" + a.any + " image=" + a.image + " picker=" + a.pickerType + " mimes=" + Arrays.toString(a.mimes));
      }
      return;
    }
    if (args[0].equals("header")) {
      for (int i = 1; i < args.length; i += 2) System.out.println(args[i] + "=" + UploadEngine.headerOk(args[i], args[i + 1].replace("\\n", "\n")));
      return;
    }
    final String file = args[1];
    final long cancelAt = Long.parseLong(args[6]);
    final UploadEngine[] engine = new UploadEngine[1];
    final boolean retry = args.length > 8 && args[8].equals("retry");
    final boolean[] cancelled = { false };
    engine[0] = new UploadEngine(new UploadEngine.Env() {
      public InputStream open(UploadEngine.Task t) throws Exception { return new FileInputStream(file); }
      public HttpURLConnection connect(UploadEngine.Task t, URL url) throws Exception { return (HttpURLConnection) url.openConnection(); }
      public void progress(UploadEngine.Task t) {
        if (cancelAt < 0 || cancelled[0] || t.loaded < cancelAt || !t.state.equals("uploading")) return;
        cancelled[0] = true; engine[0].cancel(t); engine[0].abort(t);
        if (retry) engine[0].retry(t);
      }
      public long now() { return System.currentTimeMillis(); }
    }, 700);
    UploadEngine.Task t = new UploadEngine.Task();
    t.id = "t1"; t.size = new java.io.File(file).length() - (args.length > 8 && args[8].equals("grew") ? 1000 : 0);
    t.send.url = args[2];
    t.send.headers.put("X-Test", "1");
    t.send.headers.put("X-Nonce", "{nonce}");
    if (!args[3].isEmpty()) { t.abort = new UploadEngine.Request(); t.abort.url = args[3]; t.abort.headers.put("X-Test", "1"); }
    for (String o : args[4].split(",")) if (!o.isEmpty()) t.origins.add(o);
    t.giveUpMs = Long.parseLong(args[5]);
    int max = Integer.parseInt(args[7]);
    while (!t.finished() && t.attempt < max) {
      engine[0].flushDrops(t);
      engine[0].attempt(t);
      System.out.println("attempt " + t.attempt + " " + t.state + " " + t.error + " " + t.status);
    }
    engine[0].flushDrops(t);
    System.out.println("end " + t.state + " error=" + t.error + " drops=" + t.drops.size() + " body=" + t.body);
  }
}
