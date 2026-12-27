package android.webkit;
public class CookieManager {
  public static CookieManager getInstance() { return new CookieManager(); }
  public String getCookie(String url) { return "catbox_dev=secret"; }
}
