package android.util;
public final class Log { public static int w(String tag, String msg, Throwable e) { throw new AssertionError(msg, e); } }
