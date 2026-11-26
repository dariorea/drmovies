
package com.dariorea.drmovies

import android.os.Bundle
import android.util.Log
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.PlayerView
import com.getcapacitor.JSObject

class NativePlayerActivity : ComponentActivity() {

    companion object {
        private const val TAG = "DRMoviesPlayer"
    }

    private var player: ExoPlayer? = null
    private var playerView: PlayerView? = null

    private var videoUrl: String? = null
    private var videoTitle = "DRMovies"

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        videoUrl = intent.getStringExtra("video_url")
        videoTitle = intent.getStringExtra("video_title") ?: "DRMovies"

        if (videoUrl.isNullOrBlank()) {
            finish()
            return
        }

        title = videoTitle

        playerView = PlayerView(this).apply {
            useController = true
            keepScreenOn = true
            isFocusable = true
            isFocusableInTouchMode = true
        }

        setContentView(playerView)

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    finish()
                }
            }
        )
    }

    override fun onStart() {
        super.onStart()

        if (player == null && !videoUrl.isNullOrBlank()) {
            initializePlayer()
        }
    }

    override fun onStop() {
        releasePlayer()
        super.onStop()
    }

    override fun onDestroy() {
        releasePlayer()
        super.onDestroy()
    }

    private fun initializePlayer() {
        val url = videoUrl ?: return

        try {
            val exoPlayer = ExoPlayer.Builder(this).build()

            player = exoPlayer
            playerView?.player = exoPlayer

            exoPlayer.addListener(object : Player.Listener {

                override fun onPlaybackStateChanged(playbackState: Int) {
                    val state = when (playbackState) {
                        Player.STATE_BUFFERING -> "buffering"
                        Player.STATE_READY -> "ready"
                        Player.STATE_ENDED -> "ended"
                        else -> "idle"
                    }

                    emitEvent("playbackState", state)

                    if (playbackState == Player.STATE_ENDED) {
                        emitEvent("playbackEnded")
                    }

                    Log.d(TAG, "Estado: $state")
                }

                override fun onIsPlayingChanged(isPlaying: Boolean) {
                    emitEvent(
                        "playbackState",
                        if (isPlaying) "playing" else "paused"
                    )
                }

                override fun onPlayerError(error: PlaybackException) {
                    Log.e(TAG, "Error de reproducción", error)

                    val data = JSObject().apply {
                        put("message", error.message ?: "Error desconocido")
                        put("errorCode", error.errorCode)
                        put("errorCodeName", error.errorCodeName)
                    }

                    emitEvent("playbackError", data)
                }
            })

            val mediaItem = MediaItem.Builder()
                .setUri(url)
                .setMediaMetadata(
                    MediaMetadata.Builder()
                        .setTitle(videoTitle)
                        .build()
                )
                .build()

            exoPlayer.setMediaItem(mediaItem)
            exoPlayer.prepare()
            exoPlayer.playWhenReady = true

            Log.d(TAG, "Iniciando reproducción: $videoTitle")

        } catch (error: Exception) {
            Log.e(TAG, "No se pudo inicializar el reproductor", error)

            val data = JSObject().apply {
                put("message", error.message ?: "Error de inicialización")
            }

            emitEvent("playbackError", data)
            releasePlayer()
        }
    }

    private fun emitEvent(eventName: String, state: String) {
        val data = JSObject().apply {
            put("state", state)
            put("title", videoTitle)
        }

        NativePlayerPlugin.instance?.emitPlayerEvent(eventName, data)
    }

    private fun emitEvent(eventName: String) {
        val data = JSObject().apply {
            put("title", videoTitle)
        }

        NativePlayerPlugin.instance?.emitPlayerEvent(eventName, data)
    }

    private fun emitEvent(eventName: String, data: JSObject) {
        NativePlayerPlugin.instance?.emitPlayerEvent(eventName, data)
    }

    private fun releasePlayer() {
        playerView?.player = null

        player?.release()
        player = null

        Log.d(TAG, "Reproductor liberado")
    }
}

