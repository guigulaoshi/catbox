package local.catbox.workbench;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

// 「存到手机」正在存的几份，和存的时候顶着的前台服务：锁屏、切到别的 App 照样存完，通知栏画进度、能取消。存完自己停。
public final class SaveService extends Service {
  private static final String CH = "saves";
  private static final int ID = 33, ID_END = 34, ID_BAD = 36;

  static final class Task {
    final int id; final String url; final Saver.Stop stop = new Saver.Stop();
    volatile boolean here;                 // 进度交给页面自己显示，App 不弹
    volatile long done = -1, total = -1;
    volatile String said = "";            // 存好了怎么说
    Task(int id, String url, boolean here) { this.id = id; this.url = url; this.here = here; }
  }
  private static final Map<String, Task> tasks = new LinkedHashMap<>();
  private static int seq;
  private static SaveService live;

  // 同一个地址正在存：回 null，不并发存两份
  static synchronized Task add(String url, boolean here) {
    if (tasks.containsKey(url)) return null;
    Task t = new Task(++seq, url, here);
    tasks.put(url, t);
    return t;
  }
  static synchronized Task find(String url) { return tasks.get(url); }
  static synchronized List<Task> all() { return new ArrayList<>(tasks.values()); }

  static void start(Context c) { try { c.startForegroundService(new Intent(c, SaveService.class)); } catch (Exception ignored) { /* 系统不让起：App 开着时照样存 */ } }
  private long drawn;
  static void changed() {
    SaveService s; synchronized (SaveService.class) { s = live; }
    long now = android.os.SystemClock.elapsedRealtime();
    if (s == null || now - s.drawn < 1000) return;
    s.drawn = now;
    s.redraw();
  }
  // 都在主线程上改通知：跟收尾排着队，收了以后不会又冒出一条划不掉的
  private void redraw() { new android.os.Handler(getMainLooper()).post(() -> { if (!all().isEmpty()) manager().notify(ID, note()); }); }
  // 存完、没存上、取消了：最后一份收尾时停掉服务。said 不空、App 又不在屏幕上时留一条通知
  static void end(Context c, Task t, String said) {
    SaveService s; boolean last;
    synchronized (SaveService.class) { tasks.remove(t.url); last = tasks.isEmpty(); s = live; }
    if (s != null) { if (last) s.finish(); else s.redraw(); }
    if (said.isEmpty() || Notify.visible) return;
    channel(c);
    c.getSystemService(NotificationManager.class).notify(said.equals(t.said) ? ID_END : ID_BAD, new Notification.Builder(c, CH).setSmallIcon(R.drawable.ic_notify).setColor(0xFFF5B92E)
      .setContentTitle(said).setAutoCancel(true).setContentIntent(openApp(c)).build());
  }

  // 回到猫窝：存完那条收掉；没存上的留着，等人看
  static void seen(Context c) { c.getSystemService(NotificationManager.class).cancel(ID_END); }

  private NotificationManager manager() { return getSystemService(NotificationManager.class); }
  private static void channel(Context c) { c.getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CH, Saver.t("存到手机", "Saving to phone"), NotificationManager.IMPORTANCE_LOW)); }
  private static PendingIntent openApp(Context c) {
    return PendingIntent.getActivity(c, 33, new Intent(c, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
  }
  private Notification note() {
    List<Task> now = all();
    Task t = now.isEmpty() ? null : now.get(now.size() - 1);
    long done = t == null ? 0 : Math.max(0, t.done), total = t == null ? -1 : t.total;
    Notification.Builder b = new Notification.Builder(this, CH).setSmallIcon(R.drawable.ic_notify).setColor(0xFFF5B92E)
      .setContentTitle(t == null || t.done < 0 ? Saver.t("正在存到手机", "Saving to phone") : Saver.formatProgress(done, total))
      .setProgress(100, total > 0 ? (int) Math.min(100, done * 100 / total) : 0, total <= 0)
      .setOngoing(true).setOnlyAlertOnce(true).setContentIntent(openApp(this))
      .addAction(new Notification.Action.Builder(null, now.size() > 1 ? Saver.t("全部取消", "Cancel all") : Saver.t("取消", "Cancel"), PendingIntent.getService(this, 34, new Intent(this, SaveService.class).setAction("cancel"), PendingIntent.FLAG_IMMUTABLE)).build());
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_DEFERRED);   // 几秒就存完的不闪一下
    return b.build();
  }

  private PowerManager.WakeLock cpu;
  private WifiManager.WifiLock wifi;
  @Override public void onCreate() {
    super.onCreate();
    channel(this);
    cpu = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "catbox:save");
    cpu.setReferenceCounted(false);
    WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
    if (wm != null) { wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "catbox:save"); wifi.setReferenceCounted(false); }
    synchronized (SaveService.class) { live = this; }
  }
  @Override public int onStartCommand(Intent intent, int flags, int startId) {
    try {
      if (Build.VERSION.SDK_INT >= 29) startForeground(ID, note(), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
      else startForeground(ID, note());
    } catch (Exception e) { stopSelf(); return START_NOT_STICKY; }
    if (intent != null && "cancel".equals(intent.getAction())) new Thread(() -> { for (Task t : all()) t.stop.now(); }, "catbox-save-stop").start();
    if (all().isEmpty()) { finish(); return START_NOT_STICKY; }   // 起来之前就存完了
    cpu.acquire();   // 停服务时放
    if (wifi != null) wifi.acquire();
    return START_NOT_STICKY;
  }
  private void finish() { new android.os.Handler(getMainLooper()).post(() -> { if (all().isEmpty()) { stopForeground(true); stopSelf(); } }); }
  @Override public void onDestroy() {
    synchronized (SaveService.class) { if (live == this) live = null; }
    if (cpu != null && cpu.isHeld()) cpu.release();
    if (wifi != null && wifi.isHeld()) wifi.release();
    super.onDestroy();
  }
  @Override public IBinder onBind(Intent intent) { return null; }
}
