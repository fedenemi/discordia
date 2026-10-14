/**
 * Version-pinned Android lifecycle repairs for the installed Expo boundary.
 * Activity destruction can unregister a launcher while the React context and
 * ImagePicker module survive. Rebind only when a later explicit launch observes
 * another lifecycle, and cancel an interrupted picker instead of adopting its
 * result in a replacement form. These patches require rebuilding the native APK;
 * a JavaScript export alone cannot install them.
 */
export const nativePickerPatches = [
  {
    name: 'expo-modules-core',
    version: '57.0.18',
    file: 'android/src/main/java/expo/modules/kotlin/activityresult/AppContextActivityResultLauncher.kt',
    replacements: [
      {
        before: 'import kotlinx.coroutines.suspendCancellableCoroutine',
        after:
          'import kotlinx.coroutines.Dispatchers\nimport kotlinx.coroutines.withContext\nimport kotlinx.coroutines.suspendCancellableCoroutine',
      },
      {
        before: `  suspend fun launch(input: I): O = suspendCancellableCoroutine { continuation ->
    launch(input) { output ->
      // avoids IllegalStateException: Already resumed - a rare crash likely due to race condition in lifecycle events
      if (continuation.isActive) {
        continuation.resume(output)
      }
    }
  }`,
        after: `  // Lifecycle observers and registry mutation belong to the Android main thread.
  // ImagePicker invokes this from IO; dispatch before checking/rebinding its owner.
  suspend fun launch(input: I): O = withContext(Dispatchers.Main.immediate) {
    suspendCancellableCoroutine { continuation ->
      launch(input) { output ->
        if (continuation.isActive) {
          continuation.resume(output)
        }
      }
    }
  }`,
      },
    ],
  },
  {
    name: 'expo-modules-core',
    version: '57.0.18',
    file: 'android/src/main/java/expo/modules/kotlin/activityresult/AppContextActivityResultRegistry.kt',
    replacements: [
      {
        before: `      override fun launch(input: I, callback: ActivityResultCallback<O>) {
        val requestCode = keyToRequestCode[key]`,
        after: `      override fun launch(input: I, callback: ActivityResultCallback<O>) {
        val owner = activity
        if (keyToLifecycleContainers[key]?.lifecycle !== owner.lifecycle) {
          // A React context may survive its Activity without receiving host destroy.
          // Retire the old request code so a late result cannot satisfy a new pick.
          launchedKeys.remove(key)
          keyToInputParam.remove(key)
          unregister(key)
          register(key, owner, contract, fallbackCallback)
        }
        val requestCode = keyToRequestCode[key]`,
      },
    ],
  },
  {
    name: 'expo-image-picker',
    version: '57.0.19',
    file: 'android/src/main/java/expo/modules/imagepicker/ImagePickerModule.kt',
    replacements: [
      {
        before: '  private var isPickerOpen = false',
        after: '  private var activePickerJob: Job? = null',
      },
      {
        before: 'import kotlinx.coroutines.Dispatchers',
        after: `import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.LifecycleOwner
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.Dispatchers`,
      },
      {
        before: `    return try {
      if (isPickerOpen) {
        return ImagePickerResponse(canceled = true)
      }

      isPickerOpen = true`,
        after: `    return try {
      withPickerActivity {
`,
      },
      {
        before: `    } finally {
      isPickerOpen = false
    }`,
        after: '    } // Admission cleanup belongs to the activity-scoped job.',
      },
      {
        before: `      mediaHandler.readExtras(result.data, options)
    } catch (cause: OperationCanceledException) {`,
        after: `      mediaHandler.readExtras(result.data, options)
      }
    } catch (cause: CancellationException) {
      return ImagePickerResponse(canceled = true)
    } catch (cause: OperationCanceledException) {`,
      },
      {
        before: `  /**
   * Function that would store the results coming from 3-rd party Activity`,
        after: `  /**
   * Own one pick's lifetime independently from the longer-lived React context.
   * Observe the actual Activity, since the host destroy callback can be skipped
   * during configuration replacement. Destroy releases admission immediately;
   * cleanup of an older job must not clear a newer picker or restore its result.
   * Backgrounding alone does not cancel the photo chooser.
   */
  private suspend fun withPickerActivity(block: suspend () -> Any): Any = coroutineScope {
    val owner = appContext.currentActivity as? LifecycleOwner ?: throw Exceptions.MissingActivity()
    val operation = requireNotNull(currentCoroutineContext()[Job])
    val observer = LifecycleEventObserver { _, event ->
      if (event == Lifecycle.Event.ON_DESTROY) {
        if (activePickerJob === operation) activePickerJob = null
        operation.cancel()
      }
    }
    try {
      val admitted = withContext(Dispatchers.Main.immediate) {
        if (activePickerJob != null) return@withContext false
        activePickerJob = operation
        owner.lifecycle.addObserver(observer)
        if (owner.lifecycle.currentState == Lifecycle.State.DESTROYED) {
          activePickerJob = null
          operation.cancel()
        }
        true
      }
      if (!admitted) return@coroutineScope ImagePickerResponse(canceled = true)
      block()
    } finally {
      withContext(NonCancellable + Dispatchers.Main.immediate) {
        if (activePickerJob === operation) activePickerJob = null
        owner.lifecycle.removeObserver(observer)
      }
    }
  }

  /**
   * Function that would store the results coming from 3-rd party Activity`,
      },
    ],
  },
];
