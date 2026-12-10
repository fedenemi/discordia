package expo.modules.discordiavoice

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import expo.modules.kotlin.Promise

/** Keeps a voice room or a private call alive while Discordia is not on screen.
 * Android stops the microphone and throttles the sockets of a hidden app unless
 * a foreground service declares that use, with a notification the user can see.
 * This service owns only that declaration: JavaScript still owns capture,
 * sockets and admission, and WebRTC owns MediaProjection and its own service.
 *
 * One lease at a time. The lease is the caller's token: a start with the
 * current token refreshes the notification (and the declared types, e.g. once
 * the microphone permission is granted), and a stop with an old token does
 * nothing, so cleanup of a finished session cannot end a newer one.
 * It is started from a visible activity and is never restarted by Android.
 */
class AudioSessionService : Service() {
  companion object {
    private const val CHANNEL = "discordia-live-audio"
    private const val NOTIFICATION = 346
    private var lease: String? = null
    private var pending: Promise? = null

    @Synchronized
    fun start(context: Context, token: String, options: Intent, promise: Promise) {
      if ((lease != null && lease != token) || pending != null) {
        promise.reject("audio_session_busy", "Another audio session is active.", null)
        return
      }
      lease = token
      pending = promise
      val intent = Intent(context, AudioSessionService::class.java)
        .putExtras(options).putExtra("lease", token)
      try {
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
        else context.startService(intent)
      } catch (error: RuntimeException) {
        lease = null
        pending = null
        promise.reject("audio_session_unavailable", "Could not keep audio alive.", error)
      }
    }

    @Synchronized
    fun stop(context: Context, token: String) {
      if (lease != token) return
      lease = null
      pending?.reject("audio_session_stopped", "The audio session ended.", null)
      pending = null
      context.stopService(Intent(context, AudioSessionService::class.java))
    }
  }

  private var ownedLease: String? = null
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val token = intent?.getStringExtra("lease")
    synchronized(Companion) {
      if (intent == null || token == null || token != lease) {
        stopSelf(startId)
        return START_NOT_STICKY
      }
      ownedLease = token
      try {
        // The microphone type needs the granted permission; a listener or a
        // join still waiting for the permission dialog declares playback only.
        val type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
          if (intent.getBooleanExtra("microphone", false) && Build.VERSION.SDK_INT >= 30)
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, notification(intent), type)
        else startForeground(NOTIFICATION, notification(intent))
        pending?.resolve(null)
      } catch (error: RuntimeException) {
        lease = null
        pending?.reject("audio_session_unavailable", "Could not keep audio alive.", error)
        stopSelf(startId)
      }
      pending = null
    }
    return START_NOT_STICKY
  }

  /** The text names the room or the contact, so the lock screen shows a version
   * without it. Tapping returns to Discordia, where the audio is controlled.
   */
  private fun notification(intent: Intent): Notification {
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(NotificationChannel(
        CHANNEL, "Audio en curso", NotificationManager.IMPORTANCE_LOW
      ))
    }
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val open = launch?.let {
      PendingIntent.getActivity(
        this, 0, it, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      )
    }
    fun base(text: String): Notification.Builder {
      val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL)
        else Notification.Builder(this)
      if (open != null) builder.setContentIntent(open)
      return builder.setSmallIcon(android.R.drawable.ic_btn_speak_now)
        .setContentTitle("Discordia").setContentText(text)
        .setOngoing(true).setCategory(Notification.CATEGORY_CALL)
    }
    val text = intent.getStringExtra("text") ?: "Audio en curso"
    return base(text)
      .setVisibility(Notification.VISIBILITY_PRIVATE)
      .setPublicVersion(base("Audio en curso").build())
      .build()
  }

  override fun onDestroy() {
    synchronized(Companion) {
      if (lease == ownedLease) {
        lease = null
        pending?.reject("audio_session_stopped", "The audio session ended.", null)
        pending = null
      }
    }
    super.onDestroy()
  }
}
