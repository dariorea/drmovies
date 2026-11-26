
package com.dariorea.drmovies

import android.content.Intent
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.JSObject
import com.getcapacitor.annotation.CapacitorPlugin

@CapacitorPlugin(name = "NativePlayer")
class NativePlayerPlugin : Plugin() {

    companion object {
        var instance: NativePlayerPlugin? = null
            private set
    }

    @PluginMethod
    fun play(call: PluginCall) {
        val url = call.getString("url")

        if (url.isNullOrBlank()) {
            call.reject("La URL del video es obligatoria")
            return
        }

        instance = this

        try {
            val intent = Intent(context, NativePlayerActivity::class.java).apply {
                putExtra("video_url", url)
                putExtra("video_title", call.getString("title") ?: "DRMovies")
            }

            activity.startActivity(intent)
            call.resolve()

        } catch (error: Exception) {
            call.reject(
                "No se pudo abrir el reproductor nativo",
                error
            )
        }
    }

    fun emitPlayerEvent(eventName: String, data: JSObject) {
        notifyListeners(eventName, data)
    }
}

