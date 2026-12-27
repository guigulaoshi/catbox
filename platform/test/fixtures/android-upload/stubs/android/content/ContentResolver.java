package android.content;
import android.net.Uri;
public class ContentResolver {
  public static final java.util.List<String> released = new java.util.ArrayList<>();
  public java.io.InputStream openInputStream(Uri u) throws java.io.IOException { return new java.io.FileInputStream(u.toString()); }
  public android.database.Cursor query(Uri u, String[] p, String s, String[] a, String o) { return null; }
  public android.os.ParcelFileDescriptor openFileDescriptor(Uri u, String mode) { return null; }
  public String getType(Uri u) { return null; }
  public void takePersistableUriPermission(Uri u, int flags) { }
  public void releasePersistableUriPermission(Uri u, int flags) { released.add(u.toString()); }
}
