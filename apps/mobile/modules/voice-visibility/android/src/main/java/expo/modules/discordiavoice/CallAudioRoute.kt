package expo.modules.discordiavoice

import android.content.Context
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build

/** Local private-call output routing; never captures audio or changes remote participants.
 * Keep the previous Android route/mode for teardown. Lease IDs fence delayed UI cleanup
 * from restoring the route of a newer call. Main-queue module methods serialize changes.
 */
class CallAudioRoute {
  private var manager: AudioManager? = null
  private var lease: String? = null
  private var previousMode = AudioManager.MODE_NORMAL
  private var previousSpeaker = false
  private var previousDevice: AudioDeviceInfo? = null

  @Suppress("DEPRECATION")
  fun select(context: Context, token: String, speaker: Boolean): Boolean {
    if (lease != token) {
      restore()
      val audio = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager
      manager = audio
      previousMode = audio.mode
      previousSpeaker = audio.isSpeakerphoneOn
      if (Build.VERSION.SDK_INT >= 31) previousDevice = audio.communicationDevice
      lease = token
    }
    val audio = checkNotNull(manager)
    audio.mode = AudioManager.MODE_IN_COMMUNICATION
    if (Build.VERSION.SDK_INT >= 31) {
      val type = if (speaker) AudioDeviceInfo.TYPE_BUILTIN_SPEAKER else AudioDeviceInfo.TYPE_BUILTIN_EARPIECE
      val device = audio.availableCommunicationDevices.firstOrNull { it.type == type }
        ?: error("Requested call output is unavailable")
      check(audio.setCommunicationDevice(device)) { "Call output selection failed" }
      return audio.communicationDevice?.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
    }
    audio.isSpeakerphoneOn = speaker
    return audio.isSpeakerphoneOn
  }

  @Suppress("DEPRECATION")
  fun restore(token: String? = null) {
    if (token != null && token != lease) return
    val audio = manager ?: return
    if (Build.VERSION.SDK_INT >= 31) {
      val previous = previousDevice
      if (previous == null || !audio.setCommunicationDevice(previous)) audio.clearCommunicationDevice()
    } else audio.isSpeakerphoneOn = previousSpeaker
    audio.mode = previousMode
    manager = null
    lease = null
    previousDevice = null
  }
}
