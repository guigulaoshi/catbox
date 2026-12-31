package local.catbox.workbench;

import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.os.Build;
import android.os.SystemClock;

// 收音走蓝牙耳机：系统默认总用手机自带的麦克风，要先把通话线路切到耳机，之后打开的麦克风才是耳机的。
// 线路开着时耳机里放的声音会变差，录完马上切回去。不要蓝牙权限；没连带麦克风的耳机就什么都不动
final class Headset {
  private static final long WAIT_MS = 2500;
  private final AudioManager am;
  private final Context app;
  private boolean held;

  Headset(Context c) { app = c.getApplicationContext(); am = (AudioManager) app.getSystemService(Context.AUDIO_SERVICE); }

  static boolean blue(AudioDeviceInfo d) { return d.getType() == AudioDeviceInfo.TYPE_BLUETOOTH_SCO || (Build.VERSION.SDK_INT >= 31 && d.getType() == AudioDeviceInfo.TYPE_BLE_HEADSET); }
  static String nameOf(AudioDeviceInfo d) { CharSequence n = d.getProductName(); return n == null || n.toString().equals(Build.MODEL) ? "" : n.toString(); }

  private AudioDeviceInfo find() {
    AudioDeviceInfo found = null;
    if (Build.VERSION.SDK_INT >= 31) {
      for (AudioDeviceInfo d : am.getAvailableCommunicationDevices()) if (blue(d) && (found == null || d.getType() == AudioDeviceInfo.TYPE_BLE_HEADSET)) found = d;
    } else {
      for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) if (blue(d)) found = d;
    }
    return found;
  }

  // 只看连没连着带麦克风的耳机：回名字（可能是空的），没有回 null。不动线路，不影响正在放的声音
  String peek() {
    AudioDeviceInfo d = am == null ? null : find();
    return d == null ? null : nameOf(d);
  }

  // 切到耳机，等线路真通了再回；回耳机的名字（可能是空的），没有耳机或没切成回 null。会等一两秒，别在主线程调
  synchronized String take() {
    if (am == null) return null;
    AudioDeviceInfo found = find();
    if (found == null) return null;
    if (Build.VERSION.SDK_INT >= 31) {
      if (!am.setCommunicationDevice(found)) return null;
    } else {
      if (!am.isBluetoothScoAvailableOffCall()) return null;
      am.startBluetoothSco();
      am.setBluetoothScoOn(true);
    }
    held = true;
    for (long end = SystemClock.elapsedRealtime() + WAIT_MS; SystemClock.elapsedRealtime() < end; SystemClock.sleep(50)) if (ready(found)) return nameOf(found);
    drop();
    return null;
  }

  private boolean ready(AudioDeviceInfo want) {
    if (Build.VERSION.SDK_INT >= 31) {
      AudioDeviceInfo now = am.getCommunicationDevice();
      if (now == null || now.getType() != want.getType()) return false;
      if (want.getType() != AudioDeviceInfo.TYPE_BLUETOOTH_SCO) return true;
    }
    Intent i = app.registerReceiver(null, new IntentFilter(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED));
    return i != null && i.getIntExtra(AudioManager.EXTRA_SCO_AUDIO_STATE, -1) == AudioManager.SCO_AUDIO_STATE_CONNECTED;
  }

  synchronized void drop() {
    if (!held || am == null) return;
    held = false;
    try {
      if (Build.VERSION.SDK_INT >= 31) am.clearCommunicationDevice();
      else { am.setBluetoothScoOn(false); am.stopBluetoothSco(); }
    } catch (Exception ignored) { }
  }
}
