package space.yardstore.app.designsystem

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.automirrored.filled.KeyboardArrowRight
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.CheckCircle
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.CloudOff
import androidx.compose.material.icons.outlined.Image
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.graphics.vector.ImageVector

/**
 * The icons shared components draw by themselves (a top bar's back, a sheet's close, a toast's
 * mark). Shopping keeps the Material ones; Studio and Admin provide [Studio], so a shared component
 * wears [YardIcons] there like everything around it.
 */
@Immutable
class YardGlyphs private constructor(
    val back: ImageVector,
    val close: ImageVector,
    val caret: ImageVector,
    /** [caret]'s size against Material's, whose arrow fills less of its box. */
    val caretScale: Float,
    val forward: ImageVector,
    val check: ImageVector,
    val lock: ImageVector,
    val verified: ImageVector,
    /** A picture that didn't load. */
    val image: ImageVector,
    /** An empty screen with no icon of its own. */
    val empty: ImageVector,
    /** A screen that didn't load. */
    val failed: ImageVector,
    val toastInfo: ImageVector,
    val toastSuccess: ImageVector,
    val toastError: ImageVector,
) {
    companion object {
        val Shopping = YardGlyphs(
            back = Icons.AutoMirrored.Filled.ArrowBack,
            close = Icons.Filled.Close,
            caret = Icons.AutoMirrored.Filled.KeyboardArrowRight,
            caretScale = 1f,
            forward = Icons.AutoMirrored.Filled.ArrowForward,
            check = Icons.Filled.Check,
            lock = Icons.Filled.Lock,
            verified = Icons.Filled.Verified,
            image = Icons.Outlined.Image,
            empty = Icons.Outlined.AutoAwesome,
            failed = Icons.Outlined.CloudOff,
            toastInfo = Icons.Filled.Info,
            toastSuccess = Icons.Filled.CheckCircle,
            toastError = Icons.Filled.Warning,
        )

        val Studio by lazy {
            YardGlyphs(
                back = YardIcons.CaretLeftBold,
                close = YardIcons.XBold,
                caret = YardIcons.CaretRightBold,
                caretScale = 0.7f,
                forward = YardIcons.ArrowRightBold,
                check = YardIcons.CheckBold,
                lock = YardIcons.LockSimple,
                verified = YardIcons.SealCheckFill,
                image = YardIcons.Image,
                empty = YardIcons.Sparkle,
                failed = YardIcons.WarningCircle,
                toastInfo = YardIcons.Info,
                toastSuccess = YardIcons.CheckCircleFill,
                toastError = YardIcons.WarningCircleFill,
            )
        }
    }
}

/** [YardGlyphs.Shopping] unless Studio or Admin provides its own. */
val LocalYardGlyphs = compositionLocalOf { YardGlyphs.Shopping }
