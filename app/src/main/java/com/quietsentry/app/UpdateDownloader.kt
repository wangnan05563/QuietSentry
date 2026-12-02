package com.quietsentry.app

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import androidx.core.content.FileProvider
import java.io.File
import java.security.MessageDigest

/**
 * 应用内更新下载（T06951 / FR-17）。
 *
 * 只接受内置仓库 Releases 下的 HTTPS APK 直链，下载到应用专属的 external-files
 * 目录；安装前再用 PackageManager 比对签名证书，避免把第三方重签包送进安装器。
 * 下载本身交给系统 DownloadManager：它能跨页面存活、断点续传并展示系统通知，
 * 比 Activity 里自己开线程更可靠。
 */
object UpdateDownloader {

    const val APK_MIME = "application/vnd.android.package-archive"

    private const val PREFS = "update-download"
    private const val KEY_ID = "download_id"
    private const val KEY_VERSION = "download_version"
    private const val KEY_URL = "download_url"

    data class Record(val id: Long, val version: String, val apkUrl: String)

    data class Progress(val status: Int, val downloaded: Long, val total: Long) {
        val percent: Int
            get() = when {
                status == DownloadManager.STATUS_SUCCESSFUL -> 100
                total <= 0 -> 0
                else -> ((downloaded * 100) / total).toInt().coerceIn(0, 100)
            }
    }

    /** GitHub Releases 的 APK 直链必须是内置仓库、HTTPS 且位于 releases/download 路径下 */
    fun isTrustedApkUrl(raw: String, slug: String = BuildConfig.GIT_REPO): Boolean {
        if (slug.isBlank()) return false
        val uri = runCatching { java.net.URI(raw) }.getOrNull() ?: return false
        if (!uri.scheme.equals("https", ignoreCase = true)) return false
        if (!uri.host.equals("github.com", ignoreCase = true)) return false
        val expected = slug.split('/')
        val segments = uri.path.orEmpty().trim('/').split('/')
        if (expected.size != 2 || segments.size < 6) return false
        return segments[0] == expected[0] &&
            segments[1] == expected[1] &&
            segments[2] == "releases" &&
            segments[3] == "download" &&
            segments.last().endsWith(".apk", ignoreCase = true)
    }

    /** 版本号来自远端 tag，不能直接拼路径；只保留安全字符并固定后缀 */
    fun apkFileName(version: String): String {
        val safe = version.trim()
            .replace(Regex("[^A-Za-z0-9._-]"), "_")
            .trim('.', '_')
            .take(80)
        return "quietsentry-${safe.ifEmpty { "latest" }}.apk"
    }

    fun apkFile(context: Context, version: String): File =
        File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), apkFileName(version))

    fun canInstall(context: Context): Boolean =
        context.packageManager.canRequestPackageInstalls()

    fun enqueue(context: Context, release: UpdateChecker.Release): Long {
        val url = release.apkUrl.orEmpty()
        require(isTrustedApkUrl(url)) { "untrusted apk url" }
        val target = apkFile(context, release.version)
        target.parentFile?.mkdirs()
        if (target.exists()) target.delete()

        val request = DownloadManager.Request(Uri.parse(url))
            .setTitle("QuietSentry ${release.version}")
            .setDescription("正在下载更新包")
            .setMimeType(APK_MIME)
            .setAllowedOverMetered(true)
            .setAllowedOverRoaming(false)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalFilesDir(context, Environment.DIRECTORY_DOWNLOADS, target.name)
        val id = (context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager).enqueue(request)
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .putLong(KEY_ID, id)
            .putString(KEY_VERSION, release.version)
            .putString(KEY_URL, url)
            .apply()
        return id
    }

    fun lastRecord(context: Context): Record? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val id = prefs.getLong(KEY_ID, -1L)
        if (id <= 0) return null
        val version = prefs.getString(KEY_VERSION, null) ?: return null
        return Record(id, version, prefs.getString(KEY_URL, "").orEmpty())
    }

    fun query(context: Context, id: Long): Progress {
        val manager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        manager.query(DownloadManager.Query().setFilterById(id)).use { cursor ->
            if (!cursor.moveToFirst()) return Progress(DownloadManager.STATUS_FAILED, 0, 0)
            val status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS))
            val downloaded = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR))
            val total = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES))
            return Progress(status, downloaded, total)
        }
    }

    fun clear(context: Context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
            .remove(KEY_ID)
            .remove(KEY_VERSION)
            .remove(KEY_URL)
            .apply()
    }

    /**
     * 安装包必须与已安装应用使用同一组签名证书。GitHub 直链只能说明来源，
     * 不能证明 APK 没被替换；签名比对是安装前最后一道门。
     */
    fun hasSameSigner(context: Context, apk: File): Boolean {
        if (!apk.isFile) return false
        val pm = context.packageManager
        val archive = pm.getPackageArchiveInfo(apk.absolutePath, android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES)
            ?: return false
        val candidate = archive.signingInfo?.apkContentsSigners ?: return false
        val installed = pm.getPackageInfo(context.packageName, android.content.pm.PackageManager.GET_SIGNING_CERTIFICATES)
            .signingInfo?.apkContentsSigners ?: return false
        val expected = installed.map(::digest).toSet()
        return candidate.isNotEmpty() && candidate.all { digest(it) in expected }
    }

    fun install(context: Context, apk: File) {
        val uri = FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", apk)
        context.startActivity(
            Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, APK_MIME)
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        )
    }

    private fun digest(signature: android.content.pm.Signature): String =
        MessageDigest.getInstance("SHA-256")
            .digest(signature.toByteArray())
            .joinToString("") { "%02x".format(it) }
}
