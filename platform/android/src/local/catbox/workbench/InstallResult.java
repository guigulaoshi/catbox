package local.catbox.workbench;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

// 系统安装器报来的更新结果。不导出：别的 App 发不进来，里面带的确认框 Intent 才敢打开
public final class InstallResult extends BroadcastReceiver {
  @Override public void onReceive(Context ctx, Intent intent) {
    Updater u = Updater.live;
    if (u != null) u.onInstallResult(intent);
  }
}
