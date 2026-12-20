package com.sidetool.moa.android.apk

import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import androidx.preference.*
import eu.kanade.tachiyomi.animesource.ConfigurableAnimeSource
import eu.kanade.tachiyomi.animesource.online.AnimeHttpSource
import org.json.JSONArray
import org.json.JSONObject

internal class GuestApplication(context: Context, private val state: JSONObject) : Application() {
    private val stores = mutableMapOf<String, MemoryPreferences>()
    init { attachBaseContext(context) }
    override fun getApplicationContext(): Context = this

    @Synchronized
    override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences {
        val key = name ?: "null"
        return stores.getOrPut(key) { MemoryPreferences(state.optJSONObject(key)) }
    }

    @Synchronized
    fun exportState(): JSONObject {
        for ((name, prefs) in stores) state.put(name, JSONObject(prefs.all))
        return state
    }

    private fun PreferenceGroup.fields(): List<Preference> = (0 until preferenceCount).flatMap {
        val child = getPreference(it)
        when {
            !child.isVisible -> emptyList()
            child is PreferenceGroup -> child.fields()
            child.hasKey() && (child is TwoStatePreference || child is EditTextPreference ||
                child is ListPreference || child is MultiSelectListPreference) -> listOf(child)
            else -> emptyList()
        }
    }

    private fun Preference.descriptor(): JSONObject {
        val row = JSONObject().put("key", key).put("disabled", !isEnabled)
            .put("title", (title?.toString() ?: key).take(512))
        fun choices(labels: Array<out CharSequence>, values: Array<out CharSequence>) {
            require(labels.size == values.size && labels.size <= 128)
            row.put("choices", JSONArray(labels.mapIndexed { i, label ->
                JSONObject().put("label", label.toString().take(512)).put("value", values[i].toString())
            }))
        }
        when (this) {
            is TwoStatePreference -> row.put("kind", "boolean").put("value", isChecked)
            is EditTextPreference -> row.put("kind", "text").put("value", text ?: "")
            is ListPreference -> {
                choices(entries ?: emptyArray(), entryValues ?: emptyArray())
                row.put("kind", "select").put("value", value ?: "")
            }
            is MultiSelectListPreference -> {
                choices(entries ?: emptyArray(), entryValues ?: emptyArray())
                row.put("kind", "multi-select").put("value", JSONArray(values.toList()))
            }
        }
        return row
    }

    fun settings(source: AnimeHttpSource, changes: JSONObject?): JSONArray {
        if (source !is ConfigurableAnimeSource) {
            require(changes == null)
            return JSONArray()
        }
        // AndroidX exposes no Activity-free factory for a preference screen.
        @android.annotation.SuppressLint("RestrictedApi")
        val manager = PreferenceManager(this)
        manager.sharedPreferencesName = "source_${source.id}"
        val screen = manager.createPreferenceScreen(this)
        source.setupPreferenceScreen(screen)
        val fields = screen.fields()
        require(fields.size <= 128 && fields.distinctBy { it.key }.size == fields.size)
        if (changes != null) {
            for (key in changes.keys()) {
                val field = fields.single { it.key == key }
                require(field.isEnabled && field.isVisible)
                val proposed = changes.get(key)
                val value = if (proposed is JSONArray) {
                    (0 until proposed.length()).map { proposed.getString(it) }.toSet()
                } else proposed
                require(field.callChangeListener(value))
                when (field) {
                    is TwoStatePreference -> field.isChecked = value as Boolean
                    is EditTextPreference -> field.text = value as String
                    is ListPreference -> {
                        require(field.findIndexOfValue(value as String) >= 0)
                        field.value = value
                    }
                    is MultiSelectListPreference -> {
                        val selected = (value as Set<*>).map { it as String }.toSet()
                        require(field.entryValues.map { it.toString() }.containsAll(selected))
                        field.values = selected
                    }
                }
            }
        }
        return JSONArray(fields.map { it.descriptor() })
    }
}
