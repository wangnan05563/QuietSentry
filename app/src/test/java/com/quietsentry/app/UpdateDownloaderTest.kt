package com.quietsentry.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** T06951：更新下载只接受内置仓库的 HTTPS APK 直链，文件名不承接远端原始字符 */
class UpdateDownloaderTest {

    private val slug = "wangnan05563/QuietSentry"

    @Test
    fun acceptsOnlyBuiltInRepoReleaseApk() {
        assertTrue(
            UpdateDownloader.isTrustedApkUrl(
                "https://github.com/wangnan05563/QuietSentry/releases/download/v0.2.0/quietsentry.apk",
                slug
            )
        )
        assertFalse(
            UpdateDownloader.isTrustedApkUrl(
                "https://github.com/evil/QuietSentry/releases/download/v0.2.0/quietsentry.apk",
                slug
            )
        )
    }

    @Test
    fun rejectsPlainHttpAndNonReleasePaths() {
        assertFalse(
            UpdateDownloader.isTrustedApkUrl(
                "http://github.com/wangnan05563/QuietSentry/releases/download/v0.2.0/a.apk",
                slug
            )
        )
        assertFalse(
            UpdateDownloader.isTrustedApkUrl(
                "https://github.com/wangnan05563/QuietSentry/raw/main/a.apk",
                slug
            )
        )
        assertFalse(
            UpdateDownloader.isTrustedApkUrl(
                "https://github.com/wangnan05563/QuietSentry/releases/download/v0.2.0/a.zip",
                slug
            )
        )
    }

    @Test
    fun fileNameStripsPathAndShellCharacters() {
        assertEquals("quietsentry-latest.apk", UpdateDownloader.apkFileName("../"))
        assertEquals("quietsentry-v0.2.0-20261202.1.apk", UpdateDownloader.apkFileName("v0.2.0-20261202.1"))
    }
}
