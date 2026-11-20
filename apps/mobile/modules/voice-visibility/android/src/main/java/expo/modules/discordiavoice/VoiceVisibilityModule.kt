package expo.modules.discordiavoice

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import com.oney.WebRTCModule.WebRTCModuleOptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.Promise
import android.view.View
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Reports when the host activity is hidden, rather than merely paused.
 * Android's runtime permission dialog can pause a still-visible activity; using
 * React Native AppState alone would hang up audio while requesting the camera.
 * JavaScript retains ownership of capture, sockets and route/session cleanup,
 * and decides what a hidden app keeps: with an audio session held through
 * AudioSessionService a room or a call continues in the background and under
 * the lock screen; without one it is left. Destruction always retires it.
 */
class VoiceVisibilityModule : Module() {
  private val callAudioRoute = CallAudioRoute()
  private var application: Application? = null
  private var audioLease: String? = null
  @Volatile private var host: Activity? = null
  @Volatile private var stopped = false

  override fun definition() = ModuleDefinition {
    Name("DiscordiaVoiceVisibility")
    Events("background", "locked", "destroyed")
    OnCreate { WebRTCModuleOptions.getInstance().enableMediaProjectionService = true }

    AsyncFunction("startAudioSession") {
        token: String, microphone: Boolean, text: String, promise: Promise ->
      beginAudioSession(token, microphone, text, promise)
    }

    Function("stopAudioSession") { token: String ->
      appContext.reactContext?.let { AudioSessionService.stop(it, token) }
      if (audioLease == token) audioLease = null
    }

    AsyncFunction("setCallSpeaker") { token: String, enabled: Boolean ->
      val context = appContext.reactContext ?: error("Audio context unavailable")
      callAudioRoute.select(context, token, enabled)
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("resetCallSpeaker") { token: String ->
      callAudioRoute.restore(token)
    }.runOnQueue(Queues.MAIN)

    Function("isVisible") {
      val activity = appContext.currentActivity
      if (activity !== host) {
        host = activity
        stopped = false
      }
      activity != null && !stopped && !activity.isFinishing && !activity.isDestroyed &&
        activity.window.decorView.windowVisibility == View.VISIBLE
    }

    OnStartObserving { observe() }
    OnStopObserving { detach() }
    OnDestroy { release() }
  }

  /** Foreground microphone access must be established before leaving the app:
   * Android refuses to start this kind of service from a hidden one. This does
   * not open a microphone; `microphone` only says the permission is granted.
   */
  private fun beginAudioSession(
    token: String, microphone: Boolean, text: String, promise: Promise
  ) {
    val activity = appContext.currentActivity
    if (activity == null || stopped || activity.isFinishing || activity.isDestroyed ||
        activity.window.decorView.windowVisibility != View.VISIBLE) {
      promise.reject("audio_session_not_visible", "Discordia is not on screen.", null)
    } else {
      audioLease = token
      val options = Intent().putExtra("microphone", microphone).putExtra("text", text)
      AudioSessionService.start(activity, token, options, promise)
    }
  }

  private fun observe() {
    host = appContext.currentActivity
    stopped = false
    application = appContext.reactContext?.applicationContext as? Application
    application?.registerActivityLifecycleCallbacks(callbacks)
    if (Build.VERSION.SDK_INT >= 33)
      application?.registerReceiver(lockReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF), Context.RECEIVER_NOT_EXPORTED)
    else application?.registerReceiver(lockReceiver, IntentFilter(Intent.ACTION_SCREEN_OFF))
  }

  private fun release() {
    callAudioRoute.restore()
    audioLease?.let { token ->
      appContext.reactContext?.let { AudioSessionService.stop(it, token) }
    }
    audioLease = null
    detach()
  }

  private fun detach() {
    application?.unregisterActivityLifecycleCallbacks(callbacks)
    application?.unregisterReceiver(lockReceiver)
    application = null
    host = null
  }

  private val lockReceiver = object : BroadcastReceiver() {
    override fun onReceive(context: Context?, intent: Intent?) {
      if (intent?.action == Intent.ACTION_SCREEN_OFF) sendEvent("locked")
    }
  }

  /** onStop means the host is no longer visible, even if a permission request
   * is pending. JavaScript then keeps what its audio session covers and stops
   * the camera, which Android does not leave to a hidden app.
   */
  private val callbacks = object : Application.ActivityLifecycleCallbacks {
    override fun onActivityStopped(activity: Activity) {
      if (activity === host) {
        stopped = true
        sendEvent("background")
      }
    }
    override fun onActivityDestroyed(activity: Activity) {
      if (activity === host) {
        host = null
        stopped = true
        sendEvent("destroyed")
        sendEvent("background")
      }
    }
    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityStarted(activity: Activity) {
      if (activity === host) stopped = false
    }
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
  }
}
