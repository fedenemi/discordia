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

/** Keeps existing call audio eligible while the user presents another app.
 * WebRTC owns MediaProjection and its separate service. This service owns only
 * the microphone/playback foreground declaration, never capture or admission.
 * A per-capture lease prevents an old cancelled picker from stopping a new call.
 * It is started from a visible activity and is never restarted by Android.
 */
class ScreenAudioService : Service() {
  companion object {
    private const val CHANNEL = "discordia-screen-audio"
    private const val NOTIFICATION = 346
    private var lease: String? = null
    private var pending: Promise? = null

    @Synchronized
    fun start(context: Context, token: String, microphone: Boolean, promise: Promise) {
      if ((lease != null && lease != token) || pending != null) {
        promise.reject("screen_busy", "Another screen capture is active.", null)
        return
      }
      lease = token
      pending = promise
      val intent = Intent(context, ScreenAudioService::class.java)
        .putExtra("lease", token).putExtra("microphone", microphone)
      try {
        if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent)
        else context.startService(intent)
      } catch (error: RuntimeException) {
        lease = null
        pending = null
        promise.reject("screen_audio_unavailable", "Could not start call audio.", error)
      }
    }

    @Synchronized
    fun stop(context: Context, token: String) {
      if (lease != token) return
      lease = null
      pending?.reject("screen_cancelled", "Screen sharing was cancelled.", null)
      pending = null
      context.stopService(Intent(context, ScreenAudioService::class.java))
    }
  }

  private var ownedLease: String? = null
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val token = intent?.getStringExtra("lease")
    synchronized(Companion) {
      if (token == null || token != lease) {
        stopSelf(startId)
        return START_NOT_STICKY
      }
      ownedLease = token
      try {
        val type = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK or
          if ((intent?.getBooleanExtra("microphone", false) == true) && Build.VERSION.SDK_INT >= 30)
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, notification(), type)
        else startForeground(NOTIFICATION, notification())
        pending?.resolve(null)
      } catch (error: RuntimeException) {
        lease = null
        pending?.reject("screen_audio_unavailable", "Could not start call audio.", error)
        stopSelf(startId)
      }
      pending = null
    }
    return START_NOT_STICKY
  }

  /** Public notification carries no account, room or participant information.
   * Tapping returns to Discordia; Android's projection indicator stops capture.
   */
  private fun notification(): Notification {
    val manager = getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= 26) {
      manager.createNotificationChannel(NotificationChannel(
        CHANNEL, "Audio al compartir pantalla", NotificationManager.IMPORTANCE_LOW
      ))
    }
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL)
      else Notification.Builder(this)
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    if (launch != null) builder.setContentIntent(PendingIntent.getActivity(
      this, 0, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    ))
    return builder.setSmallIcon(android.R.drawable.ic_btn_speak_now)
      .setContentTitle("Discordia · pantalla compartida")
      .setContentText("El audio continúa mientras compartís. Volvé a Discordia para detenerlo.")
      .setOngoing(true).setCategory(Notification.CATEGORY_CALL).build()
  }

  override fun onDestroy() {
    synchronized(Companion) {
      if (lease == ownedLease) {
        lease = null
        pending?.reject("screen_audio_stopped", "Call audio stopped.", null)
        pending = null
      }
    }
    super.onDestroy()
  }
}
