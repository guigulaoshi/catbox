package local.catbox.workbench;

import android.app.Application;

/** 进程一起来就读出记着的语言：界面、通知、前台服务谁先起都一样。 */
public final class App extends Application {
  @Override public void onCreate() {
    super.onCreate();
    Look.lang = getSharedPreferences("catbox", MODE_PRIVATE).getString(Look.LANG, "");
  }
}
