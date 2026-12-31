package local.catbox.workbench;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ClipData;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;

import java.util.List;

// 上传的前台服务：切到后台、锁屏照样传完；通知栏画进度，能整批取消。没活干了自己停。
public final class UploadService extends Service implements Uploads.Listener {
  private static final String CH = "uploads";
  private static final int ID = 31, ID_END = 32, ID_BAD = 35;
  private final Object wakeUp = new Object();
  private Thread worker;
  private volatile boolean stopped;
  private PowerManager.WakeLock cpu;
  private WifiManager.WifiLock wifi;
  private ConnectivityManager.NetworkCallback net;
  private final Handler main = new Handler(Looper.getMainLooper());
  private Uploads uploads;
  private long since, drawn;
  private int lastStart;

  // 起服务（或叫醒它干新活）。要在 App 在前台时调；uris 带上读权限，页面那个界面没了也读得到
  static boolean start(Context c, List<String> uris) {
    Intent i = new Intent(c, UploadService.class);
    if (uris != null && !uris.isEmpty()) {
      ClipData clip = ClipData.newRawUri("upload", Uri.parse(uris.get(0)));
      for (int k = 1; k < uris.size(); k++) clip.addItem(new ClipData.Item(Uri.parse(uris.get(k))));
      i.setClipData(clip);
      i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }
    try { c.startForegroundService(i); return true; }
    catch (Exception e) {
      // 有的来源（自己拼的、权限过了期的）带不了授权：不带再起一次
      try { c.startForegroundService(new Intent(c, UploadService.class)); return true; } catch (Exception again) { return false; }
    }
  }

  @Override public void onCreate() {
    super.onCreate();
    LocalMedia.get(this);
    uploads = Uploads.get(this);
    NotificationChannel ch = new NotificationChannel(CH, Saver.t("上传", "Uploads"), NotificationManager.IMPORTANCE_LOW);
    getSystemService(NotificationManager.class).createNotificationChannel(ch);
    cpu = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "catbox:upload");
    cpu.setReferenceCounted(false);
    WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
    if (wm != null) { wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "catbox:upload"); wifi.setReferenceCounted(false); }
    net = new ConnectivityManager.NetworkCallback() {
      @Override public void onAvailable(Network n) { uploads.networkBack(); poke(); }
    };
    try { getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(net); } catch (Exception e) { net = null; }
    Uploads.service = this;
  }

  @Override public int onStartCommand(Intent intent, int flags, int startId) {
    lastStart = startId;
    try {
      if (Build.VERSION.SDK_INT >= 29) startForeground(ID, progressNote(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
      else startForeground(ID, progressNote());
    } catch (Exception e) { stopSelf(); return START_NOT_STICKY; }   // 系统不让在后台起：下次打开 App 接着传
    if (intent != null && "cancel".equals(intent.getAction())) uploads.cancelAll();
    cpu.acquire();   // 停服务时放
    if (wifi != null) wifi.acquire();
    synchronized (wakeUp) {
      if (worker == null) { since = System.currentTimeMillis(); worker = new Thread(this::work, "catbox-upload"); worker.start(); }
      wakeUp.notifyAll();
    }
    return START_STICKY;   // 被系统收掉后它会再拉起来（拉不起来就等下次打开 App）
  }

  private void work() {
    while (!stopped) {
      UploadEngine.Task t = uploads.next();
      if (t != null) {
        try { uploads.step(t); }
        catch (Throwable e) { android.util.Log.w("CatBox", "上传出错", e); uploads.engine.cancel(t); t.state = "failed"; t.error = "file"; uploads.save(); }
        continue;
      }
      synchronized (wakeUp) {
        if (!uploads.busy()) { worker = null; break; }
        try { wakeUp.wait(1000); } catch (InterruptedException e) { break; }
      }
    }
    // 收工放在主线程上做，跟 onStartCommand 排着队：这中间又来了新活（有了新线程）就不收
    main.post(() -> {
      synchronized (wakeUp) { if (stopped || worker != null) return; }
      summary();
      stopForeground(true);
      stopSelfResult(lastStart);   // 还有没送到的启动请求就不停
    });
  }

  private void poke() { synchronized (wakeUp) { wakeUp.notifyAll(); } }

  @Override public void changed(UploadEngine.Task t) {
    poke();
    long now = android.os.SystemClock.elapsedRealtime();
    if (t.state.equals("uploading") && now - drawn < 1000) return;
    drawn = now;
    if (!stopped && worker != null) getSystemService(NotificationManager.class).notify(ID, progressNote());
  }

  private PendingIntent openApp() {
    Intent i = new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    return PendingIntent.getActivity(this, 31, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
  }

  private Notification progressNote() {
    int total = 0, done = 0;
    UploadEngine.Task now = null, waiting = null;
    for (UploadEngine.Task t : uploads.all()) {
      if (t.finished() && t.updatedAt < since) continue;
      if (t.state.equals("cancelled")) continue;
      total++;
      if (t.finished()) done++;
      if (t.state.equals("uploading")) now = t;
      if (t.state.equals("waiting")) waiting = t;
    }
    int percent = now != null && now.size > 0 ? (int) Math.min(100, now.loaded * 100 / now.size) : 0;
    String count = total > 1 ? " " + Math.min(done + 1, total) + "/" + total : "";
    String title = now == null && waiting != null ? Saver.t("等网络好了接着传", "Waiting to retry upload") : Saver.t("正在上传", "Uploading") + count;
    Notification.Builder b = new Notification.Builder(this, CH)
      .setSmallIcon(R.drawable.ic_notify).setColor(0xFFF5B92E)
      .setContentTitle(title)
      .setContentText(now != null ? now.name + (now.size > 0 ? " · " + percent + "%" : "") : waiting != null ? waiting.name : "")
      .setProgress(100, percent, now == null || now.size <= 0)
      .setOngoing(true).setOnlyAlertOnce(true)
      .setContentIntent(openApp())
      .addAction(new Notification.Action.Builder(null, Saver.t("取消上传", "Cancel"),
        PendingIntent.getService(this, 32, new Intent(this, UploadService.class).setAction("cancel"), PendingIntent.FLAG_IMMUTABLE)).build());
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
    return b.build();
  }

  // 回到猫窝：「传完了」那条没用了，收掉；没传上的留着，等人看
  static void seen(Context c) { c.getSystemService(NotificationManager.class).cancel(ID_END); }

  // 不在屏幕上时传完了、传不上：留一条通知
  private void summary() {
    if (Notify.visible) return;
    int ok = 0, bad = 0;
    for (UploadEngine.Task t : uploads.all()) {
      if (t.updatedAt < since) continue;
      if (t.state.equals("done")) ok++;
      if (t.state.equals("failed")) bad++;
    }
    if (ok + bad == 0) return;
    String title = bad == 0 ? Saver.t(ok + " 个文件已传到电脑", ok + (ok == 1 ? " file" : " files") + " sent to your computer") : Saver.t(bad + " 个文件没传上", bad + " file(s) failed to upload");
    getSystemService(NotificationManager.class).notify(bad == 0 ? ID_END : ID_BAD, new Notification.Builder(this, CH)
      .setSmallIcon(R.drawable.ic_notify).setColor(0xFFF5B92E).setContentTitle(title).setAutoCancel(true).setContentIntent(openApp()).build());
  }

  @Override public void onDestroy() {
    stopped = true;
    Uploads.service = null;
    poke();
    if (net != null) try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(net); } catch (Exception ignored) { }
    if (cpu != null && cpu.isHeld()) cpu.release();
    if (wifi != null && wifi.isHeld()) wifi.release();
    super.onDestroy();
  }

  @Override public IBinder onBind(Intent intent) { return null; }
}
