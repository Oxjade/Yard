package space.yardstore.app.features.bag

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.location.Geocoder
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.Looper
import android.os.SystemClock
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material.icons.outlined.NearMe
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import space.yardstore.app.core.networking.APIClient
import space.yardstore.app.core.networking.APIError
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.components.YardButton
import space.yardstore.app.designsystem.components.YardButtonSize
import space.yardstore.app.designsystem.components.YardButtonStyle
import space.yardstore.app.designsystem.yard
import java.util.Locale
import kotlin.coroutines.resume

/**
 * "Use my current location" for address forms (website `use-my-location.tsx`). Location is asked
 * for only on a tap, never on load. The fix is turned into address words on the device
 * ([Geocoder]: free, no Yard request); when the device has no geocoder or it finds nothing, Yard's
 * own `POST /api/geo/reverse?as=…` answers instead. The form fills its empty fields only (see
 * [AddressLocate]) and keeps the coordinates with the address for the courier.
 * Mirrors `UseMyLocation.swift`.
 */
sealed interface LocateState {
    data object Idle : LocateState
    data object Asking : LocateState
    data object Locating : LocateState
    data object LookingUp : LocateState
    data object Denied : LocateState
    data class Failed(val message: String) : LocateState
    data class Done(val message: String) : LocateState

    val busy: Boolean get() = this == Asking || this == Locating || this == LookingUp
}

/** One position, on a tap (framework [LocationManager]: no Play services, like Around). */
class CurrentLocationFinder(context: Context) {
    private val appContext = context.applicationContext
    private val manager = appContext.getSystemService(Context.LOCATION_SERVICE) as? LocationManager

    fun hasPermission(): Boolean =
        ContextCompat.checkSelfPermission(appContext, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(appContext, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED

    private fun providers(): List<String> {
        val m = manager ?: return emptyList()
        return runCatching { m.getProviders(true) }.getOrDefault(emptyList())
            .filter { it == LocationManager.GPS_PROVIDER || it == LocationManager.NETWORK_PROVIDER || it == "fused" }
    }

    /** False when location is switched off on the device (no provider to ask). */
    fun isEnabled(): Boolean = providers().isNotEmpty()

    /** A fix no older than a minute (the website's `maximumAge`), else the first new one within [timeoutMs]; null on timeout. */
    @SuppressLint("MissingPermission")
    suspend fun currentFix(timeoutMs: Long = 10_000): Location? {
        val m = manager ?: return null
        if (!hasPermission()) return null
        val list = providers()
        val fresh = list.mapNotNull { runCatching { m.getLastKnownLocation(it) }.getOrNull() }
            .filter { SystemClock.elapsedRealtimeNanos() - it.elapsedRealtimeNanos < 60_000_000_000L }
            .minByOrNull { it.accuracy }
        if (fresh != null) return fresh
        return withTimeoutOrNull(timeoutMs) {
            suspendCancellableCoroutine { cont ->
                lateinit var listener: LocationListener
                listener = LocationListener { fix ->
                    runCatching { m.removeUpdates(listener) }
                    if (cont.isActive) cont.resume(fix)
                }
                for (p in list) runCatching { m.requestLocationUpdates(p, 0L, 0f, listener, Looper.getMainLooper()) }
                cont.invokeOnCancellation { runCatching { m.removeUpdates(listener) } }
            }
        }
    }

    /** The device's own reverse geocoder, in English; null when it has none or finds nothing. */
    suspend fun reverseOnDevice(lat: Double, lng: Double): GeoAddress? = withContext(Dispatchers.IO) {
        if (!Geocoder.isPresent()) return@withContext null
        runCatching {
            @Suppress("DEPRECATION")
            val found = Geocoder(appContext, Locale.UK).getFromLocation(lat, lng, 1)?.firstOrNull() ?: return@runCatching null
            AddressLocate.fromPlacemark(
                GeoPlacemark(
                    subThoroughfare = found.subThoroughfare,
                    thoroughfare = found.thoroughfare,
                    subLocality = found.subLocality,
                    locality = found.locality,
                    subAdminArea = found.subAdminArea,
                    adminArea = found.adminArea,
                    postalCode = found.postalCode,
                    countryCode = found.countryCode,
                ),
            )
        }.getOrNull()
    }
}

/** Yard's reverse geocoder (docs/APP.md): the fallback when the device can't name the place. */
suspend fun reverseGeocodeOnServer(lat: Double, lng: Double, actor: String, api: APIClient = APIClient.shared): GeoAddress =
    api.post<GeoAddress>("/api/geo/reverse", body = mapOf("lat" to lat, "lng" to lng), query = listOf("as" to actor))

/**
 * The button and its status line. [onFix] fills the form from a fix (it sees the latest typed
 * values) and says what happened. [actor]: "shopper" (checkout) or "brand" (Studio pickup).
 */
@Composable
fun UseMyLocation(
    onFix: (GeoFix) -> LocateFill,
    modifier: Modifier = Modifier,
    actor: String = "shopper",
    enabled: Boolean = true,
) {
    val context = LocalContext.current
    val finder = remember { CurrentLocationFinder(context) }
    val scope = rememberCoroutineScope()
    val fill by rememberUpdatedState(onFix)
    var state by remember { mutableStateOf<LocateState>(LocateState.Idle) }
    var run by remember { mutableStateOf(0) }

    fun locate() {
        val id = ++run
        scope.launch {
            val live = { id == run }
            if (!finder.isEnabled()) {
                state = LocateState.Denied
                return@launch
            }
            state = LocateState.Locating
            val fix = finder.currentFix()
            if (!live()) return@launch
            if (fix == null) {
                state = LocateState.Failed(AddressLocate.TIMEOUT)
                return@launch
            }
            val lat = fix.latitude
            val lng = fix.longitude
            state = LocateState.LookingUp
            val address: GeoAddress = finder.reverseOnDevice(lat, lng) ?: try {
                reverseGeocodeOnServer(lat, lng, actor)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                if (!live()) return@launch
                val api = e as? APIError
                state = LocateState.Failed(
                    when {
                        api?.isCancelled == true -> return@launch
                        api?.isNotFound == true -> AddressLocate.NOT_FOUND
                        api?.isRateLimited == true -> AddressLocate.RATE_LIMITED
                        else -> AddressLocate.FAILED
                    },
                )
                return@launch
            }
            if (!live()) return@launch
            state = when (val r = fill(GeoFix(lat, lng, address))) {
                is LocateFill.Filled -> LocateState.Done(r.message)
                is LocateFill.Refused -> LocateState.Failed(r.message)
            }
        }
    }

    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        if (result.values.any { it } && finder.hasPermission()) locate() else state = LocateState.Denied
    }

    UseMyLocationRow(
        state = state,
        enabled = enabled,
        modifier = modifier,
        onStart = {
            if (finder.hasPermission()) {
                locate()
            } else {
                run++
                state = LocateState.Asking
                launcher.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
            }
        },
    )
}

/** The button and the status line for a [state] (stateless: previews and screenshots use it directly). */
@Composable
fun UseMyLocationRow(state: LocateState, onStart: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val line: Pair<String, Int>? = when (state) {
        LocateState.Asking -> AddressLocate.ASKING to 0
        LocateState.Locating -> AddressLocate.LOCATING to 0
        LocateState.LookingUp -> AddressLocate.LOOKING_UP to 0
        LocateState.Denied -> AddressLocate.OFF to 1
        is LocateState.Failed -> state.message to 1
        is LocateState.Done -> state.message to 2
        LocateState.Idle -> null
    }
    Column(modifier, verticalArrangement = Arrangement.spacedBy(Spacing.xs)) {
        YardButton(
            "Use my current location",
            icon = Icons.Outlined.NearMe,
            style = YardButtonStyle.Secondary,
            size = YardButtonSize.Small,
            fullWidth = false,
            isLoading = state.busy,
            enabled = enabled,
            onClick = onStart,
        )
        if (line != null) {
            Row(
                Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                horizontalArrangement = Arrangement.spacedBy(Spacing.xs),
            ) {
                when (line.second) {
                    1 -> Icon(Icons.Outlined.ErrorOutline, contentDescription = null, tint = Color.yard.danger, modifier = Modifier.size(14.dp).offset(y = 1.dp))
                    2 -> Icon(Icons.Outlined.CheckCircle, contentDescription = null, tint = Color.yard.violet, modifier = Modifier.size(14.dp).offset(y = 1.dp))
                    else -> Unit
                }
                Text(line.first, style = YardFonts.caption, color = if (line.second == 1) Color.yard.ink else Color.yard.ink2)
            }
        }
    }
}
