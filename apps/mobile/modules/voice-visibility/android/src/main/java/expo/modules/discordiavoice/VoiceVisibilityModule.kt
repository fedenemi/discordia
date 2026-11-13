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
 * Voice ends when its host activity is hidden, rather than merely paused.
 * Android's runtime permission dialog can pause a still-visible activity; using
 * React Native AppState alone would hang up audio while requesting the camera.
 * JavaScript retains ownership of capture,
 * sockets and route/session cleanup. Screen sharing alone may keep audio alive
 * through ScreenAudioService; lock and destruction always retire the call.
 */
class VoiceVisibilityModule : Module() {
  private val callAudioRoute = CallAudioRoute()
  private var application: Application? = null
  private var screenLease: String? = null
  @Volatile private var host: Activity? = null
  @Volatile private var stopped = false

  override fun definition() = ModuleDefinition {
    Name("DiscordiaVoiceVisibility")
    Events("background", "locked", "destroyed")
    OnCreate { WebRTCModuleOptions.getInstance().enableMediaProjectionService = true }

    AsyncFunction("startScreenAudio") { token: String, microphone: Boolean, promise: Promise ->
      beginScreenAudio(token, microphone, promise)
    }

    Function("stopScreenAudio") { token: String ->
      appContext.reactContext?.let { ScreenAudioService.stop(it, token) }
      if (screenLease == token) screenLease = null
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

  /** Foreground microphone access must be established before leaving the app.
   * Permission is already granted by the room; this does not open a microphone.
   */
  private fun beginScreenAudio(token: String, microphone: Boolean, promise: Promise) {
    val activity = appContext.currentActivity
    if (activity == null || stopped || activity.isFinishing || activity.isDestroyed ||
        activity.window.decorView.windowVisibility != View.VISIBLE) {
      promise.reject("screen_not_visible", "Open Discordia before sharing.", null)
    } else {
      screenLease = token
      ScreenAudioService.start(activity, token, microphone, promise)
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
    screenLease?.let { token ->
      appContext.reactContext?.let { ScreenAudioService.stop(it, token) }
    }
    screenLease = null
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
   * is pending. JavaScript keeps only an already-active screen presentation on
   * app switch, stopping the camera. A pending picker never grants this exception.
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
