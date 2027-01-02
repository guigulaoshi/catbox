package local.catbox.workbench;

import android.Manifest;
import android.provider.MediaStore;
import android.provider.Settings;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.UiModeManager;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.content.res.Configuration;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.location.Address;
import android.location.Geocoder;
import android.location.Location;
import android.location.LocationManager;
import android.location.LocationRequest;
import android.net.ConnectivityManager;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.net.http.SslError;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Handler;
import android.os.ext.SdkExtensions;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.provider.OpenableColumns;
import android.view.MotionEvent;
import android.view.ViewConfiguration;
import android.os.Looper;
import android.text.TextUtils;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.Window;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.SslErrorHandler;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.security.MessageDigest;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.TimeZone;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends Activity {
  private static final int REQ_FILE = 101;
  private static final int REQ_MIC = 102;
  private static final int REQ_NOTIFY = 104;
  private static final int REQ_BRIDGE_PERM = 105;
  private static final int REQ_CAMERA = 106;
  private static final int REQ_CAM_PERM = 107;
  // 浮窗提词等着用户去系统设置里开「显示在其他应用上层」：回来时开了就接着浮出来
  private String pendingPrompter = null;
  private String pendingPermReqId = null;
  private String pendingPermName = null;
  private String[] pendingWebRes = null;
  // 系统选择器拍照临时文件、通用桥 camera.capture 状态、来自其他 App 的系统分享队列
  private File fileChooserPhoto = null;
  private Uri fileChooserPhotoUri = null;
  private String pendingCamReqId = null;
  private File pendingCamFile = null;
  private int pendingCamMaxWidth = 0;
  private int pendingCamQuality = 88;
  private boolean waitingCamPermForCapture = false;
  private volatile JSONObject pendingShare = null;
  // 选文件最近交给网页的那些（upload.picked、upload.start 按 ref 找）：只认这里面的，网页指不了别的 content:// 地址
  private final java.util.LinkedHashMap<String, Uri> picked = new java.util.LinkedHashMap<>();
  private final java.util.Map<String, String> pickedBy = new java.util.HashMap<>();   // 是在哪台电脑的页面上选的：换了电脑的页面拿不到
  private int pickSeq = 0;

  private final ExecutorService pool = Executors.newCachedThreadPool();
  private final ExecutorService headsetLine = Executors.newSingleThreadExecutor();   // 切耳机、切回来排着做：先放再切的不会颠倒
  private Headset headset;
  private final ExecutorService micLook = Executors.newSingleThreadExecutor();   // 看麦克风的单独排：等登记上的那一秒不耽误切耳机
  private Mics mics;
  private final Handler main = new Handler(Looper.getMainLooper());
  private SharedPreferences prefs;
  private FrameLayout shell;
  private FrameLayout root;
  private LinearLayout saveBar;
  private TextView saveLabel, saveStop;
  private ProgressBar saveProgress;
  private int saveInsetTop;
  private WebView web;
  private volatile String pin = "";
  private volatile String activeUrl = "";
  private ValueCallback<Uri[]> fileCb;
  private PermissionRequest pendingPerm;
  private boolean dark;
  private boolean full;
  // 离线：页面那边存好离线版的地址（web/sw.js）；连不上电脑时照样打开它，由它拿存着的那份；opening 防止打不开时来回重试
  private boolean offlineTry;
  private boolean bootProbing;
  private boolean mainHttpErr;
  // 主页面这次没打开（断网、DNS、证书、离线缓存交回错误）：WebView 随后照样调 onPageFinished，传的还是原来的地址，不能凭它把错误页亮出来
  private boolean mainNetErr;
  private boolean borrowedOnce;
  private boolean showingOffline;
  // 整屏「连不上电脑」时自己重试：回到前台、网络恢复马上试，平时越试越慢；只探端口，通了才重新打开，屏上不闪
  private static final long[] RETRY_MS = {3000, 5000, 10000, 20000, 30000, 60000};
  private boolean unreachable, probing, resumed, quietBusy;
  private int retryStep;
  private ConnectivityManager.NetworkCallback netWatch;
  private final Runnable autoRetry = this::probeUnreachable;
  private Updater updater;
  private int bootSeq;

  @Override protected void onCreate(Bundle saved) {
    super.onCreate(saved);
    prefs = getSharedPreferences("catbox", MODE_PRIVATE);
    updater = new Updater(this, pool, main, this::tellUpdate);
    headset = new Headset(this);
    mics = new Mics(this);
    migrate();
    setRequestedOrientation(defaultOrientation());
    LocalMedia.get(this);
    dark = wantDark(getResources().getConfiguration());
    shell = new FrameLayout(this);
    root = new FrameLayout(this);
    shell.addView(root, new FrameLayout.LayoutParams(-1, -1));
    applySystemBars(dark);
    setContentView(shell);
    WebView.setWebContentsDebuggingEnabled(webDebugOn());
    // 被系统收掉后从最近任务回来，系统会把当初那个 intent 原样再给一遍：不再照它配对、跳对话
    boolean again = saved != null || (getIntent().getFlags() & Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0;
    if (again || !handleIntent(getIntent())) boot();
  }

  @Override protected void onDestroy() {
    if (headset != null) headset.drop();
    bootSeq++;
    main.removeCallbacksAndMessages(null);
    if (updater != null) updater.close();
    pool.shutdown();   // 正在存的文件让它存完
    dropWeb();
    headsetLine.shutdown();
    micLook.shutdown();
    if (Uploads.listener == uploadEvents) Uploads.listener = null;
    if (LocalMedia.listener == localEvents) LocalMedia.listener = null;
    try { ServiceWorkerController.getInstance().setServiceWorkerClient(null); } catch (Throwable ignored) { }
    if (front == this) front = null;
    super.onDestroy();
  }
  private void dropWeb() {
    WebView gone = web;
    web = null;
    if (gone == null) return;
    root.removeAllViews();
    gone.destroy();
  }
  // 网页进程没了（崩了、内存不够被系统收掉）：换个新的重开，不让整个 App 跟着退；刚重开又没了就停下给「重试」
  private long goneAt = 0;
  private boolean reopen = false;
  private void webGone() {
    long now = android.os.SystemClock.elapsedRealtime();
    boolean loop = goneAt > 0 && now - goneAt < 15000;
    goneAt = now;
    bootSeq++;
    hideVideo();
    dropWeb();
    if (loop) showStatus(Saver.t("页面打不开", "The page keeps crashing"), true);
    else if (Notify.visible) boot();
    else reopen = true;
  }

  // 「猫窝测试」（包名带 .test，build-android.sh --staging 打的）只连试用版：WebView 调试默认开，好自动验收
  private boolean webDebugOn() { return prefs.getBoolean("webview_debug", getPackageName().endsWith(".test")); }

  @Override protected void onResume() {
    super.onResume();
    Notify.visible = true;
    UploadService.seen(this); SaveService.seen(this);
    resumed = true;
    watchNetwork();
    // 猫窝回到前台：提词浮窗收起，不盖在猫窝上（页面上再点一下浮出来）；刚去开了浮窗权限的接着浮
    if (pendingPrompter != null && Settings.canDrawOverlays(this)) { String p = pendingPrompter; pendingPrompter = null; startPrompter(p); return; }
    pendingPrompter = null;
    Prompter.hide(this);
    if (unreachable) retryNow();
    else if (showingOffline && cur() != null) boot();
    if (updater != null) updater.onResume();
  }

  // 在不在屏幕上：通知照它决定弹不弹；从系统设置里开关了通知权限回来，设置页跟着变
  @Override protected void onStart() {
    super.onStart();
    front = this;
    drawSaveBar();   // 界面重建过：还在存的接着画
    if (reopen) { reopen = false; boot(); }
    Notify.apply(this);
    Notify.tidy(this, 0);
    tellNotify();
    // 进程被收掉时没传完的接着传
    Uploads.listener = uploadEvents;
    LocalMedia.listener = localEvents;
    pool.execute(() -> { if (Uploads.get(this).busy()) UploadService.start(this, null); });
  }

  // 上传的进度和结果推给页面（连着任务所属那台电脑时）：顶层页和同源的框都收得到 catbox-upload 事件
  private final Uploads.Listener uploadEvents = t -> {
    final String detail = Uploads.view(t).toString(), host = t.host;
    main.post(() -> {
      if (web == null || !host.equals(uploadHost()) || !ours(web.getUrl())) return;
      web.evaluateJavascript("(function(d){function go(w){try{w.dispatchEvent(new w.CustomEvent('catbox-upload',{detail:JSON.parse(d)}))}catch(e){}"
        + "for(var i=0;i<w.frames.length;i++)try{go(w.frames[i])}catch(e){}}go(window)})(" + JSONObject.quote(detail) + ")", null);
    });
  };
  // 本地素材下载的进度和结果推给页面（同源的框都收得到 catbox-local 事件）
  private final LocalMedia.Listener localEvents = e -> {
    final String detail = LocalMedia.view(e).toString(), host = e.host;
    main.post(() -> {
      if (web == null || !host.equals(uploadHost()) || !ours(web.getUrl())) return;
      web.evaluateJavascript("(function(d){function go(w){try{w.dispatchEvent(new w.CustomEvent('catbox-local',{detail:JSON.parse(d)}))}catch(e){}"
        + "for(var i=0;i<w.frames.length;i++)try{go(w.frames[i])}catch(e){}}go(window)})(" + JSONObject.quote(detail) + ")", null);
    });
  };
  // 按 onPause 算离开：onStop 会晚好几秒才来，这中间冒出来的事会被当成看过了
  @Override protected void onPause() {
    Notify.visible = false;
    resumed = false;
    main.removeCallbacks(autoRetry);
    unwatchNetwork();
    Notify.tidy(this, 1500);   // 等页面刚记的「看过了」先送到电脑
    super.onPause();
  }
  private void tellNotify() { if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('catbox-notify'))", null); }
  private void tellUpdate() { if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('catbox-update'))", null); }
  private boolean canAskNotify() {
    return Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
      && (!prefs.getBoolean("asked_notify", false) || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS));
  }
  private void askNotify() {
    prefs.edit().putBoolean("asked_notify", true).apply();
    requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFY);
  }
  // 页面真打开了：记下这个地址给通知用；头一回连上时问一次通知权限（选了始终不通知的不问）
  private void notifyReady(String origin) {
    if (!origin.equals(prefs.getString("notify_origin", "")) || !pin.equals(prefs.getString("notify_pin", "")) || Notify.failing) {
      prefs.edit().putString("notify_origin", origin).putString("notify_pin", pin).apply();
      Notify.apply(this);
    }
    if (canAskNotify() && !prefs.getBoolean("asked_notify", false) && !Notify.OFF.equals(Notify.mode(this))) askNotify();
    openChat(0);
    flushIncomingShare(0);
  }
  // 别的 App 通过系统「分享 → CatBox」送进来的文字/链接/图片/文件：页面就绪后推给前端（前端也会通过 share.takePending 兜底拉取）
  private void flushIncomingShare(final int tries) {
    final JSONObject payload = pendingShare;
    if (payload == null || web == null) return;
    final String js;
    try { js = "typeof window.catboxIncomingShare==='function'&&(window.catboxIncomingShare(" + JSONObject.quote(payload.toString()) + "),true)"; }
    catch (OutOfMemoryError e) { pendingShare = null; Toast.makeText(this, Saver.t("分享的文件太大，没带上", "The shared files are too large to add"), Toast.LENGTH_LONG).show(); return; }
    web.evaluateJavascript(js, v -> {
        if (pendingShare != payload) return;
        if ("true".equals(v)) { pendingShare = null; return; }
        if (tries < 20) main.postDelayed(() -> { if (pendingShare == payload) flushIncomingShare(tries + 1); }, 500);
      });
  }
  private void acceptShareIntent(final Intent intent) {
    final String action = intent.getAction();
    final String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
    final CharSequence csText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
    final String text = csText != null ? csText.toString() : "";
    final ArrayList<Uri> uris = new ArrayList<>();
    if (Intent.ACTION_SEND.equals(action)) {
      Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
      if (u != null) uris.add(u);
    } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
      ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
      if (list != null) uris.addAll(list);
    }
    if ((text == null || text.isEmpty()) && (subject == null || subject.isEmpty()) && uris.isEmpty()) return;
    pool.execute(() -> {
      try {
        JSONObject payload = new JSONObject();
        if (subject != null && !subject.isEmpty()) payload.put("subject", subject);
        if (text != null && !text.isEmpty()) payload.put("text", text);
        JSONArray files = new JSONArray();
        // 整份要在内存里拼成 JSON 交给页面：最多 10 个、单个 25 MB、合计 50 MB；没带上的说清是哪几个
        long maxEach = 25L * 1024 * 1024, room = 50L * 1024 * 1024;
        ArrayList<String> skipped = new ArrayList<>();
        for (int i = 0; i < uris.size(); i++) {
          Uri u = uris.get(i);
          if (u == null) continue;
          // 只收别的 App 经内容提供方给的：file:// 会用猫窝自己的权限去读，别人能借分享把猫窝的私有文件塞进对话框
          if (!"content".equals(u.getScheme())) continue;
          String mime = getContentResolver().getType(u);
          if (mime == null || mime.isEmpty()) mime = "application/octet-stream";
          String name = queryDisplayName(u);
          if (name == null || name.isEmpty()) {
            String ext = android.webkit.MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            name = "shared-" + (i + 1) + (ext != null ? "." + ext : "");
          }
          if (files.length() >= 10) { skipped.add(name); continue; }
          try (InputStream in = getContentResolver().openInputStream(u)) {
            if (in == null) { skipped.add(name); continue; }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            byte[] buf = new byte[64 * 1024];
            long total = 0;
            boolean tooBig = false;
            for (int n; (n = in.read(buf)) > 0; ) {
              total += n;
              if (total > Math.min(maxEach, room)) { tooBig = true; break; }
              bos.write(buf, 0, n);
            }
            if (tooBig || total == 0) { skipped.add(name); continue; }
            JSONObject f = new JSONObject();
            f.put("name", name);
            f.put("mime", mime);
            f.put("size", total);
            f.put("base64", Base64.encodeToString(bos.toByteArray(), Base64.NO_WRAP));
            files.put(f);
            room -= total;
          } catch (Exception | OutOfMemoryError e) { skipped.add(name); }
        }
        payload.put("files", files);
        if (!skipped.isEmpty()) {
          final int n = skipped.size();
          final String names = android.text.TextUtils.join(Saver.t("、", ", "), skipped.subList(0, Math.min(n, 3)));
          main.post(() -> Toast.makeText(this, Saver.t("这几个没带上（太大、太多或读不了）：" + names + (n > 3 ? " 等 " + n + " 个" : ""), "Not added (too large, too many or unreadable): " + names + (n > 3 ? " and " + (n - 3) + " more" : "")), Toast.LENGTH_LONG).show());
        }
        if (files.length() == 0 && text.isEmpty() && (subject == null || subject.isEmpty())) return;
        pendingShare = payload;
        main.post(() -> flushIncomingShare(0));
      } catch (Exception ignored) { }
    });
  }
  private String queryDisplayName(Uri uri) {
    try (Cursor c = getContentResolver().query(uri, new String[] { OpenableColumns.DISPLAY_NAME }, null, null, null)) {
      if (c != null && c.moveToFirst()) {
        int idx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME);
        if (idx >= 0) return c.getString(idx);
      }
    } catch (Exception ignored) { }
    String seg = uri.getLastPathSegment();
    if (seg != null && !seg.isEmpty()) {
      int slash = seg.lastIndexOf('/');
      return slash >= 0 ? seg.substring(slash + 1) : seg;
    }
    return null;
  }
  // 点通知进来的：打开那段对话。页面刚载入时对话列表还没来，隔一会儿再试
  private String pendingChat = null;
  private void openChat(final int tries) {
    if (pendingChat == null || web == null) return;
    final String id = pendingChat;
    web.evaluateJavascript("!!(window.catboxOpenChat&&window.catboxOpenChat(" + JSONObject.quote(id) + "))", v -> {
      if (!id.equals(pendingChat)) return;
      if ("true".equals(v) || tries >= 20) pendingChat = null;
      else main.postDelayed(() -> { if (id.equals(pendingChat)) openChat(tries + 1); }, 500);
    });
  }

  @Override protected void onNewIntent(Intent intent) {
    super.onNewIntent(intent);
    setIntent(intent);
    if (!handleIntent(intent)) openChat(0);
  }

  private void applySystemBars(boolean isDark) {
    dark = isDark;
    int bg = isDark ? Color.parseColor("#16171C") : Color.WHITE;
    Window w = getWindow();
    if (Build.VERSION.SDK_INT >= 28) {
      WindowManager.LayoutParams lp = w.getAttributes();
      int wantCutout = full ? WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES : WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_DEFAULT;
      if (lp.layoutInDisplayCutoutMode != wantCutout) {
        lp.layoutInDisplayCutoutMode = wantCutout;
        w.setAttributes(lp);
      }
    }
    w.setStatusBarColor(bg);
    w.setNavigationBarColor(bg);
    w.getDecorView().setSystemUiVisibility(full ? FULL_FLAGS : isDark ? 0 : (View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR));
    if (root != null) root.setBackgroundColor(full ? Color.BLACK : bg);
    styleSaveBar();
  }

  // 手机平时锁定竖屏，平板（smallestScreenWidthDp >= 600）不锁方向；全屏时按重力自由转向
  private int defaultOrientation() {
    return getResources().getConfiguration().smallestScreenWidthDp >= 600
      ? ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
      : ActivityInfo.SCREEN_ORIENTATION_PORTRAIT;
  }

  // 页面全屏：状态栏、导航栏藏起来（从边上划出来一会儿又藏回去），内容铺进挖孔区（要带 LAYOUT_* 才铺得进去），转向跟着重力走、不看系统的方向锁；退出全屏还原
  private static final int FULL_FLAGS = View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
      | View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
  private void setFull(boolean on) {
    full = on;
    setRequestedOrientation(on ? ActivityInfo.SCREEN_ORIENTATION_FULL_SENSOR : defaultOrientation());
    applySystemBars(dark);
    // 退出后窗口自己让开系统栏，网页收不到新的安全区、还按全屏时的留白：明确告诉它归零
    if (!on && web != null) web.post(() -> { if (!full && web != null) web.dispatchApplyWindowInsets(new android.view.WindowInsets.Builder().build()); });
  }

  @Override public void onConfigurationChanged(Configuration newConfig) {
    super.onConfigurationChanged(newConfig);
    if (!full) setRequestedOrientation(defaultOrientation());
    boolean now = wantDark(newConfig);
    if (now != dark) applySystemBars(now);
  }

  // 网页里选过的深浅色（ui.setTheme 记下的）；跟随系统、没选过的照系统
  private boolean wantDark(Configuration c) {
    return Look.dark(prefs.getString(Look.MODE, ""), (c.uiMode & Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES);
  }

  private void rememberLook(String mode, String lang) {
    if (Look.knownLang(lang) && !lang.equals(Look.lang)) { Look.lang = lang; prefs.edit().putString(Look.LANG, lang).apply(); }
    if (!Look.knownMode(mode) || mode.equals(prefs.getString(Look.MODE, ""))) return;
    prefs.edit().putString(Look.MODE, mode).apply();
    // 也告诉系统（它自己记着）：App 还没起来时系统先画的那一屏跟着换
    if (Build.VERSION.SDK_INT >= 31) try {
      getSystemService(UiModeManager.class).setApplicationNightMode("dark".equals(mode) ? UiModeManager.MODE_NIGHT_YES : "light".equals(mode) ? UiModeManager.MODE_NIGHT_NO : UiModeManager.MODE_NIGHT_AUTO);
    } catch (RuntimeException ignored) { /* 系统不让：只是那一屏照系统的 */ }
  }

  @Override public void onWindowFocusChanged(boolean hasFocus) {
    super.onWindowFocusChanged(hasFocus);
    if (hasFocus && full) applySystemBars(dark);
  }

  // 只认本机地址：按解析出来的主机判断，不看前缀（http://127.0.0.1:1@别处/ 的主机是别处）
  static boolean isLocalUrl(String s) {
    if (s == null) return false;
    try {
      java.net.URI u = new java.net.URI(s);
      String h = u.getHost();
      return "http".equals(u.getScheme()) && u.getRawUserInfo() == null && u.getPort() > 0 && ("127.0.0.1".equals(h) || "localhost".equals(h));
    } catch (Exception e) { return false; }
  }

  private boolean handleIntent(Intent intent) {
    if (intent == null) return false;
    String action = intent.getAction();
    if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
      acceptShareIntent(intent);
      return false; // 照常走启动/切前台，页面就绪后自动送达分享内容
    }
    String chat = intent.getStringExtra("open");
    if (chat != null) { pendingChat = chat; intent.removeExtra("open"); }
    // 配对和本机地址只认 .Pair 入口来的（AndroidManifest.xml）
    if (intent.getComponent() == null || !intent.getComponent().getClassName().endsWith(".Pair")) return false;
    String direct = intent.getStringExtra("direct");
    if (isLocalUrl(direct)) {
      pin = "";
      showingOffline = false;
      openWeb(direct);
      return true;
    }
    final String links = intent.getStringExtra("links");
    final String gotPin = intent.getStringExtra("pin");
    final String name = intent.getStringExtra("name");
    if (links == null || gotPin == null || !gotPin.matches("[0-9a-fA-F]{64}") || parseLinks(links).isEmpty()) return false;
    final String normPin = gotPin.toLowerCase();
    JSONObject had = host(normPin);
    // 已经在连这台、地址也没变：照常开（顺手记下名字）
    if (had != null && had.optString("links").equals(links) && normPin.equals(prefs.getString("current", ""))) {
      if (name != null && !name.trim().isEmpty() && !name.trim().equals(had.optString("name"))) { put(had, "name", name.trim()); putHost(had); }
      return false;
    }
    // 新电脑加进来、配过的电脑换了地址就更新，都切到这台；原来配过的别的电脑留着，能随时换回去。
    // 同一台电脑更新 App 时已有配对凭据就保留 paired，不退回整屏连接页
    boolean keepPaired = had != null && had.optBoolean("paired", false) && hasAnyDevToken(links);
    savePair(links, normPin, keepPaired, name);
    activeUrl = "";
    boot();
    return true;
  }

  private boolean hasAnyDevToken(String links) {
    for (String l : parseLinks(links)) if (!devToken(originOf(l)).isEmpty()) return true;
    return false;
  }

  // 这台手机配过的几台电脑（多对多：一台电脑能配几台手机，一台手机也能配几台电脑）：每台各记配对地址 links、证书指纹 pin（也当编号）、
  // 配没配好 paired、存好离线版的地址 offline、名字 name；current 是现在连的那台的指纹
  private JSONArray hosts() {
    try { return new JSONArray(prefs.getString("hosts", "[]")); } catch (Exception e) { return new JSONArray(); }
  }
  private void saveHosts(JSONArray a) { prefs.edit().putString("hosts", a.toString()).apply(); }
  private static void put(JSONObject o, String k, Object v) { try { o.put(k, v); } catch (Exception ignored) { } }
  private JSONObject host(String id) {
    JSONArray a = hosts();
    for (int i = 0; i < a.length(); i++) { JSONObject h = a.optJSONObject(i); if (h != null && h.optString("pin").equals(id)) return h; }
    return null;
  }
  // 换到哪台：都走这里，通知跟着换（那台的提醒收掉，不混着记）；同步刷新 pin 避免切电脑窗口期错位
  private void setCurrent(String id) {
    boolean moved = !id.equals(prefs.getString("current", ""));
    pin = id == null ? "" : id;
    prefs.edit().putString("current", pin).apply();
    if (moved) Notify.hostChanged(this);
  }
  private JSONObject cur() { return host(prefs.getString("current", "")); }
  private void putHost(JSONObject h) {
    JSONArray a = hosts(), out = new JSONArray();
    boolean done = false;
    for (int i = 0; i < a.length(); i++) {
      JSONObject x = a.optJSONObject(i);
      if (x == null) continue;
      if (x.optString("pin").equals(h.optString("pin"))) { out.put(h); done = true; } else out.put(x);
    }
    if (!done) out.put(h);
    saveHosts(out);
  }
  private String fullId(String id) {
    if (id == null || !id.matches("[0-9a-f]{12}")) return "";
    JSONArray a = hosts();
    for (int i = 0; i < a.length(); i++) { JSONObject h = a.optJSONObject(i); if (h != null && h.optString("pin").startsWith(id)) return h.optString("pin"); }
    return "";
  }
  private String curStr(String k) { JSONObject h = cur(); return h == null ? "" : h.optString(k, ""); }
  private boolean curPaired() { JSONObject h = cur(); return h != null && h.optBoolean("paired", false); }
  private void setCur(String k, Object v) { JSONObject h = cur(); if (h == null) return; put(h, k, v); putHost(h); }
  private static String nameOf(JSONObject h) {
    String n = h.optString("name", "").trim();
    if (!n.isEmpty()) return n;
    List<String> l = parseLinks(h.optString("links"));
    if (l.isEmpty()) return "CatBox";
    String host = Uri.parse(l.get(0)).getHost();
    return host.matches("[0-9.]+") ? host : host.split("\\.")[0];
  }
  private String curName() { JSONObject h = cur(); return h == null ? "CatBox" : nameOf(h); }

  // 旧版只记一台电脑（links / pin / paired / offline 四个键）：第一次打开搬成一台
  private void migrate() {
    if (prefs.contains("hosts")) return;
    String links = prefs.getString("links", ""), p = prefs.getString("pin", "");
    JSONArray a = new JSONArray();
    if (!parseLinks(links).isEmpty() && p.matches("[0-9a-f]{64}")) {
      JSONObject h = new JSONObject();
      put(h, "pin", p); put(h, "links", links); put(h, "paired", prefs.getBoolean("paired", false)); put(h, "offline", prefs.getString("offline", ""));
      a.put(h);
    }
    prefs.edit().putString("hosts", a.toString()).putString("current", a.length() > 0 ? p : "").remove("links").remove("pin").remove("paired").remove("offline").apply();
  }

  private void savePair(String links, String normPin, boolean keepPaired, String name) {
    JSONObject h = host(normPin);
    if (h == null) h = new JSONObject();
    put(h, "pin", normPin); put(h, "links", links); put(h, "paired", keepPaired);
    if (name != null && !name.trim().isEmpty()) put(h, "name", name.trim());
    putHost(h);
    setCurrent(normPin);
  }

  // 换电脑：列出配过的几台（现在这台打勾），加一台、移除一台
  private void chooseHost() {
    final JSONArray a = hosts();
    final String now = prefs.getString("current", "");
    final List<String> ids = new ArrayList<>(), names = new ArrayList<>(), labels = new ArrayList<>();
    for (int i = 0; i < a.length(); i++) {
      JSONObject h = a.optJSONObject(i);
      if (h == null) continue;
      ids.add(h.optString("pin"));
      names.add(nameOf(h));
      labels.add((h.optString("pin").equals(now) ? "✓  " : "     ") + nameOf(h));
    }
    final int n = ids.size();
    labels.add(Saver.t("添加电脑", "Add a computer"));
    if (n > 0) labels.add(Saver.t("移除电脑", "Remove a computer"));
    new AlertDialog.Builder(this).setTitle(Saver.t("连哪台电脑", "Connect to")).setItems(labels.toArray(new String[0]), (d, w) -> {
      if (w < n) {
        if (ids.get(w).equals(now) && !showingOffline) return;
        setCurrent(ids.get(w));
        activeUrl = "";
        boot();
      } else if (w == n) showSetup();
      else removeHost(ids, names);
    }).setNegativeButton(Saver.t("取消", "Cancel"), null).show();
  }

  private void removeHost(final List<String> ids, final List<String> names) {
    new AlertDialog.Builder(this).setTitle(Saver.t("移除哪台电脑", "Remove which computer")).setItems(names.toArray(new String[0]), (d, w) ->
      new AlertDialog.Builder(this).setMessage((outbox().count(ids.get(w)) > 0 ? Saver.t("手机上还有没交给它的稿子或消息，移除就没了。", "This phone still has scripts or messages it hasn't received; they will be lost. ") : "")
        + Saver.t("移除「" + names.get(w) + "」？手机上不再记它，以后要连得重新配对。", "Remove \"" + names.get(w) + "\"? You'll need to pair again to connect."))
        .setPositiveButton(Saver.t("移除", "Remove"), (d2, x) -> dropHost(ids.get(w))).setNegativeButton(Saver.t("取消", "Cancel"), null).show()
    ).setNegativeButton(Saver.t("取消", "Cancel"), null).show();
  }

  private Outbox outbox;
  private synchronized Outbox outbox() { if (outbox == null) outbox = new Outbox(getFilesDir()); return outbox; }

  private void dropHost(String id) {
    outbox().drop(id);
    Uploads.get(this).dropHost(id);
    LocalMedia.get(this).dropHost(id);
    JSONObject h = host(id);
    if (h != null) for (String l : parseLinks(h.optString("links"))) CookieManager.getInstance().setCookie(originOf(l), "catbox_dev=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict");
    CookieManager.getInstance().flush();
    JSONArray a = hosts(), out = new JSONArray();
    for (int i = 0; i < a.length(); i++) { JSONObject x = a.optJSONObject(i); if (x != null && !x.optString("pin").equals(id)) out.put(x); }
    saveHosts(out);
    if (!id.equals(prefs.getString("current", ""))) return;
    setCurrent(out.length() > 0 ? out.optJSONObject(0).optString("pin") : "");
    activeUrl = "";
    boot();
  }

  static List<String> parseLinks(String text) {
    List<String> out = new ArrayList<>();
    for (String s : (text == null ? "" : text).split("[,\\s]+")) {
      if (s.matches("https://[A-Za-z0-9.\\-]+:\\d{2,5}/p/[0-9a-f]{18}")) out.add(s);
    }
    return out;
  }

  // 配对凭据（Cookie catbox_dev）只认配对时用的那个地址；同一台电脑的几个地址（Tailscale 名字 / IP、局域网 IP、.local）共用一份，
  // 不然在 Wi-Fi 下用局域网地址配的对，断了 Wi-Fi 改走 Tailscale 就成了「没配对」
  private static final Pattern DEV = Pattern.compile("(?:^|;\\s*)catbox_dev=([0-9a-f]+)");

  static String originOf(String url) {
    Uri u = Uri.parse(url);
    return "https://" + u.getHost() + ":" + u.getPort() + "/";
  }

  private List<String> pairOrigins() {
    List<String> out = new ArrayList<>();
    for (String l : parseLinks(curStr("links"))) out.add(originOf(l));
    return out;
  }

  // 是不是配过的那台电脑的地址（或正连着的本机地址）：钥匙、配对凭据、通知都只给它，别的网站一律不算
  private boolean ours(String url) {
    if (url == null || url.isEmpty()) return false;
    if (isLocalUrl(url)) return activeUrl != null && sameSite(Uri.parse(url), Uri.parse(activeUrl));
    return url.startsWith("https://") && pairOrigins().contains(originOf(url));
  }

  private static String devToken(String origin) {
    String c = CookieManager.getInstance().getCookie(origin);
    if (c == null) return "";
    Matcher m = DEV.matcher(c);
    return m.find() ? m.group(1) : "";
  }

  private static void putDevToken(String origin, String token) {
    CookieManager.getInstance().setCookie(origin, "catbox_dev=" + token + "; Path=/; Max-Age=31536000; HttpOnly; Secure; SameSite=Strict");
  }

  // 这个地址刚确认能用：把它的凭据抄给其它地址
  private void spreadDev(String from) {
    if (!ours(from)) return;
    String token = devToken(from);
    if (token.isEmpty()) return;
    for (String o : pairOrigins()) if (!o.equals(from) && !token.equals(devToken(o))) putDevToken(o, token);
    CookieManager.getInstance().flush();
  }

  // 这个地址没凭据（或凭据不认）：从别的地址借一份不一样的；借到了回 true
  private boolean borrowDev(String to) {
    if (!ours(to)) return false;
    String mine = devToken(to);
    for (String o : pairOrigins()) {
      String t = devToken(o);
      if (!t.isEmpty() && !t.equals(mine)) { putDevToken(to, t); CookieManager.getInstance().flush(); return true; }
    }
    return false;
  }

  private void boot() {
    bootExcluding("");
  }

  private void bootExcluding(final String skipHost) {
    String links = curStr("links");
    pin = curStr("pin");
    List<String> all = parseLinks(links);
    // 只连过本机地址的（试用版经 adb reverse）：接着开上次那个
    String local = prefs.getString("notify_origin", "");
    if (all.isEmpty() && isLocalUrl(local)) { openWeb(local); return; }
    if (all.isEmpty() || !pin.matches("[0-9a-f]{64}")) { showSetup(); return; }
    List<String> list = new ArrayList<>();
    for (String l : all) {
      String h = Uri.parse(l).getHost();
      if (skipHost.isEmpty() || !skipHost.equals(h)) list.add(l);
    }
    // 刚断的那个地址也接着试（排在最后）：Tailscale 断几秒又会回来，不能就此只剩局域网地址
    if (!skipHost.isEmpty()) for (String l : all) if (!list.contains(l)) list.add(l);
    if (list.isEmpty()) list = all;
    final int seq = ++bootSeq;
    showingOffline = false;
    bootProbing = true;
    final boolean paired = curPaired();
    // 存过离线版的：先把存着的那份打开给人看（?boot=1：离线缓存 0ms 直接返回存货），后台接着试连；连电脑的事在右上角和浮层显示，不再整屏「正在连电脑」。
    // 换地址重试（skipHost）时不走这条
    final String kept = paired && skipHost.isEmpty() ? curStr("offline") : "";
    final String keptHost = kept.isEmpty() ? "" : Uri.parse(kept).getHost();
    if (!kept.isEmpty()) { offlineTry = true; openWeb(kept + "?boot=1"); }
    else showStatus(Saver.t("正在连「" + curName() + "」…", "Connecting to " + curName() + "…"), false);
    // 几个地址一起试，但按配对时的先后挑（Tailscale 排最前）：在家走 Tailscale 也是直连，切到流量时地址不变、不会断。
    // 若排后面的地址（如局域网 IP）已经通了，排前面的最多再等 1 秒就切过去，不干等满 3.5 秒
    final List<String> order = list;
    final int[] state = new int[order.size()]; // 0 在试，1 通，2 不通
    final AtomicBoolean picked = new AtomicBoolean(false);
    final AtomicBoolean graceArmed = new AtomicBoolean(false);
    final Runnable pickAnyConnected = () -> {
      int hit = -1;
      synchronized (state) {
        if (picked.get()) return;
        for (int k = 0; k < state.length; k++) if (state[k] == 1) { hit = k; break; }
        if (hit < 0) return;
        picked.set(true);
      }
      Uri bu = Uri.parse(order.get(hit));
      final String url = paired ? ("https://" + bu.getHost() + ":" + bu.getPort() + "/") : order.get(hit);
      main.post(() -> {
        if (seq != bootSeq) return;
        bootProbing = false;
        if (bu.getHost().equals(keptHost) && web != null && web.getParent() == root && web.getVisibility() == View.VISIBLE) return;
        if (paired && devToken(url).isEmpty()) borrowDev(url);
        openWeb(url);
      });
    };
    for (int i = 0; i < order.size(); i++) {
      final int idx = i;
      final String link = order.get(i);
      pool.execute(() -> {
        Uri u = Uri.parse(link);
        boolean ok = false;
        try (Socket sk = new Socket()) {
          sk.connect(new InetSocketAddress(u.getHost(), u.getPort()), 3500);
          ok = true;
        } catch (Exception ignored) { }
        synchronized (state) {
          state[idx] = ok ? 1 : 2;
          if (picked.get()) return;
          int best = -1;
          boolean pending = false;
          for (int k = 0; k < state.length; k++) {
            if (state[k] == 0) { pending = true; break; }
            if (state[k] == 1) { best = k; break; }
          }
          if (best >= 0) {
            picked.set(true);
            Uri bu = Uri.parse(order.get(best));
            final String url = paired ? ("https://" + bu.getHost() + ":" + bu.getPort() + "/") : order.get(best);
            main.post(() -> {
              if (seq != bootSeq) return;
              bootProbing = false;
              // 存着的那份就是这个地址且已正常显示：离线缓存自己会连上电脑，不用再开一遍
              if (bu.getHost().equals(keptHost) && web != null && web.getParent() == root && web.getVisibility() == View.VISIBLE) return;
              if (paired && devToken(url).isEmpty()) borrowDev(url);
              openWeb(url);
            });
          } else if (ok && pending && graceArmed.compareAndSet(false, true)) {
            main.postDelayed(() -> { if (seq == bootSeq) pickAnyConnected.run(); }, 1000);
          } else if (!pending) {
            picked.set(true);
            main.post(() -> {
              if (seq != bootSeq) return;
              bootProbing = false;
              if (!kept.isEmpty() && web != null && web.getParent() == root && web.getVisibility() == View.VISIBLE) return;   // 已经正常显示着存着的那份，浮层标离线
              if (kept.isEmpty()) {
                String off = curStr("offline");
                if (!off.isEmpty()) { offlineTry = true; openWeb(off + "?boot=1"); return; }
              }
              showUnreachable();
            });
          }
        }
      });
    }
  }

  private GradientDrawable roundBg(int fill, float radiusDp, int stroke) {
    GradientDrawable g = new GradientDrawable();
    g.setColor(fill);
    g.setCornerRadius(dp(radiusDp));
    if (stroke != 0) g.setStroke(Math.max(1, dp(1)), stroke);
    return g;
  }

  private TextView makeBtn(String label, boolean primary) {
    TextView b = new TextView(this);
    b.setText(label);
    b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
    b.setGravity(Gravity.CENTER);
    b.setMinHeight(dp(48));
    b.setPadding(dp(24), dp(12), dp(24), dp(12));
    int honey = Color.parseColor("#F5B92E");
    int honeyInk = Color.parseColor("#2B1F00");
    int ink = dark ? Color.parseColor("#ECEEF3") : Color.parseColor("#14151A");
    int line = dark ? Color.parseColor("#2A2C35") : Color.parseColor("#E7E8EC");
    int fill = primary ? honey : (dark ? Color.parseColor("#22242C") : Color.parseColor("#F4F5F7"));
    b.setTextColor(primary ? honeyInk : ink);
    b.setTypeface(Typeface.DEFAULT, primary ? Typeface.BOLD : Typeface.NORMAL);
    GradientDrawable bg = roundBg(fill, 14, primary ? 0 : line);
    GradientDrawable mask = roundBg(Color.BLACK, 14, 0);
    b.setBackground(new RippleDrawable(ColorStateList.valueOf(dark ? 0x33FFFFFF : 0x22000000), bg, mask));
    b.setClickable(true);
    b.setFocusable(true);
    return b;
  }

  private void watchNetwork() {
    if (netWatch != null) return;
    ConnectivityManager cm = getSystemService(ConnectivityManager.class);
    if (cm == null) return;
    netWatch = new ConnectivityManager.NetworkCallback() {
      @Override public void onAvailable(android.net.Network n) { main.post(() -> { if (unreachable) retryNow(); }); }
    };
    try { cm.registerDefaultNetworkCallback(netWatch); } catch (Exception e) { netWatch = null; }
  }
  private void unwatchNetwork() {
    ConnectivityManager cm = getSystemService(ConnectivityManager.class);
    if (cm != null && netWatch != null) try { cm.unregisterNetworkCallback(netWatch); } catch (Exception ignored) { }
    netWatch = null;
  }

  private void showUnreachable() {
    showingOffline = true;
    showStatus(Saver.t("连不上「" + curName() + "」", "Can't reach " + curName()), true);
    unreachable = true;
    scheduleRetry();
  }
  private void stopRetry() {
    unreachable = false;
    main.removeCallbacks(autoRetry);
  }
  private void scheduleRetry() {
    main.removeCallbacks(autoRetry);
    if (resumed) main.postDelayed(autoRetry, RETRY_MS[Math.min(retryStep++, RETRY_MS.length - 1)]);
  }
  private void retryNow() {
    retryStep = 0;
    main.removeCallbacks(autoRetry);
    probeUnreachable();
  }
  // 按先后试配对的几个地址，回第一个端口通的
  private String firstReachable(List<String> all) {
    for (String l : all) {
      Uri u = Uri.parse(l);
      try (Socket sk = new Socket()) { sk.connect(new InetSocketAddress(u.getHost(), u.getPort()), 3500); return l; }
      catch (Exception ignored) { }
    }
    return null;
  }
  private void probeUnreachable() {
    if (!unreachable || probing || !resumed) return;
    probing = true;
    final int seq = bootSeq;
    final List<String> paired = parseLinks(curStr("links"));
    final String direct = paired.isEmpty() && isLocalUrl(activeUrl) ? activeUrl : "";
    final List<String> all = direct.isEmpty() ? paired : Collections.singletonList(direct);
    pool.execute(() -> {
      final String hit = firstReachable(all);
      main.post(() -> {
        probing = false;
        if (!unreachable || seq != bootSeq) return;
        if (hit == null) scheduleRetry();
        else if (!direct.isEmpty()) openWeb(direct);
        else boot();
      });
    });
  }

  private void showStatus(String msg, boolean retry) {
    stopRetry();
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER);
    int pad = dp(32);
    box.setPadding(pad, pad, pad, pad);

    ImageView logo = new ImageView(this);
    logo.setImageResource(R.mipmap.ic_launcher);
    LinearLayout.LayoutParams iconLp = new LinearLayout.LayoutParams(dp(56), dp(56));
    iconLp.bottomMargin = dp(18);
    box.addView(logo, iconLp);

    TextView tv = new TextView(this);
    tv.setText(msg);
    tv.setGravity(Gravity.CENTER);
    tv.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
    tv.setTextColor(dark ? Color.parseColor("#9A9CAB") : Color.parseColor("#7B7F8C"));
    box.addView(tv, new LinearLayout.LayoutParams(-1, -2));

    if (retry) {
      TextView b = makeBtn(Saver.t("重试", "Try again"), true);
      b.setOnClickListener(v -> { retryStep = 0; boot(); });
      LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, dp(50));
      lp.topMargin = dp(24);
      box.addView(b, lp);

      TextView reset = makeBtn(Saver.t("换电脑", "Switch computer"), false);
      reset.setOnClickListener(v -> chooseHost());
      LinearLayout.LayoutParams lp2 = new LinearLayout.LayoutParams(-1, dp(48));
      lp2.topMargin = dp(10);
      box.addView(reset, lp2);
    }
    hideVideo();
    root.removeAllViews();
    root.addView(box, new FrameLayout.LayoutParams(-1, -1));
  }

  private void showSetup() {
    stopRetry();
    showingOffline = false;
    LinearLayout box = new LinearLayout(this);
    box.setOrientation(LinearLayout.VERTICAL);
    box.setGravity(Gravity.CENTER_VERTICAL);
    int pad = dp(28);
    box.setPadding(pad, pad, pad, pad);

    LinearLayout top = new LinearLayout(this);
    top.setOrientation(LinearLayout.HORIZONTAL);
    top.setGravity(Gravity.CENTER_VERTICAL);
    ImageView logo = new ImageView(this);
    logo.setImageResource(R.mipmap.ic_launcher);
    LinearLayout.LayoutParams ilp = new LinearLayout.LayoutParams(dp(40), dp(40));
    ilp.rightMargin = dp(12);
    top.addView(logo, ilp);
    TextView head = new TextView(this);
    head.setText(cur() == null ? Saver.t("连接 CatBox 电脑", "Connect to your CatBox computer") : Saver.t("添加电脑", "Add a computer"));
    head.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
    head.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
    head.setTextColor(dark ? Color.parseColor("#ECEEF3") : Color.parseColor("#14151A"));
    top.addView(head);
    box.addView(top);

    final EditText in = new EditText(this);
    in.setHint(Saver.t("贴入电脑「手机和别的电脑」里的地址和指纹", "Paste the address and fingerprint shown on your computer"));
    in.setTextColor(dark ? Color.parseColor("#ECEEF3") : Color.parseColor("#14151A"));
    in.setHintTextColor(dark ? Color.parseColor("#9A9CAB") : Color.parseColor("#7B7F8C"));
    in.setMinLines(3);
    in.setPadding(dp(14), dp(12), dp(14), dp(12));
    int wash = dark ? Color.parseColor("#22242C") : Color.parseColor("#F4F5F7");
    int line = dark ? Color.parseColor("#2A2C35") : Color.parseColor("#E7E8EC");
    in.setBackground(roundBg(wash, 14, line));
    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(-1, -2);
    lp.topMargin = dp(20);
    box.addView(in, lp);

    TextView go = makeBtn(Saver.t("连接", "Connect"), true);
    LinearLayout.LayoutParams lp2 = new LinearLayout.LayoutParams(-1, dp(50));
    lp2.topMargin = dp(16);
    box.addView(go, lp2);
    go.setOnClickListener(v -> {
      String text = in.getText().toString();
      List<String> links = parseLinks(text);
      Matcher m = Pattern.compile("\\b[0-9a-fA-F]{64}\\b").matcher(text);
      if (links.isEmpty() || !m.find()) { in.setError(Saver.t("要有配对地址和 64 位指纹", "Needs a pairing address and a 64-character fingerprint")); return; }
      savePair(String.join(",", links), m.group().toLowerCase(), false, null);
      activeUrl = "";
      boot();
    });
    // 已经配过电脑：加电脑加到一半可以回去
    if (cur() != null) {
      TextView back = makeBtn(Saver.t("取消", "Cancel"), false);
      back.setOnClickListener(v -> boot());
      LinearLayout.LayoutParams lp3 = new LinearLayout.LayoutParams(-1, dp(48));
      lp3.topMargin = dp(10);
      box.addView(back, lp3);
    }
    hideVideo();
    root.removeAllViews();
    root.addView(box, new FrameLayout.LayoutParams(-1, -1));
  }

  // JS 桥会注入到 WebView 里每一层框（包括别的网站嵌进来的框）：能动配对、换电脑、开调试的方法要带这把钥匙。
  // 钥匙每次启动随机生成，只在主页面确实是配过的电脑时放进主页面（window.__catboxKey）；跨源的框读不到它
  private final String bridgeKey = randomKey();
  private static String randomKey() {
    byte[] b = new byte[16];
    new java.security.SecureRandom().nextBytes(b);
    StringBuilder sb = new StringBuilder();
    for (byte x : b) sb.append(String.format("%02x", x));
    return sb.toString();
  }
  private boolean keyOk(String k) {
    return k != null && MessageDigest.isEqual(k.getBytes(), bridgeKey.getBytes());
  }
  // 同一台电脑的页面：协议、主机、端口都对得上；http 只认本机回环（模拟器、试用版经 adb reverse）
  // 存到手机（Saver）：在后台取、存完提示一句；配过对的那台电脑才带凭据、认指纹
  // 内嵌浏览器的命中检测认出是图片就给图片地址，认不出给 null
  private static String hitImage(WebView web) {
    WebView.HitTestResult hit = web.getHitTestResult();
    int type = hit == null ? 0 : hit.getType();
    if (type != WebView.HitTestResult.IMAGE_TYPE && type != WebView.HitTestResult.SRC_IMAGE_ANCHOR_TYPE) return null;
    String src = hit.getExtra();
    return src != null && (src.startsWith("http") || src.startsWith("data:image/")) ? src : null;
  }
  // 一次长按只问一句：两条路都认出来时不弹两个
  private long offeredAt = 0;
  private void offerSave(final String src) {
    long now = android.os.SystemClock.uptimeMillis();
    if (now - offeredAt < 1500) return;
    offeredAt = now;
    new android.app.AlertDialog.Builder(this)
      .setItems(new String[] { Saver.t("保存图片", "Save image") }, (d, which) -> saveToPhone(src, "", ""))
      .show();
  }
  // 按手指位置（CSS 像素）在页面里找图：从最上层往下看，进同源的框接着找（跨源的框进不去就算没有）；
  // <img> 给它的地址，<canvas> 给画面，最上面那层自己带背景图的给背景图；页面和 body 的背景不算
  static final String PICK_IMAGE_JS = "(function(x,y){function f(doc,x,y){var els=doc.elementsFromPoint(x,y);for(var i=0;i<els.length;i++){var e=els[i],t=e.tagName;"
    + "if(t==='IFRAME'||t==='FRAME'){try{var d=e.contentDocument,r=e.getBoundingClientRect();if(d)return f(d,x-r.left-e.clientLeft,y-r.top-e.clientTop);}catch(_){}return '';}"
    + "if(t==='IMG'&&(e.currentSrc||e.src))return e.currentSrc||e.src;"
    + "if(t==='CANVAS'){try{return e.toDataURL('image/png');}catch(_){return '';}}"
    + "if(i===0&&t!=='HTML'&&t!=='BODY'){var m=/url\\([\"']?([^\"')]+)/.exec(doc.defaultView.getComputedStyle(e).backgroundImage||'');if(m)try{return new URL(m[1],doc.baseURI).href;}catch(_){}}}return '';}"
    + "try{return f(document,x,y);}catch(_){return '';}})";

  // 页面要自己显示进度的地址 → 过了什么时候不算；负的是还没开始就取消了，这之前来的不存
  private final java.util.concurrent.ConcurrentHashMap<String, Long> saveHere = new java.util.concurrent.ConcurrentHashMap<>();

  private void ensureSaveBar() {
    if (saveBar != null || shell == null) return;
    LinearLayout bar = new LinearLayout(this);
    bar.setOrientation(LinearLayout.VERTICAL);
    bar.setPadding(dp(14), dp(2), dp(4), dp(10));
    bar.setElevation(dp(4));
    bar.setClickable(false);
    bar.setFocusable(false);
    bar.setVisibility(View.GONE);

    TextView label = new TextView(this);
    label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
    label.setSingleLine(true);
    label.setEllipsize(TextUtils.TruncateAt.END);
    LinearLayout line = new LinearLayout(this);
    line.setGravity(Gravity.CENTER_VERTICAL);
    line.addView(label, new LinearLayout.LayoutParams(0, -2, 1f));
    TextView stop = new TextView(this);
    stop.setText(Saver.t("取消", "Cancel"));
    stop.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
    stop.setGravity(Gravity.CENTER);
    stop.setMinWidth(dp(56));
    stop.setMinHeight(dp(40));
    stop.setOnClickListener(v -> { final SaveService.Task t = shownSave(); if (t == null) return; v.setEnabled(false); saveLabel.setText(Saver.t("正在停下…", "Stopping…")); pool.execute(t.stop::now); });
    line.addView(stop, new LinearLayout.LayoutParams(-2, -2));
    bar.addView(line, new LinearLayout.LayoutParams(-1, -2));

    ProgressBar pb = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
    pb.setMax(100);
    pb.setIndeterminate(true);
    LinearLayout.LayoutParams plp = new LinearLayout.LayoutParams(-1, dp(5));
    plp.rightMargin = dp(10);
    bar.addView(pb, plp);

    FrameLayout.LayoutParams lp = new FrameLayout.LayoutParams(-1, -2, Gravity.TOP);
    lp.leftMargin = dp(12);
    lp.rightMargin = dp(12);
    lp.topMargin = dp(8) + saveInsetTop;
    bar.setOnApplyWindowInsetsListener((v, insets) -> {
      int top = insets.getSystemWindowInsetTop();
      if (Build.VERSION.SDK_INT >= 28 && insets.getDisplayCutout() != null) {
        top = Math.max(top, insets.getDisplayCutout().getSafeInsetTop());
      }
      if (top != saveInsetTop) {
        saveInsetTop = top;
        FrameLayout.LayoutParams curLp = (FrameLayout.LayoutParams) v.getLayoutParams();
        if (curLp != null) {
          curLp.topMargin = dp(8) + saveInsetTop;
          v.setLayoutParams(curLp);
        }
      }
      return insets;
    });
    saveBar = bar;
    saveLabel = label;
    saveStop = stop;
    saveProgress = pb;
    styleSaveBar();
    shell.addView(bar, lp);
    bar.requestApplyInsets();
  }

  private void styleSaveBar() {
    if (saveBar == null) return;
    int fill = dark ? Color.parseColor("#F222242C") : Color.parseColor("#F8FFFFFF");
    int line = dark ? Color.parseColor("#2A2C35") : Color.parseColor("#E7E8EC");
    int ink = dark ? Color.parseColor("#ECEEF3") : Color.parseColor("#14151A");
    int track = dark ? Color.parseColor("#2E313D") : Color.parseColor("#E7E8EC");
    int honey = Color.parseColor("#F5B92E");
    saveBar.setBackground(roundBg(fill, 12, line));
    saveLabel.setTextColor(ink);
    saveStop.setTextColor(ink);
    saveProgress.setProgressTintList(ColorStateList.valueOf(honey));
    saveProgress.setIndeterminateTintList(ColorStateList.valueOf(honey));
    saveProgress.setProgressBackgroundTintList(ColorStateList.valueOf(track));
  }

  // 条上现在画的那一份：App 自己显示的里面最后开始的
  private SaveService.Task shownSave() {
    SaveService.Task last = null;
    for (SaveService.Task t : SaveService.all()) if (!t.here) last = t;
    return last;
  }
  private void drawSaveBar() {
    final SaveService.Task t = shownSave();
    if (t == null) { if (saveBar != null) saveBar.setVisibility(View.GONE); return; }
    ensureSaveBar();
    if (saveBar == null) return;
    final boolean stopping = t.stop.asked();
    saveStop.setEnabled(!stopping);
    saveStop.setAlpha(stopping ? .45f : 1f);
    saveLabel.setText(stopping ? Saver.t("正在停下…", "Stopping…") : t.done < 0 ? Saver.t("正在存到手机…", "Saving to phone…") : Saver.formatProgress(t.done, t.total));
    final boolean known = t.done >= 0 && t.total > 0;
    saveProgress.setIndeterminate(!known);
    if (known) saveProgress.setProgress(t.done >= t.total ? 100 : (int) Math.min(99L, Math.round((t.done * 100.0) / t.total)));
    saveBar.setVisibility(View.VISIBLE);
    saveBar.bringToFront();
  }

  // 现在这个界面：存的时候界面可能重建过，进度交给新的那个；无前台界面时回 null，不操作已销毁实例
  private static volatile MainActivity front;
  private static MainActivity face() {
    final MainActivity a = front;
    return (a == null || a.isFinishing() || a.isDestroyed()) ? null : a;
  }

  // 报给要自己显示的那一页（web/shell.js 的 catboxSave 转过去）。那一页没了、外壳没应：改由 App 自己说
  private void tellSave(final SaveService.Task t, final String state) {
    main.post(() -> {
      if (!t.here) { saySave(t, state); return; }
      JSONObject d = new JSONObject();
      try { d.put("url", t.url); d.put("state", state); d.put("loaded", Math.max(0L, t.done)); d.put("total", Math.max(0L, t.total)); } catch (Exception ignored) { }
      if (web == null) { t.here = false; saySave(t, state); return; }
      web.evaluateJavascript("(window.catboxSave&&window.catboxSave(" + d + "))===true", v -> { if (!"true".equals(v)) { t.here = false; saySave(t, state); } });
    });
  }
  private void saySave(SaveService.Task t, String state) {
    if ("done".equals(state)) Toast.makeText(this, t.said, Toast.LENGTH_SHORT).show();
    else if ("failed".equals(state)) Toast.makeText(this, Saver.t("没存上", "Couldn't save"), Toast.LENGTH_SHORT).show();
    else drawSaveBar();
  }

  private void saveToPhone(String url, String mime, String disposition) {
    if (url == null || url.isEmpty()) return;
    final Long until = saveHere.remove(url);
    final long now = android.os.SystemClock.elapsedRealtime();
    if (until != null && until < 0 && now < -until) return;
    final boolean here = until != null && now < until, inline = url.startsWith("data:");
    final SaveService.Task t = SaveService.add(url, here);
    if (t == null) {
      if (!here) { Toast.makeText(this, Saver.t("正在存到手机…", "Saving to phone…"), Toast.LENGTH_SHORT).show(); return; }
      // 同一份正在存（页面重开过，进度改由 App 弹了）：接回给这一页
      final SaveService.Task on = SaveService.find(url);
      if (on == null) { saveHere.put(url, now + 60000); main.post(() -> saveToPhone(url, mime, disposition)); return; }   // 刚好存完：重新来
      on.here = true;
      tellSave(on, "downloading");
      drawSaveBar();
      return;
    }
    final boolean ours = inline || sameSite(Uri.parse(url), activeUrl == null || activeUrl.isEmpty() ? null : Uri.parse(activeUrl));
    final String p = pin;
    final android.content.Context appCtx = getApplicationContext();
    if (!inline) { SaveService.start(appCtx); if (here) tellSave(t, "downloading"); else drawSaveBar(); }
    pool.execute(() -> {
      String state = "done";
      try {
        final Saver.Progress cb = inline ? null : (done, total) -> { t.done = done; t.total = total; SaveService.changed(); final MainActivity cur = face(); if (cur != null) cur.tellSave(t, "downloading"); };
        final Saver.Saved got = Saver.save(appCtx, url, mime, disposition, ours, p, cb, t.stop);
        if (got.existed) t.said = got.image ? Saver.t("相册里已有这张图", "Already in Photos") : got.video ? Saver.t("相册里已有这份视频：", "Video already in Photos: ") + got.name : Saver.t("「下载」里已有这份文件：", "Already in Downloads: ") + got.name;
        else t.said = got.image ? Saver.t("已存到相册", "Saved to Photos") : got.video ? Saver.t("视频已存到相册：", "Video saved to Photos: ") + got.name : Saver.t("已存到「下载」：", "Saved to Downloads: ") + got.name;
      } catch (Saver.Stopped e) { state = "cancelled"; }
      catch (Exception e) {
        // 地址里可能带凭据，日志只写出错的原因
        android.util.Log.w("CatBox", "存到手机没成", e);
        state = "failed";
      }
      SaveService.end(appCtx, t, inline || "cancelled".equals(state) ? "" : "done".equals(state) ? t.said : Saver.t("没存上", "Couldn't save"));
      final MainActivity a = face();
      if (a != null) {
        a.tellSave(t, state);
        a.main.post(a::drawSaveBar);
      }
    });
  }

  private static boolean sameSite(Uri a, Uri b) {
    if (a == null || b == null || a.getScheme() == null || a.getHost() == null) return false;
    boolean scheme = "https".equals(a.getScheme()) || ("http".equals(a.getScheme()) && (a.getHost().equals("127.0.0.1") || a.getHost().equals("localhost")));
    return scheme && a.getScheme().equals(b.getScheme()) && a.getHost().equals(b.getHost()) && a.getPort() == b.getPort();
  }

  // Google 地图的链接（能嵌进页面的 /maps/embed 不算）：直接进地图 App
  private static boolean isGoogleMaps(Uri u) {
    if (!"https".equalsIgnoreCase(u.getScheme())) return false;
    String host = String.valueOf(u.getHost()).toLowerCase(java.util.Locale.ROOT), path = String.valueOf(u.getPath());
    if (host.equals("maps.app.goo.gl") || host.equals("maps.google.com")) return !path.startsWith("/maps/embed");
    return (host.equals("www.google.com") || host.equals("google.com")) && (path.equals("/maps") || path.startsWith("/maps/")) && !path.startsWith("/maps/embed");
  }
  private void openExternalLink(Uri url) {
    // 电话：只拉起拨号盘、填好号码，打不打由用户按
    boolean tel = "tel".equalsIgnoreCase(url.getScheme());
    Intent intent = tel ? new Intent(Intent.ACTION_DIAL, url) : new Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE);
    if (isGoogleMaps(url)) {
      intent.setPackage("com.google.android.apps.maps");
      try { startActivity(intent); return; }
      catch (ActivityNotFoundException unavailable) { intent.setPackage(null); }
    }
    try { startActivity(intent); }
    catch (ActivityNotFoundException unavailable) {
      Toast.makeText(this, Saver.t("没有可打开此链接的应用", "No app can open this link"), Toast.LENGTH_SHORT).show();
    }
  }

  private void giveKey(WebView view, String loaded) {
    if (!ours(loaded)) return;
    view.evaluateJavascript("window.__catboxKey=" + JSONObject.quote(bridgeKey) + ";window.dispatchEvent(new Event('catbox-key'));", null);
  }

  // 浮窗提词：{ text, title }。没有浮窗权限先去系统设置开；开好了起浮窗服务，再打开相机直接进前置录像
  private void startPrompter(String json) {
    if (!Settings.canDrawOverlays(this)) {
      pendingPrompter = json;
      Toast.makeText(this, Saver.t("请允许「显示在其他应用上层」，提词才能浮在相机上面", "Allow \"Display over other apps\" so the prompter can float over the camera"), Toast.LENGTH_LONG).show();
      try { startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))); }
      catch (Exception e) { pendingPrompter = null; }
      return;
    }
    if (canAskNotify() && !prefs.getBoolean("asked_notify", false)) askNotify();
    String text = "", title = "";
    try { JSONObject o = new JSONObject(json); text = o.optString("text"); title = o.optString("title"); } catch (Exception ignored) { /* 坏的当空稿 */ }
    Prompter.show(this, text, title);
    openCamera();
  }
  // 相机直接进录像，带上「用前置」的几种写法（不是正式接口，认不认看相机；不认的也会记住上次用的镜头）
  private void openCamera() {
    Intent cam = new Intent(MediaStore.INTENT_ACTION_VIDEO_CAMERA);
    cam.putExtra("android.intent.extras.CAMERA_FACING", 1);
    cam.putExtra("android.intent.extras.LENS_FACING_FRONT", 1);
    cam.putExtra("android.intent.extra.USE_FRONT_CAMERA", true);
    cam.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    try { startActivity(cam); }
    catch (Exception e) { Toast.makeText(this, Saver.t("没找到相机，提词浮窗已经开了", "No camera app found; the prompter is on"), Toast.LENGTH_SHORT).show(); moveTaskToBack(true); }
  }

  // 通用原生能力桥：单入口 JSON-RPC（capabilities / callSync / call），所有原生能力与权限按需由 WebView 决定
  private static final String[] BRIDGE_METHODS = new String[] {
    "app.info",
    "ui.setTheme", "ui.fullscreen", "ui.keepAwake", "ui.toast",
    "haptic.impact", "haptic.vibrate",
    "overlay.show", "overlay.hide",
    "notify.state", "notify.setMode", "notify.setConfig", "notify.allow", "notify.createChannel", "notify.deleteChannel", "notify.post", "notify.cancel",
    "permission.check", "permission.request",
    "clipboard.read", "clipboard.write",
    "share.open", "share.takePending", "intent.open",
    "camera.capture",
    "mic.headset", "mic.peek", "mic.list", "mic.now", "location.get", "device.info",
    "kv.get", "kv.set", "kv.remove",
    "host.list", "host.use", "host.add", "host.remove", "host.rename", "host.choose", "host.pair", "host.reconnect", "host.retry", "host.offlineReady", "host.forget",
    "outbox.all", "outbox.host", "outbox.put", "outbox.del", "outbox.count",
    "save.here", "save.cancel",
    "upload.picked", "upload.start", "upload.list", "upload.cancel", "upload.retry", "upload.remove",
    "local.keep", "local.open", "local.drop", "local.fetch", "local.cancel", "local.list", "local.net",
    "web.debugGet", "web.debugSet",
    "update.state", "update.install", "update.allowInstall"
  };

  private static String[] permsFor(String name) {
    if ("camera".equals(name)) return new String[] { Manifest.permission.CAMERA };
    if ("mic".equals(name) || "audio".equals(name)) return new String[] { Manifest.permission.RECORD_AUDIO };
    if ("location".equals(name)) return new String[] { Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION };
    if ("notify".equals(name) || "notifications".equals(name)) return Build.VERSION.SDK_INT >= 33 ? new String[] { Manifest.permission.POST_NOTIFICATIONS } : new String[0];
    if ("media".equals(name)) return Build.VERSION.SDK_INT >= 33 ? new String[] { Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO } : new String[0];
    return null;
  }

  private boolean hasPerm(String name) {
    if ("overlay".equals(name)) return Settings.canDrawOverlays(this);
    if ("install".equals(name)) return updater != null && updater.canInstall();
    if ("notify".equals(name) || "notifications".equals(name)) return Notify.allowed(this);
    String[] ps = permsFor(name);
    if (ps == null) return false;
    if (ps.length == 0) return true;
    for (String p : ps) if (checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED) return true;
    return false;
  }

  private void replyBridge(final String reqId, final JSONObject res) {
    if (reqId == null || reqId.isEmpty() || web == null) return;
    final String js = "window.__catboxBridgeReply&&window.__catboxBridgeReply(" + JSONObject.quote(reqId) + "," + JSONObject.quote(res.toString()) + ")";
    main.post(() -> { if (web != null) web.evaluateJavascript(js, null); });
  }

  private JSONObject okRes(Object data) {
    JSONObject o = new JSONObject();
    try { o.put("ok", true); if (data != null) o.put("data", data); } catch (Exception ignored) { }
    return o;
  }
  private JSONObject errRes(String msg) {
    JSONObject o = new JSONObject();
    try { o.put("ok", false); o.put("error", msg == null ? "error" : msg); } catch (Exception ignored) { }
    return o;
  }

  private JSONObject buildHostList() {
    JSONObject o = new JSONObject();
    JSONArray list = new JSONArray(), a = hosts();
    for (int i = 0; i < a.length(); i++) {
      JSONObject h = a.optJSONObject(i);
      if (h == null) continue;
      JSONObject x = new JSONObject();
      String id = h.optString("pin");
      put(x, "id", id.substring(0, Math.min(12, id.length())));
      put(x, "name", nameOf(h));
      list.put(x);
    }
    String now = prefs.getString("current", "");
    put(o, "current", now.substring(0, Math.min(12, now.length())));
    put(o, "list", list);
    return o;
  }

  private JSONObject buildAppInfo() {
    JSONObject o = new JSONObject();
    try {
      PackageInfo p = getPackageManager().getPackageInfo(getPackageName(), 0);
      o.put("packageName", getPackageName());
      o.put("versionCode", p.getLongVersionCode());
      o.put("versionName", p.versionName == null ? "" : p.versionName);
      o.put("canInstall", updater != null && updater.canInstall());
    } catch (Exception ignored) { }
    return o;
  }

  private JSONObject buildDeviceInfo() {
    JSONObject o = new JSONObject();
    try {
      o.put("manufacturer", Build.MANUFACTURER);
      o.put("model", Build.MODEL);
      o.put("sdk", Build.VERSION.SDK_INT);
      o.put("release", Build.VERSION.RELEASE);
      Intent bat = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
      if (bat != null) {
        int lv = bat.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), sc = bat.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
        int st = bat.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
        if (lv >= 0 && sc > 0) o.put("battery", Math.round(lv * 100f / sc));
        o.put("charging", st == BatteryManager.BATTERY_STATUS_CHARGING || st == BatteryManager.BATTERY_STATUS_FULL);
      }
      ConnectivityManager cm = getSystemService(ConnectivityManager.class);
      NetworkCapabilities nc = cm != null ? cm.getNetworkCapabilities(cm.getActiveNetwork()) : null;
      String net = nc == null ? "offline" : nc.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) ? "wifi" : nc.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) ? "cellular" : "other";
      o.put("network", net);
      o.put("metered", cm != null && cm.isActiveNetworkMetered());
    } catch (Exception ignored) { }
    return o;
  }

  private Location requestCurrentLocation(LocationManager lm, String provider, boolean highAccuracy, long timeoutMs) {
    if (lm == null || provider == null || Build.VERSION.SDK_INT < 30 || timeoutMs <= 0) return null;
    final CancellationSignal cs = new CancellationSignal();
    final CountDownLatch latch = new CountDownLatch(1);
    final AtomicReference<Location> got = new AtomicReference<>();
    try {
      if (Build.VERSION.SDK_INT >= 31 && highAccuracy) {
        LocationRequest req = new LocationRequest.Builder(0)
            .setQuality(LocationRequest.QUALITY_HIGH_ACCURACY)
            .setDurationMillis(timeoutMs)
            .setMaxUpdates(1)
            .build();
        lm.getCurrentLocation(provider, req, cs, pool, loc -> {
          got.set(loc);
          latch.countDown();
        });
      } else {
        lm.getCurrentLocation(provider, cs, pool, loc -> {
          got.set(loc);
          latch.countDown();
        });
      }
      if (!latch.await(timeoutMs, TimeUnit.MILLISECONDS)) cs.cancel();
      return got.get();
    } catch (InterruptedException | RuntimeException ignored) {
      cs.cancel();
      return null;
    }
  }

  private JSONObject buildLocation(boolean allowCurrent, boolean fresh, boolean tzOnly, boolean highAccuracy) {
    if (!hasPerm("location")) return null;
    try {
      LocationManager lm = getSystemService(LocationManager.class);
      Location best = null;
      if (lm != null) {
        for (String p : lm.getProviders(true)) {
          try {
            Location l = lm.getLastKnownLocation(p);
            if (l == null) continue;
            if (best == null) {
              best = l;
            } else if (highAccuracy && Math.abs(l.getTime() - best.getTime()) <= 2L * 60L * 1000L) {
              boolean betterAcc = l.hasAccuracy() && (!best.hasAccuracy() || l.getAccuracy() < best.getAccuracy());
              boolean sameAcc = l.hasAccuracy() == best.hasAccuracy() && (!l.hasAccuracy() || l.getAccuracy() == best.getAccuracy());
              if (betterAcc || (sameAcc && l.getTime() > best.getTime())) best = l;
            } else if (l.getTime() > best.getTime()) {
              best = l;
            }
          } catch (SecurityException ignored) { }
        }
        long now = System.currentTimeMillis();
        if (allowCurrent && Build.VERSION.SDK_INT >= 30 && (fresh || highAccuracy || best == null || now - best.getTime() > 5L * 60L * 1000L)) {
          if (highAccuracy) {
            List<String> order = new ArrayList<>();
            if (Build.VERSION.SDK_INT >= 31 && lm.isProviderEnabled(LocationManager.FUSED_PROVIDER)) {
              order.add(LocationManager.FUSED_PROVIDER);
            }
            if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
              order.add(LocationManager.GPS_PROVIDER);
            }
            if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
              order.add(LocationManager.NETWORK_PROVIDER);
            }
            if (order.isEmpty()) {
              List<String> enabled = lm.getProviders(true);
              if (enabled != null && !enabled.isEmpty()) order.add(enabled.get(0));
            }
            long deadline = System.currentTimeMillis() + 10000L;
            for (int i = 0; i < order.size(); i++) {
              long left = deadline - System.currentTimeMillis();
              if (left <= 500L) break;
              long budget = i == 0 ? Math.min(6000L, left) : Math.min(4000L, left);
              Location cur = requestCurrentLocation(lm, order.get(i), true, budget);
              if (cur != null) { best = cur; break; }
            }
          } else {
            String provider = null;
            if (Build.VERSION.SDK_INT >= 31 && lm.isProviderEnabled(LocationManager.FUSED_PROVIDER)) {
              provider = LocationManager.FUSED_PROVIDER;
            } else if (lm.isProviderEnabled(LocationManager.GPS_PROVIDER)) {
              provider = LocationManager.GPS_PROVIDER;
            } else if (lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
              provider = LocationManager.NETWORK_PROVIDER;
            } else {
              List<String> enabled = lm.getProviders(true);
              if (enabled != null && !enabled.isEmpty()) provider = enabled.get(0);
            }
            Location cur = requestCurrentLocation(lm, provider, false, 8000L);
            if (cur != null) best = cur;
          }
        }
      }
      long now = System.currentTimeMillis();
      TimeZone tz = TimeZone.getDefault();
      String tzId = tz != null ? tz.getID() : "";
      int offsetMin = tz != null ? tz.getOffset(now) / 60000 : 0;
      if (best == null) {
        if (!tzOnly) return null;
        JSONObject o = new JSONObject();
        o.put("tz", tzId);
        o.put("offsetMin", offsetMin);
        o.put("time", now);
        return o;
      }
      String address = "", city = "", region = "", country = "";
      if (allowCurrent) {
        try {
          if (Geocoder.isPresent()) {
            Geocoder gc = new Geocoder(MainActivity.this, Locale.getDefault());
            List<Address> list = gc.getFromLocation(best.getLatitude(), best.getLongitude(), 1);
            if (list != null && !list.isEmpty()) {
              Address a = list.get(0);
              if (a != null) {
                String line = a.getAddressLine(0);
                if (line != null) address = line;
                String c = a.getLocality();
                if (c == null || c.isEmpty()) c = a.getSubAdminArea();
                if (c != null) city = c;
                String r = a.getAdminArea();
                if (r != null) region = r;
                String co = a.getCountryName();
                if (co != null) country = co;
              }
            }
          }
        } catch (Throwable ignored) { }
      }
      JSONObject o = new JSONObject();
      o.put("lat", best.getLatitude());
      o.put("lng", best.getLongitude());
      o.put("accuracy", best.getAccuracy());
      o.put("time", best.getTime());
      o.put("tz", tzId);
      o.put("offsetMin", offsetMin);
      o.put("address", address);
      o.put("city", city);
      o.put("region", region);
      o.put("country", country);
      return o;
    } catch (Exception e) { return null; }
  }

  private JSONObject dispatchBridge(final String method, final JSONObject p, final String k, final String asyncReqId) {
    if (method == null || method.isEmpty()) return errRes("missing method");
    switch (method) {
      case "app.info":
        return okRes(buildAppInfo());
      case "notify.state": {
        JSONObject o = new JSONObject();
        put(o, "mode", Notify.mode(MainActivity.this));
        put(o, "allowed", Notify.allowed(MainActivity.this));
        try { o.put("config", Notify.config(MainActivity.this)); } catch (Exception ignored) { }
        return okRes(o);
      }
      case "web.debugGet":
        return okRes(webDebugOn());
      case "update.state": {
        try { return okRes(new JSONObject(updater == null ? "{\"state\":\"idle\",\"progress\":0,\"error\":\"\",\"canInstall\":false}" : updater.stateJson())); }
        catch (Exception e) { return errRes(e.getMessage()); }
      }
      case "permission.check": {
        String name = p.optString("name", "");
        JSONObject o = new JSONObject();
        try { o.put("name", name); o.put("granted", hasPerm(name)); } catch (Exception ignored) { }
        return okRes(o);
      }
      case "ui.setTheme": {
        final String mode = p.optString("mode", "system"), lang = p.optString("lang", "");   // 旧网页不带 lang
        main.post(() -> {
          rememberLook(mode, lang);
          applySystemBars(wantDark(getResources().getConfiguration()));
        });
        return okRes(true);
      }
    }

    // 以下所有写操作、敏感读取与系统调用强制校验配对钥匙
    if (!keyOk(k)) return errRes("unauthorized");

    switch (method) {
      case "overlay.show": {
        final String raw = p.toString();
        if (raw.length() > 400000) return errRes("too large");
        main.post(() -> startPrompter(raw));
        return okRes(true);
      }
      case "overlay.hide": {
        main.post(() -> { try { stopService(new Intent(MainActivity.this, Prompter.class)); } catch (Exception ignored) { } });
        return okRes(true);
      }
      case "upload.picked": case "upload.start": case "upload.list": case "upload.cancel": case "upload.retry": case "upload.remove":
        return uploadBridge(method, p);
      case "local.keep": case "local.open": case "local.drop": case "local.fetch": case "local.cancel": case "local.list": case "local.net":
        return localBridge(method, p);
      // 页面说这个地址的进度它自己显示：一分钟内开始存的，App 不弹进度和提示，一路报给 window.catboxSave
      case "save.here": {
        final String at = p.optString("url", "");
        if (!at.startsWith("https://") && !at.startsWith("http://")) return errRes("bad url");
        saveHere.put(at, android.os.SystemClock.elapsedRealtime() + 60000);
        return okRes(true);
      }
      case "save.cancel": {
        final String at = p.optString("url", "");
        final SaveService.Task t = SaveService.find(at);
        if (t != null) pool.execute(t.stop::now);   // 存完了才点的：照样报「存好了」
        else if (saveHere.containsKey(at)) { saveHere.put(at, -android.os.SystemClock.elapsedRealtime() - 60000); tellSave(new SaveService.Task(0, at, true), "cancelled"); }   // 还没开始存：等它来了不存
        return okRes(true);
      }
      case "ui.toast": {
        final String raw = p.optString("message", "");
        final String msg = raw.length() > 300 ? raw.substring(0, 300) : raw;
        if (!msg.isEmpty()) main.post(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        return okRes(true);
      }
      case "haptic.impact": {
        main.post(() -> { if (root != null) root.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); });
        return okRes(true);
      }
      case "haptic.vibrate": {
        final long ms = Math.max(5, Math.min(2000, p.optLong("ms", 25)));
        main.post(() -> {
          try {
            Vibrator v = getSystemService(Vibrator.class);
            if (v != null && v.hasVibrator()) v.vibrate(VibrationEffect.createOneShot(ms, VibrationEffect.DEFAULT_AMPLITUDE));
          } catch (Exception ignored) { }
        });
        return okRes(true);
      }
      case "ui.fullscreen": {
        final boolean on = p.optBoolean("on", false);
        main.post(() -> setFull(on));
        return okRes(true);
      }
      case "ui.keepAwake": {
        final boolean on = p.optBoolean("on", false);
        main.post(() -> {
          if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
          else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        });
        return okRes(on);
      }
      case "device.info":
        return okRes(buildDeviceInfo());
      case "host.offlineReady": {
        final String url = p.optString("url", "");
        if (!url.matches("(https://[A-Za-z0-9.\\-]+(:\\d{2,5})?|http://(127\\.0\\.0\\.1|localhost):\\d{2,5})/")) return errRes("bad url");
        main.post(() -> {
          String h = Uri.parse(url).getHost();
          JSONArray a = hosts();
          for (int i = 0; i < a.length(); i++) {
            JSONObject x = a.optJSONObject(i);
            if (x == null) continue;
            for (String l : parseLinks(x.optString("links"))) if (Uri.parse(l).getHost().equals(h)) { put(x, "offline", url); putHost(x); return; }
          }
        });
        return okRes(true);
      }
      // 这台电脑把手机移除了（web/wipe.js）：挂着的提醒、下到手机的小版本清掉，下次不先开存着的那份；没交的（outbox、上传）和配对地址留着
      case "host.forget": {
        final String url = p.optString("url", "");
        if (!ours(url)) return errRes("bad url");
        String id = "";
        JSONArray all = hosts();
        for (int i = 0; i < all.length(); i++) {
          JSONObject x = all.optJSONObject(i);
          if (x != null) for (String l : parseLinks(x.optString("links"))) if (originOf(l).equals(url)) id = x.optString("pin");
        }
        if (id.isEmpty()) return okRes(true);
        final String gone = id;
        LocalMedia.get(this).dropCache(gone);
        if (gone.equals(prefs.getString("current", ""))) Notify.clearEvents(this);
        main.post(() -> { JSONObject x = host(gone); if (x != null) { put(x, "offline", ""); putHost(x); } });
        return okRes(true);
      }
      case "host.rename": {
        final String name = p.optString("name", "").trim();
        if (name.isEmpty() || name.length() > 80) return errRes("bad name");
        main.post(() -> { if (!name.equals(curStr("name"))) setCur("name", name); });
        return okRes(true);
      }
      case "host.reconnect":
        main.post(() -> boot());
        return okRes(true);
      case "host.retry":
        main.post(() -> quietRetry());
        return okRes(true);
      case "host.list":
        return okRes(buildHostList());
      case "host.choose":
        main.post(() -> MainActivity.this.chooseHost());
        return okRes(true);
      case "host.use": {
        final String id = p.optString("id", "");
        main.post(() -> {
          String full = fullId(id);
          if (full.isEmpty()) return;
          if (full.equals(prefs.getString("current", "")) && !showingOffline) return;
          setCurrent(full);
          activeUrl = "";
          boot();
        });
        return okRes(true);
      }
      case "host.add":
      case "host.pair":
        main.post(() -> showSetup());
        return okRes(true);
      case "host.remove": {
        final String id = p.optString("id", "");
        main.post(() -> { String full = fullId(id); if (!full.isEmpty()) dropHost(full); });
        return okRes(true);
      }
      case "notify.setMode": {
        final String mode = p.optString("mode", Notify.EVENTS);
        main.post(() -> {
          Notify.setMode(MainActivity.this, mode);
          if (!Notify.OFF.equals(mode) && canAskNotify()) askNotify();
          tellNotify();
        });
        return okRes(true);
      }
      case "notify.setConfig": {
        Notify.setConfig(MainActivity.this, p);
        main.post(() -> tellNotify());
        return okRes(true);
      }
      case "notify.allow": {
        main.post(() -> {
          if (canAskNotify()) { askNotify(); return; }
          try { startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())); } catch (Exception ignored) { }
        });
        return okRes(true);
      }
      case "notify.createChannel": {
        Notify.createChannel(
          MainActivity.this,
          p.optString("id", ""),
          p.optString("name", ""),
          p.optInt("importance", 2),
          p.optBoolean("vibration", false),
          p.optBoolean("sound", false),
          p.optBoolean("badge", false)
        );
        return okRes(true);
      }
      case "notify.deleteChannel": {
        Notify.deleteChannel(MainActivity.this, p.optString("id", ""));
        return okRes(true);
      }
      case "notify.post": {
        Notify.post(
          MainActivity.this,
          p.optString("tag", ""),
          p.optInt("id", 900),
          p.optString("channel", ""),
          p.optString("title", ""),
          p.optString("text", ""),
          p.optBoolean("ongoing", false),
          p.optBoolean("onlyAlertOnce", true),
          p.optString("openChat", "")
        );
        return okRes(true);
      }
      case "notify.cancel": {
        Notify.cancel(MainActivity.this, p.optString("tag", ""), p.optInt("id", 900));
        return okRes(true);
      }
      case "web.debugSet": {
        final boolean on = p.optBoolean("on", false);
        prefs.edit().putBoolean("webview_debug", on).apply();
        main.post(() -> WebView.setWebContentsDebuggingEnabled(on));
        return okRes(on);
      }
      case "update.install": {
        final String url = p.optString("url", ""), sha256 = p.optString("sha256", "");
        if (updater == null || url.isEmpty() || !ours(url)) return errRes("invalid url");
        updater.start(url, sha256, curStr("pin"));
        return okRes(true);
      }
      case "update.allowInstall": {
        if (updater != null) main.post(() -> updater.openPermission(MainActivity.this));
        return okRes(true);
      }
      // 没网时写的：只存、只读现在连着的这台电脑的
      case "outbox.all": try { return okRes(outbox().all(curStr("pin"))); } catch (Exception e) { return errRes(String.valueOf(e.getMessage())); }
      case "outbox.put": try { Outbox.same(p.optString("host", ""), curStr("pin")); outbox().put(curStr("pin"), p.getString("key"), p.getString("value")); return okRes(true); } catch (Exception e) { return errRes(String.valueOf(e.getMessage())); }
      case "outbox.del": try { Outbox.same(p.optString("host", ""), curStr("pin")); outbox().del(curStr("pin"), p.getString("key")); return okRes(true); } catch (Exception e) { return errRes(String.valueOf(e.getMessage())); }
      case "outbox.host": return okRes(Outbox.tag(curStr("pin")));
      case "outbox.count": return okRes(outbox().count(fullId(p.optString("id", ""))));
      case "clipboard.read": {
        try {
          ClipboardManager cm = getSystemService(ClipboardManager.class);
          ClipData cd = cm != null ? cm.getPrimaryClip() : null;
          String text = (cd != null && cd.getItemCount() > 0 && cd.getItemAt(0).getText() != null) ? cd.getItemAt(0).getText().toString() : "";
          return okRes(text);
        } catch (Exception e) { return errRes(e.getMessage()); }
      }
      case "clipboard.write": {
        final String text = p.optString("text", "");
        main.post(() -> {
          try {
            ClipboardManager cm = getSystemService(ClipboardManager.class);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("catbox", text));
          } catch (Exception ignored) { }
        });
        return okRes(true);
      }
      case "share.takePending": {
        JSONObject payload = pendingShare;
        pendingShare = null;
        return okRes(payload);
      }
      case "share.open": {
        final String title = p.optString("title", ""), text = p.optString("text", ""), url = p.optString("url", "");
        final String fileUrl = p.optString("fileUrl", ""), dataUrl = p.optString("dataUrl", "");
        final String mime = p.optString("mime", ""), filename = p.optString("filename", "");
        final String mediaSrc = !dataUrl.isEmpty() ? dataUrl : fileUrl;
        if (!mediaSrc.isEmpty()) {
          final String resolved;
          if (mediaSrc.startsWith("data:") || mediaSrc.startsWith("http://") || mediaSrc.startsWith("https://")) {
            resolved = mediaSrc;
          } else if (activeUrl != null && !activeUrl.isEmpty()) {
            try { resolved = new java.net.URL(new java.net.URL(activeUrl), mediaSrc).toString(); }
            catch (Exception e) { return errRes("bad fileUrl"); }
          } else {
            return errRes("bad fileUrl");
          }
          final boolean ours = !resolved.startsWith("data:") && sameSite(Uri.parse(resolved), activeUrl == null || activeUrl.isEmpty() ? null : Uri.parse(activeUrl));
          final String curPin = pin;
          pool.execute(() -> {
            try {
              ShareFiles.cleanupOld(MainActivity.this);
              File dir = ShareFiles.subDir(MainActivity.this, ShareFiles.DIR_SHARE);
              Saver.Downloaded dl = Saver.downloadToDir(MainActivity.this, resolved, mime, filename, ours, curPin, dir);
              Uri contentUri = ShareFiles.uriFor(MainActivity.this, ShareFiles.DIR_SHARE, dl.file);
              main.post(() -> {
                Intent s = new Intent(Intent.ACTION_SEND);
                s.setType(dl.mime);
                s.putExtra(Intent.EXTRA_STREAM, contentUri);
                s.setClipData(ClipData.newRawUri(dl.file.getName(), contentUri));
                s.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                if (!title.isEmpty()) s.putExtra(Intent.EXTRA_SUBJECT, title);
                if (!text.isEmpty()) s.putExtra(Intent.EXTRA_TEXT, text);
                try { startActivity(Intent.createChooser(s, title.isEmpty() ? Saver.t("分享", "Share") : title)); } catch (Exception ignored) { }
              });
              if (asyncReqId != null) replyBridge(asyncReqId, okRes(true));
            } catch (Exception e) {
              if (asyncReqId != null) replyBridge(asyncReqId, errRes(e.getMessage()));
            }
          });
          return asyncReqId != null ? null : okRes(true);
        }
        final String body = !text.isEmpty() && !url.isEmpty() ? text + "\n" + url : !text.isEmpty() ? text : url;
        main.post(() -> {
          Intent s = new Intent(Intent.ACTION_SEND).setType("text/plain");
          if (!title.isEmpty()) s.putExtra(Intent.EXTRA_SUBJECT, title);
          s.putExtra(Intent.EXTRA_TEXT, body);
          try { startActivity(Intent.createChooser(s, title.isEmpty() ? Saver.t("分享", "Share") : title)); } catch (Exception ignored) { }
        });
        return okRes(true);
      }
      case "camera.capture": {
        if (asyncReqId == null || asyncReqId.isEmpty()) return errRes("async only");
        final int maxW = p.optInt("maxWidth", 0);
        final int quality = Math.max(30, Math.min(100, p.optInt("quality", 88)));
        main.post(() -> {
          if (pendingCamReqId != null) {
            replyBridge(asyncReqId, errRes("camera busy"));
            return;
          }
          pendingCamReqId = asyncReqId;
          pendingCamMaxWidth = maxW;
          pendingCamQuality = quality;
          if (!hasPerm("camera")) {
            waitingCamPermForCapture = true;
            requestPermissions(new String[] { Manifest.permission.CAMERA }, REQ_CAM_PERM);
          } else {
            launchCameraCapture();
          }
        });
        return null;
      }
      case "intent.open": {
        final String uri = p.optString("url", "").trim();
        if (uri.isEmpty()) return errRes("missing url");
        final Uri parsed = Uri.parse(uri);
        final String sch = parsed.getScheme() == null ? "" : parsed.getScheme().toLowerCase(Locale.ROOT);
        if (sch.isEmpty() || "file".equals(sch) || "content".equals(sch) || "javascript".equals(sch) || "data".equals(sch) || "intent".equals(sch)) {
          return errRes("unsupported scheme");
        }
        main.post(() -> {
          try { startActivity(new Intent(Intent.ACTION_VIEW, parsed).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
          catch (Exception ignored) { }
        });
        return okRes(true);
      }
      case "location.get": {
        if (!hasPerm("location")) return errRes("permission_denied");
        final boolean fresh = p.optBoolean("fresh", false);
        final boolean tzOnly = p.optBoolean("tzOnly", false);
        final boolean highAccuracy = p.optBoolean("highAccuracy", false);
        if (asyncReqId != null && !asyncReqId.isEmpty()) {
          pool.execute(() -> {
            JSONObject loc = buildLocation(true, fresh, tzOnly, highAccuracy);
            replyBridge(asyncReqId, loc != null ? okRes(loc) : errRes("unavailable"));
          });
          return null;
        }
        JSONObject loc = buildLocation(false, fresh, tzOnly, highAccuracy);
        return loc != null ? okRes(loc) : errRes("unavailable");
      }
      // 收音走蓝牙耳机：on 切过去（回 { name }，没有耳机回 null），不带是切回来
      case "mic.headset": {
        if (!p.optBoolean("on", false)) { headsetLine.execute(headset::drop); return okRes(true); }
        if (asyncReqId == null || asyncReqId.isEmpty()) return errRes("async only");
        headsetLine.execute(() -> {
          String name = null;
          try { name = headset.take(); } catch (Exception ignored) { }
          try { replyBridge(asyncReqId, okRes(name == null ? null : new JSONObject().put("name", name))); } catch (Exception e) { headset.drop(); replyBridge(asyncReqId, errRes("unavailable")); }
        });
        return null;
      }
      // 只看连着哪个蓝牙耳机，不切线路：回 { name }，没有回 null
      case "mic.peek": {
        if (asyncReqId == null || asyncReqId.isEmpty()) return errRes("async only");
        headsetLine.execute(() -> {
          try { String name = headset.peek(); replyBridge(asyncReqId, okRes(name == null ? null : new JSONObject().put("name", name))); } catch (Exception e) { replyBridge(asyncReqId, errRes("unavailable")); }
        });
        return null;
      }
      // 接着哪些麦克风（[{ kind, name }]）、这一刻真在用哪个（{ kind, name }，说不出回 null），见 Mics.java
      case "mic.list":
      case "mic.now": {
        if (asyncReqId == null || asyncReqId.isEmpty()) return errRes("async only");
        boolean all = "mic.list".equals(method);
        micLook.execute(() -> {
          try { replyBridge(asyncReqId, okRes(all ? mics.list() : mics.now())); } catch (Exception e) { replyBridge(asyncReqId, errRes("unavailable")); }
        });
        return null;
      }
      case "kv.get": {
        String key = p.optString("key", "");
        if (key.isEmpty()) return errRes("missing key");
        return okRes(prefs.getString("kv:" + key, null));
      }
      case "kv.set": {
        String key = p.optString("key", "");
        if (key.isEmpty()) return errRes("missing key");
        prefs.edit().putString("kv:" + key, p.optString("value", "")).apply();
        return okRes(true);
      }
      case "kv.remove": {
        String key = p.optString("key", "");
        if (key.isEmpty()) return errRes("missing key");
        prefs.edit().remove("kv:" + key).apply();
        return okRes(true);
      }
      case "permission.request": {
        final String name = p.optString("name", "");
        if (hasPerm(name)) {
          JSONObject o = new JSONObject();
          try { o.put("name", name); o.put("granted", true); } catch (Exception ignored) { }
          return okRes(o);
        }
        if ("overlay".equals(name)) {
          main.post(() -> { try { startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:" + getPackageName()))); } catch (Exception ignored) { } });
          JSONObject o = new JSONObject();
          try { o.put("name", name); o.put("granted", false); o.put("openedSettings", true); } catch (Exception ignored) { }
          return okRes(o);
        }
        if ("install".equals(name)) {
          if (updater != null) main.post(() -> updater.openPermission(MainActivity.this));
          JSONObject o = new JSONObject();
          try { o.put("name", name); o.put("granted", false); o.put("openedSettings", true); } catch (Exception ignored) { }
          return okRes(o);
        }
        final String[] ps = permsFor(name);
        if (ps == null || ps.length == 0) return errRes("unknown permission");
        if (asyncReqId != null && !asyncReqId.isEmpty()) {
          main.post(() -> {
            if (pendingPermReqId != null) {
              replyBridge(asyncReqId, errRes("permission busy"));
              return;
            }
            pendingPermReqId = asyncReqId;
            pendingPermName = name;
            requestPermissions(ps, REQ_BRIDGE_PERM);
          });
          return null; // 异步等待 onRequestPermissionsResult 回传
        }
        main.post(() -> requestPermissions(ps, REQ_BRIDGE_PERM));
        return okRes(false);
      }
      default:
        return errRes("unknown method: " + method);
    }
  }

  private final class Bridge {
    @JavascriptInterface public String capabilities() {
      JSONObject o = new JSONObject();
      try {
        o.put("version", 2);
        o.put("keyed", true);
        JSONArray arr = new JSONArray();
        for (String m : BRIDGE_METHODS) arr.put(m);
        o.put("methods", arr);
      } catch (Exception ignored) { }
      return o.toString();
    }
    @JavascriptInterface public String callSync(final String method, final String paramsJson, final String k) {
      JSONObject p = new JSONObject();
      if (paramsJson != null && !paramsJson.isEmpty()) {
        try { p = new JSONObject(paramsJson); } catch (Exception ignored) { }
      }
      JSONObject res = dispatchBridge(method, p, k, null);
      return (res == null ? okRes(null) : res).toString();
    }
    @JavascriptInterface public void call(final String reqId, final String method, final String paramsJson, final String k) {
      JSONObject p = new JSONObject();
      if (paramsJson != null && !paramsJson.isEmpty()) {
        try { p = new JSONObject(paramsJson); } catch (Exception ignored) { }
      }
      JSONObject res = dispatchBridge(method, p, k, reqId);
      if (res != null) replyBridge(reqId, res);
    }
  }

  private void quietRetry() {
    final List<String> all = parseLinks(curStr("links"));
    final String cur = activeUrl == null || activeUrl.isEmpty() ? "" : Uri.parse(activeUrl).getHost();
    if (quietBusy) return;
    quietBusy = true;
    final int seq = bootSeq;
    pool.execute(() -> {
      final String got = firstReachable(all);
      main.post(() -> {
        quietBusy = false;
        if (web == null || seq != bootSeq) return;   // 这期间换了电脑、重开过：探到的是旧那台的地址
        if (got == null) { web.evaluateJavascript("window.catboxRetried&&window.catboxRetried(false)", null); return; }
        Uri bu = Uri.parse(got);
        if (bu.getHost().equals(cur)) { web.evaluateJavascript("window.catboxRetried&&window.catboxRetried(true)", null); return; }
        String url = curPaired() ? ("https://" + bu.getHost() + ":" + bu.getPort() + "/") : got;
        if (devToken(url).isEmpty()) borrowDev(url);
        openWeb(url);
      });
    });
  }

  // 主页面报错后看页面到底打开没有：外壳在（从离线缓存打开的）就照常显示；还在载入的过一会儿再看；真打不开才走「连不上」
  private static final String SERVED_JS = "(function(){try{if(document.getElementById('cols'))return 'shell';"
      + "return (String(location.href).indexOf('chrome-error')===0||document.readyState==='complete')?'error':'wait';}catch(e){return 'error';}})()";
  private void checkServed(final WebView view, final String failedHost, final boolean wasOffline, final int tries) {
    main.postDelayed(() -> {
      if (web == null || view != web) return;
      view.evaluateJavascript(SERVED_JS, v -> {
        if (web == null || view != web) return;
        if ("\"shell\"".equals(v)) {
          offlineTry = false; showingOffline = false;
          view.setVisibility(View.VISIBLE);
          if (web != null && web.getParent() != root) { root.removeAllViews(); root.addView(web, new FrameLayout.LayoutParams(-1, -1)); }
          return;
        }
        if ("\"wait\"".equals(v) && tries < 10) { checkServed(view, failedHost, wasOffline, tries + 1); return; }
        notServed(failedHost, wasOffline);
      });
    }, tries == 0 ? 400 : 500);
  }

  private void notServed(final String failedHost, final boolean wasOffline) {
    offlineTry = false;
    // 启动时并行探活还在试其它地址（如局域网 IP）：不抢先闪「连不上电脑」，等探活挑出能连的或全部不通时再决定
    if (wasOffline && bootProbing) return;
    // 连不上时打开的离线版也打不开（还没存过）：就停在「连不上电脑」，不再换地址重试
    if (wasOffline) { showUnreachable(); return; }
    // 切网或旧 IP 失效时自动尝试其它候选地址（Tailscale / 局域网 / .local）
    List<String> all = parseLinks(curStr("links"));
    if (!failedHost.isEmpty() && all.size() > 1 && activeUrl.contains(failedHost)) {
      activeUrl = "";
      bootExcluding(failedHost);
      return;
    }
    showUnreachable();
  }

  private void openWeb(String url) {
    stopRetry();
    activeUrl = url;
    if (web == null) {
      web = new WebView(this);
      WebSettings s = web.getSettings();
      s.setJavaScriptEnabled(true);
      s.setDomStorageEnabled(true);
      s.setDatabaseEnabled(true);
      s.setAllowFileAccess(false);
      s.setMediaPlaybackRequiresUserGesture(false);
      s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
      web.addJavascriptInterface(new Bridge(), "CatboxAndroid");
      CookieManager cm = CookieManager.getInstance();
      cm.setAcceptCookie(true);
      cm.setAcceptThirdPartyCookies(web, true);
      try {
        ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
          @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest req) {
            return interceptLocalMedia(req);
          }
        });
      } catch (Throwable ignored) { }
      web.setWebViewClient(new WebViewClient() {
        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
          WebResourceResponse local = interceptLocalMedia(req);
          return local != null ? local : super.shouldInterceptRequest(view, req);
        }
        // 主页面只留配过的电脑：别的网址交给系统应用或浏览器打开
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
          Uri u = req.getUrl();
          if (u == null) return false;
          String scheme = String.valueOf(u.getScheme()).toLowerCase(java.util.Locale.ROOT);
          // 电话、邮件、地图：嵌着的页面（对话、右栏）里点的也交给系统；没点就自己跳的不理，都不在页面里打开报错页
          if (!req.isForMainFrame() && scheme.matches("tel|mailto|geo")) { if (req.hasGesture()) openExternalLink(u); return true; }
          // 对话目录里的网页（一次性地址 /page/…，core/out-pages.mjs）：只在系统浏览器里开
          if (req.isForMainFrame() && ours(u.toString()) && String.valueOf(u.getPath()).startsWith("/page/")) { openExternalLink(u); return true; }
          if (!req.isForMainFrame() || ours(u.toString())) return false;
          if (scheme.equals("about") || scheme.equals("blob") || scheme.equals("data")) return false;
          if (scheme.matches("https?|mailto|tel|geo")) openExternalLink(u);
          return true;
        }
        @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
          if (view == web) webGone();
          return true;
        }
        @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
          try {
            X509Certificate cert = error.getCertificate().getX509Certificate();
            if (cert != null && !pin.isEmpty()) {
              byte[] d = MessageDigest.getInstance("SHA-256").digest(cert.getEncoded());
              StringBuilder sb = new StringBuilder();
              for (byte b : d) sb.append(String.format("%02x", b));
              if (sb.toString().equalsIgnoreCase(pin)) { handler.proceed(); return; }
            }
          } catch (Exception ignored) { }
          handler.cancel();
        }
        @Override public void onPageStarted(WebView view, String started, Bitmap favicon) {
          headsetLine.execute(headset::drop);   // 录着音整页重载的：没人来放了
          mainHttpErr = false;
          mainNetErr = false;
        }
        @Override public void onReceivedHttpError(WebView view, WebResourceRequest req, WebResourceResponse resp) {
          if (req == null || !req.isForMainFrame() || resp == null) return;
          int code = resp.getStatusCode();
          if (code == 403) {
            mainHttpErr = true;
            setCur("paired", false);
            main.post(() -> showStatus(Saver.t("配对已过期，请在电脑上重新点「配对」", "Pairing expired. Pair again on your computer"), true));
          } else if (code >= 500) {
            // 服务端重启瞬间或代理回 5xx：不把原始错误页露给用户，走外壳检查/切换地址
            mainHttpErr = true;
            view.setVisibility(View.INVISIBLE);
            final String failedHost = req.getUrl() != null ? req.getUrl().getHost() : "";
            checkServed(view, failedHost, offlineTry, 0);
          }
        }
        @Override public void onPageFinished(WebView view, String loaded) {
          offlineTry = false;
          final boolean failed = mainHttpErr || mainNetErr;
          if (!failed) giveKey(view, loaded);
          if (!failed) retryStep = 0;
          if (!failed && loaded != null && !loaded.startsWith("chrome-error")) view.setVisibility(View.VISIBLE);
          if (!failed && isLocalUrl(loaded) && ours(loaded)) notifyReady("http://" + Uri.parse(loaded).getHost() + ":" + Uri.parse(loaded).getPort() + "/");
          if (!failed && loaded != null && loaded.startsWith("https://") && !loaded.contains("/p/") && ours(loaded)) {
            setCur("paired", true);
            CookieManager.getInstance().flush();
            showingOffline = false;
            // 落到配对码页 = 这个地址的凭据不认：借别的地址的凭据重进一次；进了正经页面就把凭据抄给其它地址
            final String origin = originOf(loaded);
            view.evaluateJavascript("!!document.querySelector('script[src*=\"pair.js\"]')", v -> {
              if ("true".equals(v)) {
                if (!borrowedOnce && borrowDev(origin)) { borrowedOnce = true; view.reload(); }
              } else {
                borrowedOnce = false;
                spreadDev(origin);
                notifyReady(origin);
              }
            });
          }
        }
        @Override public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
          if (req == null || !req.isForMainFrame()) return;
          // 藏起 WebView 防露原始错误页，离线外壳就绪后由 checkServed 恢复
          mainNetErr = true;
          view.setVisibility(View.INVISIBLE);
          final String failedHost = req.getUrl() != null ? req.getUrl().getHost() : "";
          checkServed(view, failedHost, offlineTry, 0);
        }
      });
      // 长按图片：问一句「保存图片」，存进相册；页面里点了下载链接：直接存进「下载」（内嵌浏览器自己不带这两样）。
      // 先认内嵌浏览器的命中检测；它认不出的（右栏嵌着的页面、图上盖了一层的）由 App 自己数长按、按手指位置到页面里找图（PICK_IMAGE_JS）
      web.setOnLongClickListener(v -> {
        String src = hitImage(web);
        if (src == null) return false;
        offerSave(src);
        return true;
      });
      final long pressMs = ViewConfiguration.getLongPressTimeout();
      final int slop = ViewConfiguration.get(this).getScaledTouchSlop();
      final float[] down = new float[2];
      final Runnable press = () -> {
        if (web == null || hitImage(web) != null) return;   // 上面那条已经弹了
        float d = getResources().getDisplayMetrics().density;
        web.evaluateJavascript(PICK_IMAGE_JS + "(" + (down[0] / d) + "," + (down[1] / d) + ")", r -> {
          String src = "";
          try { src = new JSONArray("[" + r + "]").optString(0, ""); } catch (Exception ignored) { }
          if (src.startsWith("http") || src.startsWith("data:image/")) offerSave(src);
        });
      };
      web.setOnTouchListener((v, e) -> {
        switch (e.getActionMasked()) {
          case MotionEvent.ACTION_DOWN: down[0] = e.getX(); down[1] = e.getY(); main.removeCallbacks(press); if (e.getPointerCount() == 1) main.postDelayed(press, pressMs + 50); break;
          case MotionEvent.ACTION_MOVE: if (Math.abs(e.getX() - down[0]) > slop || Math.abs(e.getY() - down[1]) > slop) main.removeCallbacks(press); break;
          case MotionEvent.ACTION_POINTER_DOWN: case MotionEvent.ACTION_UP: case MotionEvent.ACTION_CANCEL: main.removeCallbacks(press); break;
          default: break;
        }
        return false;
      });
      web.setDownloadListener((link, ua, disposition, mime, length) -> saveToPhone(link, mime, disposition));
      web.setWebChromeClient(new WebChromeClient() {
        @Override public void onShowCustomView(View v, CustomViewCallback done) { showVideo(v, done); }
        @Override public void onHideCustomView() { hideVideo(); }
        @Override public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams params) {
          return chooseFiles(cb, params);
        }
        @Override public void onPermissionRequest(PermissionRequest req) {
          Uri from = req.getOrigin(), at = activeUrl == null || activeUrl.isEmpty() ? null : Uri.parse(activeUrl);
          if (!sameSite(from, at)) { req.deny(); return; }
          List<String> wantRes = new ArrayList<>(), needPerms = new ArrayList<>();
          for (String r : req.getResources()) {
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(r)) {
              wantRes.add(r);
              if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) needPerms.add(Manifest.permission.RECORD_AUDIO);
            } else if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) {
              wantRes.add(r);
              if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) needPerms.add(Manifest.permission.CAMERA);
            }
          }
          if (wantRes.isEmpty()) { req.deny(); return; }
          if (needPerms.isEmpty()) {
            req.grant(wantRes.toArray(new String[0]));
          } else {
            pendingPerm = req;
            pendingWebRes = wantRes.toArray(new String[0]);
            requestPermissions(needPerms.toArray(new String[0]), REQ_MIC);
          }
        }
        @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
          Uri from = origin == null ? null : Uri.parse(origin), at = activeUrl == null || activeUrl.isEmpty() ? null : Uri.parse(activeUrl);
          cb.invoke(origin, sameSite(from, at) && hasPerm("location"), false);
        }
      });
    }
    web.setBackgroundColor(dark ? Color.parseColor("#16171C") : Color.WHITE);
    // 上一页没打开时画面上还是那张错误页：换地址重开先别亮，等新页面载完（onPageFinished）再亮
    web.setVisibility(mainNetErr || mainHttpErr ? View.INVISIBLE : View.VISIBLE);
    hideVideo();
    root.removeAllViews();
    root.addView(web, new FrameLayout.LayoutParams(-1, -1));
    web.loadUrl(url);
  }

  // 网页 <input type=file>：只要图片、视频的弹系统照片选择器（一次能选多个的直接打开，不先问），别的走文件管理器并按 accept 筛；只选一张图时能直接拍
  private boolean chooseFiles(ValueCallback<Uri[]> cb, WebChromeClient.FileChooserParams params) {
    if (fileCb != null) fileCb.onReceiveValue(null);
    fileCb = cb;
    fileChooserPhoto = null;
    fileChooserPhotoUri = null;
    final FileAccept accept = FileAccept.of(params == null ? null : params.getAcceptTypes(), ext -> android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext));
    final boolean many = params != null && params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
    final Intent cam = accept.image ? cameraIntent() : null;
    try {
      if (cam != null && params != null && params.isCaptureEnabled()) { startActivityForResult(cam, REQ_FILE); return true; }
      if (!accept.media || accept.any || !hasPhotoPicker()) { openDocuments(accept, many, cam); return true; }
      if (!accept.other && (cam == null || many)) { openPhotos(accept, many); return true; }
      // 照片选择器里塞不进别的入口：先问一下从哪来
      final List<String> labels = new ArrayList<>();
      final List<Runnable> picks = new ArrayList<>();
      labels.add(Saver.t("照片和视频", "Photos and videos"));
      picks.add(() -> openPhotos(accept, many));
      if (cam != null) { labels.add(Saver.t("拍照", "Take photo")); picks.add(() -> startActivityForResult(cam, REQ_FILE)); }
      if (accept.other) { labels.add(Saver.t("其他文件", "Other files")); picks.add(() -> openDocuments(accept, many, null)); }
      final boolean[] chosen = { false };
      new AlertDialog.Builder(this)
        .setItems(labels.toArray(new String[0]), (d, w) -> {
          chosen[0] = true;
          if (fileCb != cb) return;
          try { picks.get(w).run(); } catch (Exception e) { dropChooser(); }
        })
        .setOnDismissListener(d -> { if (!chosen[0] && fileCb == cb) dropChooser(); })
        .show();
      return true;
    } catch (Exception e) {
      dropChooser();
      return true;
    }
  }
  private void dropChooser() {
    if (fileChooserPhoto != null) fileChooserPhoto.delete();
    ValueCallback<Uri[]> cb = fileCb;
    fileCb = null;
    fileChooserPhoto = null;
    fileChooserPhotoUri = null;
    if (cb != null) cb.onReceiveValue(null);
  }
  // 安卓 13 起自带；11、12 看 Google Play 系统更新有没有把它带下来
  private static boolean hasPhotoPicker() {
    if (Build.VERSION.SDK_INT >= 33) return true;
    return Build.VERSION.SDK_INT >= 30 && SdkExtensions.getExtensionVersion(Build.VERSION_CODES.R) >= 2;
  }
  private void openPhotos(FileAccept accept, boolean many) {
    Intent pick = new Intent(MediaStore.ACTION_PICK_IMAGES);
    if (accept.pickerType != null) pick.setType(accept.pickerType);
    if (many) pick.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MediaStore.getPickImagesMaxLimit());
    try { startActivityForResult(pick, REQ_FILE); }
    catch (ActivityNotFoundException e) { openDocuments(accept, many, null); }
  }
  private void openDocuments(FileAccept accept, boolean many, Intent cam) {
    Intent pick = documentIntent(Intent.ACTION_OPEN_DOCUMENT, accept, many);
    if (pick.resolveActivity(getPackageManager()) == null) pick = documentIntent(Intent.ACTION_GET_CONTENT, accept, many);
    Intent chooser = Intent.createChooser(pick, cam != null ? Saver.t("选文件或拍照", "Choose files or take photo") : Saver.t("选文件", "Choose files"));
    if (cam != null) chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, new Intent[] { cam });
    startActivityForResult(chooser, REQ_FILE);
  }
  private static Intent documentIntent(String action, FileAccept accept, boolean many) {
    Intent pick = new Intent(action);
    pick.addCategory(Intent.CATEGORY_OPENABLE);
    pick.setType(accept.mimes.length == 1 ? accept.mimes[0] : "*/*");
    if (accept.mimes.length > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, accept.mimes);
    pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, many);
    return pick;
  }
  // 「拍照」要有相机权限（清单里声明了相机，没授权系统不让拉起）
  private Intent cameraIntent() {
    if (!hasPerm("camera") || !getPackageManager().hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY)) return null;
    Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
    if (cam.resolveActivity(getPackageManager()) == null) return null;
    try {
      ShareFiles.cleanupOld(this);
      File photo = new File(ShareFiles.subDir(this, ShareFiles.DIR_CAMERA), "photo-" + System.currentTimeMillis() + ".jpg");
      Uri photoUri = ShareFiles.uriFor(this, ShareFiles.DIR_CAMERA, photo);
      cam.putExtra(MediaStore.EXTRA_OUTPUT, photoUri);
      cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
      cam.setClipData(ClipData.newRawUri("photo", photoUri));
      fileChooserPhoto = photo;
      fileChooserPhotoUri = photoUri;
      return cam;
    } catch (Exception e) { return null; }
  }
  private void remember(List<Uri> uris) {
    String host = uploadHost();
    synchronized (picked) {
      for (Uri u : uris) {
        String ref = "f" + Long.toString(System.currentTimeMillis(), 36) + "-" + (++pickSeq);
        picked.put(ref, u);
        pickedBy.put(ref, host);
      }
      java.util.Iterator<String> it = picked.keySet().iterator();
      while (picked.size() > 300 && it.hasNext()) { pickedBy.remove(it.next()); it.remove(); }
    }
  }

  // 任务归哪台电脑：配过对的用证书指纹；只走本机回环的（试用版经 adb reverse）用地址
  private String uploadHost() {
    if (!pin.isEmpty()) return pin;
    return isLocalUrl(activeUrl) ? Uri.parse(activeUrl).getEncodedAuthority() : "";
  }
  // 只往现在连着的这台电脑传：跟页面同一个来源，本机回环之外还得是配过对的地址
  private UploadEngine.Request uploadRequest(JSONObject o) {
    UploadEngine.Request r = new UploadEngine.Request();
    r.url = o.optString("url");
    r.method = o.optString("method", "POST");
    if (!r.method.matches("POST|PUT|DELETE")) throw new IllegalArgumentException("bad method");
    String url = r.url.replace("{nonce}", "0");
    Uri u = Uri.parse(url);
    if (r.url.length() > 4000 || u.getEncodedUserInfo() != null || !ours(url) || activeUrl == null || !sameSite(u, Uri.parse(activeUrl))) throw new IllegalArgumentException("bad url");
    try { new java.net.URL(url).toURI(); } catch (Exception e) { throw new IllegalArgumentException("bad url"); }
    JSONObject h = o.optJSONObject("headers");
    if (h != null) for (java.util.Iterator<String> it = h.keys(); it.hasNext(); ) {
      String k = it.next(), v = h.optString(k);
      if (!UploadEngine.headerOk(k, v)) throw new IllegalArgumentException("bad header");
      r.headers.put(k, v);
    }
    return r;
  }
  private JSONObject startUploads(JSONObject p) throws Exception {
    JSONArray items = p.optJSONArray("items");
    if (items == null || items.length() == 0) throw new IllegalArgumentException("missing items");
    String host = uploadHost();
    if (host.isEmpty()) throw new IllegalArgumentException("bad url");
    List<UploadEngine.Task> fresh = new ArrayList<>();
    List<String> uris = new ArrayList<>();
    for (int i = 0; i < items.length(); i++) {
      JSONObject it = items.optJSONObject(i);
      if (it == null) throw new IllegalArgumentException("missing items");
      Uri source;
      synchronized (picked) {
        source = picked.get(it.optString("ref"));
        if (!host.equals(pickedBy.get(it.optString("ref")))) source = null;
      }
      JSONObject what = source == null ? null : Uploads.describe(this, source);
      if (what == null) throw new IllegalArgumentException("bad ref");
      UploadEngine.Task t = new UploadEngine.Task();
      t.id = UploadEngine.nonce();
      t.host = host;
      t.pin = pin;
      t.uri = source.toString();
      t.name = what.optString("name");
      t.mime = what.optString("mime");
      t.size = what.optLong("size", -1);
      t.tag = it.optString("tag");
      t.data = it.optString("data");
      if (t.tag.length() > 200 || t.data.length() > 4000) throw new IllegalArgumentException("too large");
      UploadEngine.Request send = uploadRequest(it);
      t.send.url = send.url; t.send.method = send.method; t.send.headers.putAll(send.headers);
      JSONObject abort = it.optJSONObject("abort");
      if (abort != null) t.abort = uploadRequest(abort);
      t.giveUpMs = Math.max(10, Math.min(86400, it.optLong("giveUpSeconds", 1800))) * 1000;
      t.replyMs = Math.max(10, Math.min(3600, it.optLong("replySeconds", 120))) * 1000;
      // 这台电脑的几个地址：页面用的那个排最前，断了换着试
      t.origins.add(UploadEngine.originOf(new java.net.URL(t.send.url.replace("{nonce}", "0"))));
      if (!pin.isEmpty()) for (String o : pairOrigins()) {
        String origin = UploadEngine.originOf(new java.net.URL(o));
        if (!t.origins.contains(origin)) t.origins.add(origin);
      }
      fresh.add(t);
      uris.add(t.uri);
    }
    Uploads uploads = Uploads.get(this);
    uploads.add(fresh);
    if (!UploadService.start(this, uris)) {
      for (UploadEngine.Task t : fresh) { uploads.engine.cancel(t); uploads.remove(t); }
      throw new IllegalStateException("unavailable");
    }
    main.post(() -> { if (canAskNotify() && !prefs.getBoolean("asked_notify", false)) askNotify(); });
    JSONArray out = new JSONArray();
    for (UploadEngine.Task t : fresh) out.put(Uploads.view(t));
    return new JSONObject().put("tasks", out);
  }
  private JSONObject uploadBridge(String method, JSONObject p) {
    try {
      Uploads uploads = Uploads.get(this);
      switch (method) {
        case "upload.picked": {
          List<java.util.Map.Entry<String, Uri>> all;
          String host = uploadHost();
          synchronized (picked) {
            all = new ArrayList<>();
            for (java.util.Map.Entry<String, Uri> e : picked.entrySet()) if (host.equals(pickedBy.get(e.getKey()))) all.add(e);
          }
          JSONArray items = new JSONArray();
          for (java.util.Map.Entry<String, Uri> e : all) {
            JSONObject o = Uploads.describe(this, e.getValue());
            if (o != null) items.put(o.put("ref", e.getKey()));
          }
          return okRes(new JSONObject().put("items", items));
        }
        case "upload.start": return okRes(startUploads(p));
        case "upload.list": return okRes(new JSONObject().put("tasks", uploads.list(uploadHost(), p.optString("tag", ""))));
        default: {
          UploadEngine.Task t = uploads.find(p.optString("id", ""), uploadHost());
          if (t == null) return errRes("not found");
          if (method.equals("upload.cancel")) {
            uploads.cancel(t);
            if (uploads.busy()) UploadService.start(this, null);
          } else if (method.equals("upload.retry")) {
            uploads.retry(t);
            if (!UploadService.start(this, Collections.singletonList(t.uri))) return errRes("unavailable");
          } else if (!uploads.remove(t)) return errRes("still running");
          return okRes(new JSONObject().put("task", Uploads.view(t)));
        }
      }
    } catch (Exception e) { return errRes(e.getMessage()); }
  }

  private WebResourceResponse interceptLocalMedia(WebResourceRequest req) {
    if (req == null || req.getUrl() == null) return null;
    Uri u = req.getUrl();
    String path = u.getPath();
    if (path == null || !path.startsWith(LocalMedia.PATH_PREFIX)) return null;
    if (!ours(u.toString())) return null;
    String token = path.substring(LocalMedia.PATH_PREFIX.length());
    if (token.isEmpty() || token.indexOf('/') >= 0) return null;
    return LocalMedia.get(this).serve(token, uploadHost(), req.getMethod(), req.getRequestHeaders());
  }

  private String activeOrigin() {
    String a = activeUrl;
    if (a == null || a.isEmpty()) return "";
    try {
      Uri u = Uri.parse(a);
      int port = u.getPort();
      return u.getScheme() + "://" + u.getHost() + (port > 0 ? ":" + port : "");
    } catch (Exception e) { return ""; }
  }

  private JSONObject localBridge(String method, JSONObject p) {
    try {
      LocalMedia lm = LocalMedia.get(this);
      if ("local.net".equals(method)) return okRes(lm.netState());
      String host = uploadHost();
      if (host.isEmpty()) return errRes("bad host");
      switch (method) {
        case "local.keep":
          return okRes(lm.keep(host, p.optString("id", ""), p.optString("key", "")));
        case "local.open": {
          String origin = activeOrigin();
          if (origin.isEmpty()) return errRes("bad url");
          return okRes(lm.open(host, p.optString("key", ""), origin));
        }
        case "local.drop":
          return okRes(new JSONObject().put("dropped", lm.drop(host, p.optString("key", ""))));
        case "local.list":
          return okRes(lm.list(host));
        case "local.cancel": {
          JSONObject res = lm.cancel(host, p.optString("key", ""));
          return res == null ? errRes("not found") : okRes(res);
        }
        case "local.fetch": {
          String key = p.optString("key", "");
          String url = p.optString("url", "");
          String mime = p.optString("mime", "");
          boolean wifiOnly = p.optBoolean("wifiOnly", true);
          if (!LocalMediaEngine.validKey(key)) return errRes("bad key");
          Uri u = Uri.parse(url);
          if (url.isEmpty() || url.length() > 4000 || u.getEncodedUserInfo() != null || !ours(url) || activeUrl == null || !sameSite(u, Uri.parse(activeUrl))) {
            return errRes("bad url");
          }
          try { new java.net.URL(url).toURI(); } catch (Exception e) { return errRes("bad url"); }
          List<String> origins = new ArrayList<>();
          origins.add(UploadEngine.originOf(new java.net.URL(url)));
          if (!pin.isEmpty()) for (String o : pairOrigins()) {
            String origin = UploadEngine.originOf(new java.net.URL(o));
            if (!origins.contains(origin)) origins.add(origin);
          }
          return okRes(lm.fetch(host, pin, origins, key, url, mime, wifiOnly));
        }
        default:
          return errRes("unknown method: " + method);
      }
    } catch (Exception e) { return errRes(e.getMessage()); }
  }

  private void launchCameraCapture() {
    String reqId = pendingCamReqId;
    if (reqId == null) return;
    try {
      ShareFiles.cleanupOld(this);
      File photo = new File(ShareFiles.subDir(this, ShareFiles.DIR_CAMERA), "cap-" + System.currentTimeMillis() + ".jpg");
      Uri uri = ShareFiles.uriFor(this, ShareFiles.DIR_CAMERA, photo);
      Intent cam = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
      cam.putExtra(MediaStore.EXTRA_OUTPUT, uri);
      cam.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
      cam.setClipData(ClipData.newRawUri("photo", uri));
      pendingCamFile = photo;
      startActivityForResult(cam, REQ_CAMERA);
    } catch (Exception e) {
      pendingCamReqId = null;
      pendingCamFile = null;
      replyBridge(reqId, errRes(e.getMessage() != null ? e.getMessage() : "camera unavailable"));
    }
  }

  @Override protected void onActivityResult(int code, int result, Intent data) {
    if (code == REQ_CAMERA) {
      final String reqId = pendingCamReqId;
      final File photo = pendingCamFile;
      final int maxW = pendingCamMaxWidth;
      final int quality = pendingCamQuality;
      pendingCamReqId = null;
      pendingCamFile = null;
      if (reqId == null) return;
      if (result != RESULT_OK || photo == null || !photo.exists() || photo.length() == 0) {
        if (photo != null) photo.delete();
        replyBridge(reqId, errRes("cancelled"));
        return;
      }
      pool.execute(() -> {
        try {
          byte[] bytes;
          if (maxW > 0) {
            BitmapFactory.Options opts = new BitmapFactory.Options();
            opts.inJustDecodeBounds = true;
            BitmapFactory.decodeFile(photo.getAbsolutePath(), opts);
            int sample = 1;
            while (opts.outWidth > 0 && opts.outWidth / (sample * 2) >= maxW) sample *= 2;
            BitmapFactory.Options dec = new BitmapFactory.Options();
            dec.inSampleSize = sample;
            Bitmap bmp = BitmapFactory.decodeFile(photo.getAbsolutePath(), dec);
            if (bmp == null) throw new IllegalStateException("decode failed");
            if (bmp.getWidth() > maxW) {
              int nh = Math.max(1, Math.round((float) bmp.getHeight() * maxW / bmp.getWidth()));
              Bitmap scaled = Bitmap.createScaledBitmap(bmp, maxW, nh, true);
              if (scaled != bmp) bmp.recycle();
              bmp = scaled;
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            bmp.compress(Bitmap.CompressFormat.JPEG, quality, bos);
            bmp.recycle();
            bytes = bos.toByteArray();
          } else {
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            try (FileInputStream fis = new FileInputStream(photo)) {
              byte[] buf = new byte[64 * 1024];
              for (int n; (n = fis.read(buf)) > 0; ) bos.write(buf, 0, n);
            }
            bytes = bos.toByteArray();
          }
          JSONObject res = new JSONObject();
          res.put("name", photo.getName());
          res.put("mime", "image/jpeg");
          res.put("size", bytes.length);
          res.put("dataUrl", "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP));
          replyBridge(reqId, okRes(res));
        } catch (Exception e) {
          replyBridge(reqId, errRes(e.getMessage()));
        } finally {
          photo.delete();
        }
      });
      return;
    }
    if (code != REQ_FILE || fileCb == null) return;
    ValueCallback<Uri[]> cb = fileCb;
    File camFile = fileChooserPhoto;
    Uri camUri = fileChooserPhotoUri;
    fileCb = null;
    fileChooserPhoto = null;
    fileChooserPhotoUri = null;
    if (result != RESULT_OK) {
      if (camFile != null) camFile.delete();
      cb.onReceiveValue(null);
      return;
    }
    List<Uri> uris = new ArrayList<>();
    if (data != null) {
      ClipData clip = data.getClipData();
      if (clip != null) {
        for (int i = 0; i < clip.getItemCount(); i++) {
          Uri u = clip.getItemAt(i).getUri();
          if (u != null) uris.add(u);
        }
      } else if (data.getData() != null) {
        uris.add(data.getData());
      }
    }
    if (uris.isEmpty() && camFile != null && camUri != null && camFile.exists() && camFile.length() > 0) {
      uris.add(camUri);
    } else if (camFile != null && camFile.length() == 0) {
      camFile.delete();
    }
    remember(uris);
    cb.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
  }

  @Override public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
    if (code == REQ_NOTIFY) { Notify.apply(this); tellNotify(); return; }   // 提词浮窗：给不给都照样浮
    if (code == REQ_CAM_PERM) {
      waitingCamPermForCapture = false;
      if (hasPerm("camera")) {
        launchCameraCapture();
      } else {
        String reqId = pendingCamReqId;
        pendingCamReqId = null;
        replyBridge(reqId, errRes("permission_denied"));
      }
      return;
    }
    if (code == REQ_BRIDGE_PERM) {
      String reqId = pendingPermReqId, name = pendingPermName;
      pendingPermReqId = null; pendingPermName = null;
      boolean ok = hasPerm(name);
      if ("notify".equals(name) || "notifications".equals(name)) { Notify.apply(this); tellNotify(); }
      JSONObject o = new JSONObject();
      try { o.put("name", name == null ? "" : name); o.put("granted", ok); } catch (Exception ignored) { }
      replyBridge(reqId, okRes(o));
      return;
    }
    if (code != REQ_MIC || pendingPerm == null) return;
    PermissionRequest req = pendingPerm;
    String[] want = pendingWebRes != null ? pendingWebRes : new String[] { PermissionRequest.RESOURCE_AUDIO_CAPTURE };
    pendingPerm = null; pendingWebRes = null;
    boolean allOk = res.length > 0;
    for (int r : res) if (r != PackageManager.PERMISSION_GRANTED) allOk = false;
    if (allOk) req.grant(want);
    else req.deny();
  }

  // 页面里的视频按了全屏：播放器交来一块画面，盖在最上面，借页面全屏那套藏系统栏、跟着重力转；退出时还原成原来是不是全屏
  private View videoView;
  private WebChromeClient.CustomViewCallback videoDone;
  private boolean fullBefore;
  private void showVideo(View v, WebChromeClient.CustomViewCallback done) {
    if (videoView != null) { done.onCustomViewHidden(); return; }
    videoView = v; videoDone = done; fullBefore = full;
    v.setBackgroundColor(Color.BLACK);
    root.addView(v, new FrameLayout.LayoutParams(-1, -1));
    if (!full) setFull(true);
  }
  private void hideVideo() {
    if (videoView == null) return;
    View v = videoView; WebChromeClient.CustomViewCallback done = videoDone;
    videoView = null; videoDone = null;
    root.removeView(v);
    if (!fullBefore) setFull(false);
    done.onCustomViewHidden();
  }

  @Override public void onBackPressed() {
    if (videoView != null) { hideVideo(); return; }
    if (web != null && web.getParent() == root) {
      web.evaluateJavascript(
        "(() => { if (typeof window.catboxBack === 'function' && window.catboxBack()) return '1'; const d = document.querySelector('dialog[open]'); if (d) { d.close(); return '1'; } const m = document.getElementById('menu'); if (m && !m.hidden) { m.hidden = true; return '1'; } return ''; })()",
        v -> {
          if ("\"1\"".equals(v)) return;
          if (web != null && web.canGoBack()) web.goBack();
          else MainActivity.super.onBackPressed();
        });
      return;
    }
    super.onBackPressed();
  }

  private int dp(float n) { return Math.round(n * getResources().getDisplayMetrics().density); }
}
