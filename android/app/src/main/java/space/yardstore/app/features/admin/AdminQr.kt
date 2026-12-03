package space.yardstore.app.features.admin

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import com.google.zxing.BarcodeFormat
import com.google.zxing.EncodeHintType
import com.google.zxing.qrcode.QRCodeWriter
import com.google.zxing.qrcode.decoder.ErrorCorrectionLevel
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardShapes
import space.yardstore.app.designsystem.yard

/** QR codes drawn on the device (zxing's encoder only; no image is downloaded or stored). */
object AdminQr {
    /** The modules of [text]'s QR code (true = dark), square, without the quiet zone; null for blank text. */
    fun modules(text: String): List<BooleanArray>? {
        if (text.isBlank()) return null
        val hints = mapOf(EncodeHintType.ERROR_CORRECTION to ErrorCorrectionLevel.M, EncodeHintType.MARGIN to 0, EncodeHintType.CHARACTER_SET to "UTF-8")
        val m = QRCodeWriter().encode(text, BarcodeFormat.QR_CODE, 0, 0, hints)
        return List(m.height) { y -> BooleanArray(m.width) { x -> m.get(x, y) } }
    }
}

/** A claim link's QR code: dark modules on white (scanners need the contrast in both themes). */
@Composable
fun AdminQrCode(text: String, modifier: Modifier = Modifier) {
    val modules = remember(text) { AdminQr.modules(text) } ?: return
    val dark = Color.yard.onPhotoInk
    Box(
        modifier
            .aspectRatio(1f)
            .background(Color.yard.onPhoto, YardShapes.card)
            .padding(Spacing.l)
            .semantics { contentDescription = "QR code for the claim link" },
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val n = modules.size
            val cell = size.minDimension / n
            for (y in 0 until n) {
                val row = modules[y]
                for (x in 0 until n) {
                    // A hair of overlap so neighbouring modules don't show seams.
                    if (row[x]) drawRect(dark, Offset(x * cell, y * cell), Size(cell + 0.5f, cell + 0.5f))
                }
            }
        }
    }
}
