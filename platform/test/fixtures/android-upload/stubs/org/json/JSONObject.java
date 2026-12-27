package org.json;

// 单测用的最小实现：只有上传清单用到的那几样（真机上是系统自带的 org.json）
public class JSONObject {
  final java.util.LinkedHashMap<String, Object> map = new java.util.LinkedHashMap<>();
  public JSONObject() { }
  public JSONObject put(String k, Object v) { map.put(k, v); return this; }
  public JSONObject put(String k, long v) { map.put(k, v); return this; }
  public JSONObject put(String k, int v) { map.put(k, (long) v); return this; }
  public JSONObject put(String k, boolean v) { map.put(k, v); return this; }
  public String optString(String k) { return optString(k, ""); }
  public String optString(String k, String d) { Object v = map.get(k); return v == null ? d : v.toString(); }
  public String getString(String k) { Object v = map.get(k); if (v == null) throw new RuntimeException("no " + k); return v.toString(); }
  public long optLong(String k) { return optLong(k, 0); }
  public long optLong(String k, long d) { Object v = map.get(k); return v instanceof Number ? ((Number) v).longValue() : d; }
  public int optInt(String k) { return (int) optLong(k, 0); }
  public boolean optBoolean(String k) { return Boolean.TRUE.equals(map.get(k)); }
  public JSONObject optJSONObject(String k) { Object v = map.get(k); return v instanceof JSONObject ? (JSONObject) v : null; }
  public JSONObject getJSONObject(String k) { JSONObject o = optJSONObject(k); if (o == null) throw new RuntimeException("no " + k); return o; }
  public JSONArray optJSONArray(String k) { Object v = map.get(k); return v instanceof JSONArray ? (JSONArray) v : null; }
  public java.util.Iterator<String> keys() { return map.keySet().iterator(); }

  @Override public String toString() { StringBuilder s = new StringBuilder(); write(s, this); return s.toString(); }
  static void write(StringBuilder s, Object v) {
    if (v instanceof JSONObject) {
      s.append('{'); String sep = "";
      for (java.util.Map.Entry<String, Object> e : ((JSONObject) v).map.entrySet()) { s.append(sep); write(s, e.getKey()); s.append(':'); write(s, e.getValue()); sep = ","; }
      s.append('}');
    } else if (v instanceof JSONArray) {
      s.append('['); String sep = "";
      for (Object o : ((JSONArray) v).list) { s.append(sep); write(s, o); sep = ","; }
      s.append(']');
    } else if (v instanceof String) {
      s.append('"');
      for (char c : ((String) v).toCharArray()) { if (c == '"' || c == '\\') s.append('\\').append(c); else if (c < 0x20) s.append(String.format("\\u%04x", (int) c)); else s.append(c); }
      s.append('"');
    } else s.append(v);
  }

  static Object read(String t, int[] at) {
    char c = t.charAt(at[0]);
    if (c == '{') {
      JSONObject o = new JSONObject();
      at[0]++;
      while (t.charAt(at[0]) != '}') { String k = (String) read(t, at); at[0]++; o.map.put(k, read(t, at)); if (t.charAt(at[0]) == ',') at[0]++; }
      at[0]++;
      return o;
    }
    if (c == '[') {
      JSONArray a = new JSONArray();
      at[0]++;
      while (t.charAt(at[0]) != ']') { a.list.add(read(t, at)); if (t.charAt(at[0]) == ',') at[0]++; }
      at[0]++;
      return a;
    }
    if (c == '"') {
      StringBuilder s = new StringBuilder();
      for (at[0]++; t.charAt(at[0]) != '"'; at[0]++) {
        char x = t.charAt(at[0]);
        if (x != '\\') { s.append(x); continue; }
        x = t.charAt(++at[0]);
        if (x == 'u') { s.append((char) Integer.parseInt(t.substring(at[0] + 1, at[0] + 5), 16)); at[0] += 4; }
        else s.append(x);
      }
      at[0]++;
      return s.toString();
    }
    int from = at[0];
    while (at[0] < t.length() && ",]}".indexOf(t.charAt(at[0])) < 0) at[0]++;
    String w = t.substring(from, at[0]);
    return w.equals("true") ? Boolean.TRUE : w.equals("false") ? Boolean.FALSE : w.equals("null") ? null : (Object) Long.parseLong(w);
  }
}
