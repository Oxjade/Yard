package space.yardstore.app.features.admin

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Logout
import androidx.compose.material.icons.automirrored.outlined.OpenInNew
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import space.yardstore.app.core.Config
import space.yardstore.app.core.WebPages
import space.yardstore.app.designsystem.Spacing
import space.yardstore.app.designsystem.YardDisplayText
import space.yardstore.app.designsystem.YardFonts
import space.yardstore.app.designsystem.components.LocalToastCenter
import space.yardstore.app.designsystem.components.Toast
import space.yardstore.app.designsystem.rememberYardHaptics
import space.yardstore.app.designsystem.yard
import space.yardstore.app.features.studio.StudioGroup
import space.yardstore.app.features.studio.StudioPillClearance
import space.yardstore.app.features.studio.StudioRow
import space.yardstore.app.features.you.YouAvatar

/**
 * Admin's Me tab, in Studio Me's frame: who is signed in, the tools that have no tab in the bar,
 * Yard Admin on the website, and Sign out of Admin. No switch to Studio or shopping.
 */
@Composable
fun AdminMeView() {
    val admin = LocalAdminStore.current
    val nav = LocalAdminNav.current
    val context = LocalContext.current
    val toast = LocalToastCenter.current
    val haptics = rememberYardHaptics()
    val scope = rememberCoroutineScope()
    val dark = Color.yard.isDark
    var signingOut by remember { mutableStateOf(false) }
    val profile = admin.profile
    val pages = admin.pages
    val tabbed = AdminTabs.forPages(pages).mapNotNull { it.page }.toSet()
    val name = profile?.name?.ifBlank { null } ?: "Yard admin"

    Column(
        Modifier
            .fillMaxSize()
            .background(Color.yard.bg)
            .verticalScroll(rememberScrollState())
            .statusBarsPadding()
            .padding(horizontal = Spacing.gutter)
            .padding(top = Spacing.m, bottom = StudioPillClearance + Spacing.xl),
        verticalArrangement = Arrangement.spacedBy(Spacing.xl),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(Spacing.m)) {
            YouAvatar(profile?.photoSrc, AdminHome.initials(name), 56.dp)
            Column(Modifier.weight(1f)) {
                YardDisplayText(name, size = 30.sp, maxLines = 2)
                profile?.role?.ifBlank { null }?.let { Text(AdminRules.roleLabel(it), style = YardFonts.caption, color = Color.yard.ink3) }
            }
        }

        StudioGroup("Tools") {
            pages.filter { it !in tabbed }.forEach { page ->
                StudioRow(AdminHome.toolTitle(page), page.detail(), page.icon()) { nav.push(page.route()) }
            }
            StudioRow("Yard Admin on the web", "Every admin page, in the browser", Icons.AutoMirrored.Outlined.OpenInNew) {
                WebPages.open(context, Config.webUrl("/admin"), darkTheme = dark)
            }
        }

        StudioGroup(null) {
            StudioRow(
                "Sign out of Admin",
                "Studio and shopping stay signed in",
                Icons.AutoMirrored.Filled.Logout,
                tint = Color.yard.danger,
                trailing = if (signingOut) ({ CircularProgressIndicator(color = Color.yard.danger, strokeWidth = 2.dp, modifier = Modifier.size(18.dp)) }) else null,
            ) {
                if (signingOut) return@StudioRow
                haptics.confirm()
                signingOut = true
                scope.launch {
                    admin.signOut()
                    signingOut = false
                    toast.show("Signed out of Admin", Toast.Style.Info)
                }
            }
        }
    }
}
