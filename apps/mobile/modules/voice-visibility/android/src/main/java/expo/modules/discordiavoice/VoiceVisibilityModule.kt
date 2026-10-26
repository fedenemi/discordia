package expo.modules.discordiavoice

import android.app.Activity
import android.app.Application
import android.os.Bundle
import android.view.View
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * Voice ends when its host activity is hidden, rather than merely paused.
 * Android's runtime permission dialog can pause a still-visible activity; using
 * React Native AppState alone would hang up audio while requesting the camera.
 * This module observes visibility only. JavaScript retains ownership of capture,
 * sockets and route/session cleanup; there is no background service or auto-join.
 */
class VoiceVisibilityModule : Module() {
  private var application: Application? = null
  @Volatile private var host: Activity? = null
  @Volatile private var stopped = false

  override fun definition() = ModuleDefinition {
    Name("DiscordiaVoiceVisibility")
    Events("background")

    Function("isVisible") {
      val activity = appContext.currentActivity
      if (activity !== host) {
        host = activity
        stopped = false
      }
      activity != null && !stopped && !activity.isFinishing && !activity.isDestroyed &&
        activity.window.decorView.windowVisibility == View.VISIBLE
    }

    OnStartObserving {
      host = appContext.currentActivity
      stopped = false
      application = appContext.reactContext?.applicationContext as? Application
      application?.registerActivityLifecycleCallbacks(callbacks)
    }
    OnStopObserving { detach() }
    OnDestroy { detach() }
  }

  private fun detach() {
    application?.unregisterActivityLifecycleCallbacks(callbacks)
    application = null
    host = null
  }

  /** onStop means the host is no longer visible, even if a permission request
   * is pending. Never exempt a real Home/lock/app switch because of that dialog.
   * Capture is retired by the existing call owner when it receives this event.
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
