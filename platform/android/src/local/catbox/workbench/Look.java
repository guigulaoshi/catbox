package local.catbox.workbench;

import java.util.Locale;

/** 上次在网页里用的深浅色和语言：一打开、连不上电脑时网页还没来，照它画；没记过的照系统。 */
final class Look {
  static final String MODE = "look.mode", LANG = "look.lang";   // 记在 prefs「catbox」里的键
  static volatile String lang = "";   // App.onCreate 读出来；前台服务、通知也用它

  static boolean knownMode(String m) { return "dark".equals(m) || "light".equals(m) || "system".equals(m); }
  static boolean knownLang(String l) { return "zh".equals(l) || "en".equals(l); }
  static boolean dark(String mode, boolean systemDark) { return "dark".equals(mode) || (!"light".equals(mode) && systemDark); }
  static boolean zh() { return knownLang(lang) ? "zh".equals(lang) : Locale.getDefault().getLanguage().startsWith("zh"); }
}
