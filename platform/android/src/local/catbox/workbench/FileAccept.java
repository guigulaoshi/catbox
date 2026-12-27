package local.catbox.workbench;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.function.Function;

// 网页 <input type=file> 的 accept 该用哪种选法。只要图片、视频的走系统照片选择器；别的走文件管理器，并把类型带过去筛选。
final class FileAccept {
  final boolean media;        // accept 里有图片或视频
  final boolean other;        // 还有别的类型（或没限定）
  final boolean any;          // 没限定类型（含认不出的扩展名：宁可不筛，不能把要选的文件藏掉）
  final boolean image;        // 允许图片（附带「拍照」看它）
  final String pickerType;    // 照片选择器的类型；null = 图片和视频都要
  final String[] mimes;       // 文件管理器的类型清单；any 时为空

  private FileAccept(boolean media, boolean other, boolean any, boolean image, String pickerType, String[] mimes) {
    this.media = media; this.other = other; this.any = any; this.image = image; this.pickerType = pickerType; this.mimes = mimes;
  }

  // byExt：扩展名（不带点）→ MIME，认不出回 null
  static FileAccept of(String[] accepts, Function<String, String> byExt) {
    LinkedHashSet<String> types = new LinkedHashSet<>();
    boolean any = false;
    if (accepts != null) for (String entry : accepts) {
      if (entry == null) continue;
      for (String raw : entry.split(",")) {
        String a = raw.trim().toLowerCase(Locale.ROOT);
        if (a.isEmpty()) continue;
        if (a.startsWith(".")) { String m = byExt.apply(a.substring(1)); if (m == null) any = true; else types.add(m); }
        else if (a.equals("*/*") || a.indexOf('/') < 1) any = true;
        else types.add(a);
      }
    }
    if (types.isEmpty()) any = true;
    List<String> images = new ArrayList<>(), videos = new ArrayList<>();
    boolean other = any;
    for (String t : types) {
      if (t.startsWith("image/")) images.add(t);
      else if (t.startsWith("video/")) videos.add(t);
      else other = true;
    }
    String pickerType = null;
    if (videos.isEmpty() && !images.isEmpty()) pickerType = images.size() == 1 ? images.get(0) : "image/*";
    else if (images.isEmpty() && !videos.isEmpty()) pickerType = videos.size() == 1 ? videos.get(0) : "video/*";
    boolean media = !images.isEmpty() || !videos.isEmpty();
    return new FileAccept(media, other, any, any || !images.isEmpty(), pickerType, any ? new String[0] : types.toArray(new String[0]));
  }
}
