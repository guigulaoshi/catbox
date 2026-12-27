package android.database;
public interface Cursor extends AutoCloseable {
  boolean moveToFirst(); boolean isNull(int i); String getString(int i); long getLong(int i);
  @Override void close();
}
