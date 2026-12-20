package com.sidetool.moa.android.apk;

import android.content.SharedPreferences;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CopyOnWriteArraySet;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Process-local SharedPreferences. The only durable state is a bounded package-private JSON snapshot. */
final class MemoryPreferences implements SharedPreferences {
    private final Map<String, Object> data = new HashMap<>();
    private final Set<OnSharedPreferenceChangeListener> listeners = new CopyOnWriteArraySet<>();

    MemoryPreferences(JSONObject saved) throws JSONException {
        if (saved == null) return;
        for (var keys = saved.keys(); keys.hasNext();) {
            String key = keys.next();
            Object value = saved.get(key);
            if (value instanceof JSONArray) {
                var array = (JSONArray) value;
                Set<String> set = new HashSet<>();
                for (int i = 0; i < array.length(); i++) set.add(array.getString(i));
                value = set;
            }
            data.put(key, value);
        }
    }

    public synchronized Map<String, ?> getAll() { return new HashMap<>(data); }
    public synchronized String getString(String key, String fallback) { return (String) data.getOrDefault(key, fallback); }
    @SuppressWarnings("unchecked")
    public synchronized Set<String> getStringSet(String key, Set<String> fallback) {
        return (Set<String>) data.getOrDefault(key, fallback);
    }
    public synchronized int getInt(String key, int fallback) { return ((Number) data.getOrDefault(key, fallback)).intValue(); }
    public synchronized long getLong(String key, long fallback) { return ((Number) data.getOrDefault(key, fallback)).longValue(); }
    public synchronized float getFloat(String key, float fallback) { return ((Number) data.getOrDefault(key, fallback)).floatValue(); }
    public synchronized boolean getBoolean(String key, boolean fallback) { return (Boolean) data.getOrDefault(key, fallback); }
    public synchronized boolean contains(String key) { return data.containsKey(key); }
    public void registerOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) { listeners.add(listener); }
    public void unregisterOnSharedPreferenceChangeListener(OnSharedPreferenceChangeListener listener) { listeners.remove(listener); }

    public Editor edit() {
        return new Editor() {
            private final Map<String, Object> writes = new HashMap<>();
            private boolean reset;
            public Editor putString(String key, String value) { writes.put(key, value); return this; }
            public Editor putStringSet(String key, Set<String> value) { writes.put(key, value == null ? null : new HashSet<>(value)); return this; }
            public Editor putInt(String key, int value) { writes.put(key, value); return this; }
            public Editor putLong(String key, long value) { writes.put(key, value); return this; }
            public Editor putFloat(String key, float value) { writes.put(key, value); return this; }
            public Editor putBoolean(String key, boolean value) { writes.put(key, value); return this; }
            public Editor remove(String key) { writes.put(key, null); return this; }
            public Editor clear() { reset = true; return this; }
            public boolean commit() {
                var changed = new HashSet<>(writes.keySet());
                synchronized (MemoryPreferences.this) {
                    if (reset) data.clear();
                    writes.forEach((key, value) -> {
                        if (value == null) data.remove(key);
                        else data.put(key, value);
                    });
                    writes.clear();
                    reset = false;
                }
                for (String key : changed) for (var listener : listeners)
                    listener.onSharedPreferenceChanged(MemoryPreferences.this, key);
                return true;
            }
            public void apply() { commit(); }
        };
    }
}
