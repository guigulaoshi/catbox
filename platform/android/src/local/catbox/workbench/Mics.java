package local.catbox.workbench;

import android.content.Context;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.AudioRecordingConfiguration;
import android.media.MediaRecorder;
import android.os.SystemClock;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;

// 现在接着哪些麦克风、这一刻真在用哪个：网页自己的列表只有能打电话的设备，只收音的 USB 接收器不在里面。只看，不切线路。
// kind：own 手机自带、blue 蓝牙（认法同 Headset）、wire 插线和 USB 的；电话、回声参考、内录这类不算
final class Mics {
  private static final long WAIT_MS = 1500;
  private final AudioManager am;

  Mics(Context c) { am = (AudioManager) c.getApplicationContext().getSystemService(Context.AUDIO_SERVICE); }

  private static String kindOf(AudioDeviceInfo d) {
    if (Headset.blue(d)) return "blue";
    switch (d.getType()) {
      case AudioDeviceInfo.TYPE_BUILTIN_MIC: return "own";
      case AudioDeviceInfo.TYPE_USB_DEVICE: case AudioDeviceInfo.TYPE_USB_HEADSET: case AudioDeviceInfo.TYPE_USB_ACCESSORY: case AudioDeviceInfo.TYPE_WIRED_HEADSET: return "wire";
      default: return "";
    }
  }
  private static JSONObject say(AudioDeviceInfo d) throws org.json.JSONException { return new JSONObject().put("kind", kindOf(d)).put("name", Headset.nameOf(d)); }

  // 同一类同名的只列一个（手机自带的常有好几个孔）
  JSONArray list() throws org.json.JSONException {
    JSONArray out = new JSONArray();
    if (am == null) return out;
    java.util.HashSet<String> seen = new java.util.HashSet<>();
    for (AudioDeviceInfo d : am.getDevices(AudioManager.GET_DEVICES_INPUTS)) {
      if (kindOf(d).isEmpty()) continue;
      JSONObject x = say(d);
      if (seen.add(x.toString())) out.put(x);
    }
    return out;
  }

  // 刚开录可能还没登记上，最多等一秒半。系统不说哪条是谁的：别的 App 在后台录的会被静音，不算；剩下的说法不一就当说不准，回 null。会等，别在主线程调
  JSONObject now() throws org.json.JSONException {
    if (am == null) return null;
    for (long end = SystemClock.elapsedRealtime() + WAIT_MS; ; SystemClock.sleep(50)) {
      JSONObject got = null;
      boolean mixed = false;
      List<AudioRecordingConfiguration> all = am.getActiveRecordingConfigurations();
      for (AudioRecordingConfiguration c : all) {
        AudioDeviceInfo d = c.getAudioDevice();
        if (c.isClientSilenced() || !voice(c.getClientAudioSource()) || d == null || kindOf(d).isEmpty()) continue;
        JSONObject x = say(d);
        if (got != null && !got.toString().equals(x.toString())) mixed = true;
        got = x;
      }
      if (got != null) return mixed ? null : got;
      if (SystemClock.elapsedRealtime() >= end) return null;
    }
  }
  private static boolean voice(int source) {
    return source == MediaRecorder.AudioSource.DEFAULT || source == MediaRecorder.AudioSource.MIC || source == MediaRecorder.AudioSource.CAMCORDER
      || source == MediaRecorder.AudioSource.VOICE_RECOGNITION || source == MediaRecorder.AudioSource.VOICE_COMMUNICATION || source == MediaRecorder.AudioSource.UNPROCESSED;
  }
}
