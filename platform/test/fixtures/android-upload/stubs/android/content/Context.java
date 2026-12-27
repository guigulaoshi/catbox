package android.content;
public class Context {
  public final java.io.File files;
  private final ContentResolver resolver = new ContentResolver();
  public Context(java.io.File files) { this.files = files; }
  public Context getApplicationContext() { return this; }
  public java.io.File getFilesDir() { return files; }
  public ContentResolver getContentResolver() { return resolver; }
}
