package org.json;
public class JSONArray {
  final java.util.List<Object> list = new java.util.ArrayList<>();
  public JSONArray() { }
  public JSONArray(java.util.Collection<?> c) { list.addAll(c); }
  public JSONArray(String text) { list.addAll(((JSONArray) JSONObject.read(text, new int[] { 0 })).list); }
  public JSONArray put(Object o) { list.add(o); return this; }
  public int length() { return list.size(); }
  public JSONObject getJSONObject(int i) { return (JSONObject) list.get(i); }
  public String getString(int i) { return list.get(i).toString(); }
  @Override public String toString() { StringBuilder s = new StringBuilder(); JSONObject.write(s, this); return s.toString(); }
}
