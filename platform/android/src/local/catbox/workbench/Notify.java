package local.catbox.workbench;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.Build;
import android.os.IBinder;
import android.service.notification.StatusBarNotification;
import android.webkit.CookieManager;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import javax.net.ssl.HttpsURLConnection;

// 通知，三种（设置 › 通用）：events 有事才通知、off 始终不通知、always 常驻通知。内容都从电脑的 GET /api/notify 拿（core/phone-notify.mjs），这里只管画。
// always：这个前台服务一直连着电脑，通知栏留一条写着在干什么；有事另外提醒。从最近任务里划掉 App 就停。
// events：不留常驻的，由系统定时叫醒 NotifyJob 问一次（有对话在忙隔 2 分钟，都闲着隔 15 分钟；系统省电时会更晚）。
public final class Notify extends Service {
  static final String EVENTS = "events", OFF = "off", ALWAYS = "always";
  private static final String CH_STATUS = "status", CH_EVENTS = "events_quiet", CH_EVENTS_OLD = "events";
  private static final int ID_STATUS = 8, ID_EVENT = 9, JOB = 21;
  private static final long BUSY_MS = 2 * 60000, IDLE_MS = 15 * 60000;
  private static volatile Notify running = null;
  // 猫窝正在屏幕上：有事界面上看得到，不再弹
  static volatile boolean visible = false;
  // 上次没问通（配对过期、连不上）：页面重新打开时马上再问，不等下一轮
  static volatile boolean failing = false;

  static SharedPreferences prefs(Context c) { return c.getSharedPreferences("catbox", MODE_PRIVATE); }
  static String mode(Context c) {
    String m = prefs(c).getString("notify_mode", EVENTS);
    return OFF.equals(m) || ALWAYS.equals(m) ? m : EVENTS;
  }
  static boolean allowed(Context c) { return c.getSystemService(NotificationManager.class).areNotificationsEnabled(); }

  // 照现在的设置起停；开着的时候再调一次就是马上重新问一遍（换了电脑、回到前台）
  static void apply(Context c) {
    channels(c);
    String m = mode(c);
    boolean on = !OFF.equals(m) && allowed(c) && !origins(prefs(c)).isEmpty();   // 没配过电脑：没东西可问
    if (on && ALWAYS.equals(m)) {
      try { c.startForegroundService(new Intent(c, Notify.class)); } catch (Exception ignored) { /* 在后台时系统不让起，下次打开再起 */ }
    } else if (running != null) c.stopService(new Intent(c, Notify.class));
    if (on) schedule(c, 30000);
    else {
      c.getSystemService(JobScheduler.class).cancel(JOB);
      clearEvents(c);
    }
  }
  static void setMode(Context c, String m) {
    if (!EVENTS.equals(m) && !OFF.equals(m) && !ALWAYS.equals(m)) return;
    prefs(c).edit().putString("notify_mode", m).apply();
    apply(c);
  }

  // 换了电脑、移除了电脑：原来那台的提醒收掉，照新的这台重新来
  static void hostChanged(Context c) { clearEvents(c); apply(c); }

  // WebView 下发的通用通知策略（静音/震动/仅响一次/通道 ID），以后改通知行为直接由网页改配置、无需重装 APK
  static JSONObject config(Context c) {
    try { return new JSONObject(prefs(c).getString("notify_config", "{}")); } catch (Exception e) { return new JSONObject(); }
  }
  static void setConfig(Context c, JSONObject cfg) {
    if (cfg == null) return;
    prefs(c).edit().putString("notify_config", cfg.toString()).apply();
    channels(c);
  }
  static void createChannel(Context c, String id, String name, int importance, boolean vibration, boolean sound, boolean badge) {
    if (id == null || id.isEmpty()) return;
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    NotificationChannel ch = new NotificationChannel(id, name == null || name.isEmpty() ? id : name, importance);
    ch.setShowBadge(badge);
    ch.enableVibration(vibration);
    if (!sound) ch.setSound(null, null);
    nm.createNotificationChannel(ch);
  }
  static void deleteChannel(Context c, String id) {
    if (id == null || id.isEmpty()) return;
    c.getSystemService(NotificationManager.class).deleteNotificationChannel(id);
  }
  static void post(Context c, String tag, int id, String channel, String title, String text, boolean ongoing, boolean onlyAlertOnce, String openChat) {
    channels(c);
    String ch = (channel == null || channel.isEmpty()) ? CH_EVENTS : channel;
    Notification.Builder b = new Notification.Builder(c, ch)
      .setSmallIcon(R.drawable.ic_notify).setColor(0xFFF5B92E)
      .setContentTitle(title == null ? "" : title)
      .setContentText(text == null ? "" : text)
      .setStyle(new Notification.BigTextStyle().bigText(text == null ? "" : text))
      .setOngoing(ongoing)
      .setOnlyAlertOnce(onlyAlertOnce)
      .setAutoCancel(!ongoing)
      .setContentIntent(open(c, openChat == null ? "" : openChat));
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    if (tag != null && !tag.isEmpty()) nm.notify(tag, id, b.build());
    else nm.notify(id, b.build());
  }
  static void cancel(Context c, String tag, int id) {
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    if (tag != null && !tag.isEmpty()) nm.cancel(tag, id);
    else nm.cancel(id);
  }

  private static void channels(Context c) {
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    // 旧的 "events" 通道用默认重要度会震动响铃；改用新的静音通道并删掉旧通道，老设备原地升级立刻生效
    nm.deleteNotificationChannel(CH_EVENTS_OLD);
    NotificationChannel s = new NotificationChannel(CH_STATUS, Saver.t("常驻通知", "Ongoing status"), NotificationManager.IMPORTANCE_LOW);
    s.setShowBadge(false);
    s.enableVibration(false);
    s.setSound(null, null);
    nm.createNotificationChannel(s);
    JSONObject cfg = config(c);
    String evId = cfg.optString("channel", CH_EVENTS);
    if (evId.isEmpty()) evId = CH_EVENTS;
    int imp = cfg.optInt("importance", NotificationManager.IMPORTANCE_LOW);
    boolean vib = cfg.optBoolean("vibration", false);
    boolean snd = cfg.optBoolean("sound", false);
    NotificationChannel e = new NotificationChannel(evId, Saver.t("有事提醒", "Needs your attention"), imp);
    e.enableVibration(vib);
    if (!snd) e.setSound(null, null);
    nm.createNotificationChannel(e);
  }
  private static PendingIntent open(Context c, String chat) {
    // 动作里带上对话编号：系统按动作区分 PendingIntent，不然几条通知会共用最后那一个
    Intent i = new Intent(c, MainActivity.class).setAction("open:" + chat).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    if (!chat.isEmpty()) i.putExtra("open", chat);
    return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
  }

  // —— 问电脑 ——
  static final class Refused extends Exception { final int code; Refused(int code) { super("HTTP " + code); this.code = code; } }

  // 上次打开成功的地址排最前，后面是这台电脑配对时的其它地址
  private static List<String> origins(SharedPreferences p) {
    Set<String> out = new LinkedHashSet<>();
    String pin = p.getString("current", ""), at = p.getString("notify_origin", "");
    if (!at.isEmpty() && (at.startsWith("http://") || p.getString("notify_pin", "").equals(pin))) out.add(at);
    if (at.startsWith("http://")) return new ArrayList<>(out);
    try {
      JSONArray a = new JSONArray(p.getString("hosts", "[]"));
      for (int i = 0; i < a.length(); i++) {
        JSONObject h = a.optJSONObject(i);
        if (h != null && !pin.isEmpty() && pin.equals(h.optString("pin"))) for (String l : MainActivity.parseLinks(h.optString("links"))) out.add(MainActivity.originOf(l));
      }
    } catch (Exception ignored) { /* 没配过电脑 */ }
    return new ArrayList<>(out);
  }
  private static JSONObject ask(Context c, String sig, int wait, Notify holder) throws Exception {
    SharedPreferences p = prefs(c);
    final String pin = p.getString("current", "");
    Exception last = new IllegalStateException("no computer");
    for (String o : origins(p)) {
      HttpURLConnection u = null;
      try {
        u = (HttpURLConnection) new URL(o + "api/notify?wait=" + wait + "&sig=" + URLEncoder.encode(sig, "UTF-8")).openConnection();
        u.setConnectTimeout(5000);
        u.setReadTimeout((wait + 20) * 1000);
        u.setInstanceFollowRedirects(false);
        boolean cookieSafe = o.startsWith("https://") || o.startsWith("http://127.0.0.1") || o.startsWith("http://localhost");
        String cookie = cookieSafe ? CookieManager.getInstance().getCookie(o) : null;
        if (cookie != null) u.setRequestProperty("Cookie", cookie);
        if (u instanceof HttpsURLConnection) Saver.pinned((HttpsURLConnection) u, pin);
        if (holder != null) holder.conn = u;
        int code = u.getResponseCode();
        if (code != 200) throw new Refused(code);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        try (InputStream in = u.getInputStream()) {
          byte[] buf = new byte[8192];
          for (int n; (n = in.read(buf)) > 0; ) { out.write(buf, 0, n); if (out.size() > 1 << 20) throw new IllegalStateException("too large"); }
        }
        JSONObject d = new JSONObject(new String(out.toByteArray(), StandardCharsets.UTF_8));
        // 问着的时候换了电脑：这份是原来那台的，不要
        if (!pin.equals(p.getString("current", ""))) throw new IllegalStateException("host changed");
        d.put("host", pin);
        failing = false;
        if (!o.equals(p.getString("notify_origin", ""))) p.edit().putString("notify_origin", o).putString("notify_pin", pin).apply();
        return d;
      } catch (Exception e) {
        if (holder != null && holder.again) throw e;   // 自己掐断的：换了电脑或停了，不再试别的地址
        if (!(last instanceof Refused)) last = e;
      } finally {
        if (holder != null) holder.conn = null;
        if (u != null) u.disconnect();
      }
    }
    failing = true;
    throw last;
  }

  // —— 有事提醒：同一件事只弹一次；看过了（电脑上看的也算）自己收掉 ——
  private static Set<String> keys(JSONObject d) {
    Set<String> out = new HashSet<>();
    JSONArray a = d.optJSONArray("attention");
    for (int i = 0; a != null && i < a.length(); i++) out.add(a.optJSONObject(i).optString("key"));
    return out;
  }
  private static boolean fresh(Context c, JSONObject d) {
    Set<String> known = known(c);
    return known != null && !known.containsAll(keys(d));
  }
  // 提醒过的；没记过、或换了电脑时是 null：先记下现有的，不把老早就在那的一口气全弹出来
  private static Set<String> known(Context c) {
    SharedPreferences p = prefs(c);
    return p.getString("notify_known_host", "-").equals(p.getString("current", "")) ? p.getStringSet("notify_known", null) : null;
  }
  private static synchronized void events(Context c, JSONObject d) {
    if (OFF.equals(mode(c)) || !d.optString("host").equals(prefs(c).getString("current", ""))) return;
    Set<String> known = known(c), chats = new HashSet<>();
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    JSONArray a = d.optJSONArray("attention");
    for (int i = 0; a != null && i < a.length(); i++) {
      JSONObject x = a.optJSONObject(i);
      String id = x.optString("id"), text = x.optString("text");
      chats.add(id);
      if (visible || known == null || known.contains(x.optString("key"))) continue;
      JSONObject cfg = config(c);
      String evId = cfg.optString("channel", CH_EVENTS);
      if (evId.isEmpty()) evId = CH_EVENTS;
      boolean once = cfg.optBoolean("onlyAlertOnce", true);
      nm.notify(id, ID_EVENT, new Notification.Builder(c, evId)
        .setSmallIcon(R.drawable.ic_notify).setColor(0xFFF5B92E)
        .setContentTitle(x.optString("title")).setContentText(text)
        .setStyle(new Notification.BigTextStyle().bigText(text))
        .setOnlyAlertOnce(once)
        .setContentIntent(open(c, id)).setAutoCancel(true).build());
    }
    for (StatusBarNotification n : nm.getActiveNotifications()) if (n.getId() == ID_EVENT && !chats.contains(n.getTag())) nm.cancel(n.getTag(), ID_EVENT);
    prefs(c).edit().putStringSet("notify_known", keys(d)).putString("notify_known_host", prefs(c).getString("current", "")).apply();
  }
  static void clearEvents(Context c) {
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    for (StatusBarNotification n : nm.getActiveNotifications()) if (n.getId() == ID_EVENT) nm.cancel(n.getTag(), ID_EVENT);
    prefs(c).edit().remove("notify_known").apply();
  }
  // 打开、离开猫窝时马上核对一次：看过的当场撤掉，图标上的点不等下一轮（最久 15 分钟）才灭。只撤不弹，新的事照旧由定时那次来弹
  static void tidy(final Context any, final long after) {
    final Context c = any.getApplicationContext();
    if (running != null || OFF.equals(mode(c))) return;   // 常驻服务一直连着，它自己会撤
    boolean some = false;
    for (StatusBarNotification n : c.getSystemService(NotificationManager.class).getActiveNotifications()) some |= n.getId() == ID_EVENT;
    if (!some) return;
    new Thread(() -> {
      try { Thread.sleep(after); long asked = System.currentTimeMillis(); drop(c, ask(c, "", 0, null), asked); } catch (Exception ignored) { /* 连不上电脑：等定时那次 */ }
    }).start();
  }
  // 只撤问之前就挂着的：问的工夫里定时那次刚弹出来的新事，这份回话里还没有
  private static synchronized void drop(Context c, JSONObject d, long asked) {
    if (!d.optString("host").equals(prefs(c).getString("current", ""))) return;
    Set<String> chats = new HashSet<>();
    JSONArray a = d.optJSONArray("attention");
    for (int i = 0; a != null && i < a.length(); i++) chats.add(a.optJSONObject(i).optString("id"));
    NotificationManager nm = c.getSystemService(NotificationManager.class);
    for (StatusBarNotification n : nm.getActiveNotifications()) if (n.getId() == ID_EVENT && !chats.contains(n.getTag()) && n.getPostTime() < asked) nm.cancel(n.getTag(), ID_EVENT);
  }
  // 刚冒出来的先等几秒再问一次：人就在电脑前看着的，这几秒里已经记成看过了，不用再响
  private static JSONObject settle(Context c, JSONObject d, Notify holder) throws Exception {
    if (visible || !fresh(c, d)) return d;
    Thread.sleep(4000);
    return ask(c, "", 0, holder);
  }

  // —— 有事才通知：系统定时叫醒 ——
  static void schedule(Context c, long after) {
    c.getSystemService(JobScheduler.class).schedule(new JobInfo.Builder(JOB, new ComponentName(c, Check.class))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setMinimumLatency(after).setPersisted(true).build());
  }
  public static final class Check extends JobService {
    private Thread work;
    @Override public boolean onStartJob(JobParameters params) {
      if (OFF.equals(mode(this)) || !allowed(this)) return false;
      work = new Thread(() -> {
        long next = IDLE_MS;
        // 常驻服务在跑就由它管，这里只留个底：服务没了还能接着提醒
        if (running == null) try {
          JSONObject d = settle(this, ask(this, "", 0, null), null);
          events(this, d);
          if (d.optInt("busy") > 0) next = BUSY_MS;
        } catch (InterruptedException e) { return; } catch (Refused e) { if (e.code == 403) clearEvents(this); } catch (Exception ignored) { /* 连不上电脑：下次再问 */ }
        jobFinished(params, false);
        if (!OFF.equals(mode(this))) schedule(this, next);   // 要在 jobFinished 之后：同一个编号重排会把正在跑的这次掐掉
      });
      work.start();
      return true;
    }
    @Override public boolean onStopJob(JobParameters params) { if (work != null) work.interrupt(); return true; }
  }

  // —— 常驻通知 ——
  private final Object turn = new Object();
  private volatile HttpURLConnection conn;
  private volatile boolean stopped = false, again = false;
  private ConnectivityManager.NetworkCallback net;
  private Notification shown;

  @Override public IBinder onBind(Intent i) { return null; }
  @Override public void onCreate() {
    super.onCreate();
    running = this;
    channels(this);
    shown = status(Saver.t("猫窝", "CatBox"), Saver.t("正在连电脑…", "Connecting…"), null);
    new Thread(this::loop).start();
    // 换了网络（断了又通、Wi-Fi 换流量）马上重连，不等超时
    net = new ConnectivityManager.NetworkCallback() { @Override public void onAvailable(Network n) { poke(); } };
    getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(net);
  }
  @Override public int onStartCommand(Intent intent, int flags, int id) {
    try {
      if (Build.VERSION.SDK_INT >= 34) startForeground(ID_STATUS, shown, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
      else startForeground(ID_STATUS, shown);
    } catch (Exception e) { stopSelf(); return START_NOT_STICKY; }   // 系统在后台重起它时可能不让：下次打开再起
    if (intent == null || !"back".equals(intent.getAction())) poke();
    return START_STICKY;
  }
  @Override public void onTaskRemoved(Intent root) { stopSelf(); }
  @Override public void onDestroy() {
    stopped = true;
    if (running == this) running = null;
    if (net != null) try { getSystemService(ConnectivityManager.class).unregisterNetworkCallback(net); } catch (Exception ignored) { }
    poke();
    stopForeground(STOP_FOREGROUND_REMOVE);
    super.onDestroy();
  }
  // 掐掉正在等的那次、叫醒正在歇的，马上重新问
  private void poke() {
    synchronized (turn) { again = true; turn.notifyAll(); }
    final HttpURLConnection u = conn;
    if (u != null) new Thread(u::disconnect).start();   // 断开会碰网络，不能在主线程上
  }
  private void rest(long ms) {
    synchronized (turn) { if (!again && !stopped) try { turn.wait(ms); } catch (InterruptedException ignored) { } }
  }

  private void loop() {
    String sig = "";
    int fails = 0;
    while (!stopped) {
      again = false;
      try {
        JSONObject d = ask(this, sig, sig.isEmpty() ? 0 : 50, this);
        fails = 0;
        sig = d.optString("sig");
        JSONObject s = d.optJSONObject("status");
        if (s != null) show(s.optString("title"), s.optString("text"), s.optJSONArray("lines"));
        events(this, settle(this, d, this));
        rest(2000);
      } catch (Exception e) {
        if (stopped) return;
        sig = "";
        if (again) continue;
        fails++;
        int code = e instanceof Refused ? ((Refused) e).code : 0;
        // 主服务重启、切网时断一下很快就好，连着几次都不通才说
        if (code == 403) { clearEvents(this); show(Saver.t("猫窝", "CatBox"), Saver.t("配对已过期，打开重新配对", "Pairing expired. Open to pair again"), null); }
        else if (code == 404) show(Saver.t("猫窝", "CatBox"), Saver.t("电脑上的猫窝要更新后才能显示", "Update CatBox on your computer to see its status"), null);
        else if (fails >= 3) show(Saver.t("猫窝", "CatBox"), Saver.t("连不上电脑", "Can't reach your computer"), null);
        rest(code == 403 || code == 404 ? 5 * 60000 : Math.min(60000, 3000L << Math.min(fails, 5)));
      }
    }
  }

  private String was = "";
  private void show(String title, String text, JSONArray lines) {
    String k = title + "\n" + text + "\n" + lines;
    if (k.equals(was) || stopped) return;
    was = k;
    shown = status(title, text, lines);
    getSystemService(NotificationManager.class).notify(ID_STATUS, shown);
  }
  private Notification status(String title, String text, JSONArray lines) {
    // 新系统上常驻的也划得掉：划掉就补回来，不想要到设置里换一种
    PendingIntent back = PendingIntent.getService(this, 1, new Intent(this, Notify.class).setAction("back"), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    Notification.Builder b = new Notification.Builder(this, CH_STATUS)
      .setSmallIcon(R.drawable.ic_notify).setColor(0xFFF5B92E)
      .setContentTitle(title).setContentText(text)
      .setContentIntent(open(this, "")).setDeleteIntent(back)
      .setOngoing(true).setOnlyAlertOnce(true).setShowWhen(false);
    if (Build.VERSION.SDK_INT >= 31) b.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
    if (lines != null && lines.length() > 1) {
      Notification.InboxStyle in = new Notification.InboxStyle();
      for (int i = 0; i < Math.min(6, lines.length()); i++) in.addLine(lines.optString(i));
      b.setStyle(in);
    } else b.setStyle(new Notification.BigTextStyle().bigText(text));
    return b.build();
  }
}
