package com.quietsentry.app

import android.content.Context
import androidx.annotation.StringRes
import androidx.camera.video.Quality

/**
 * 值守录制画质。此前固定按 1080p 起步，长时间值守会在部分机型上快速升温；
 * 720p/480p 的编码与 ISP 负载更低，作为长稳和低端机的可控档位。
 */
enum class RecordingQuality(
    val prefValue: String,
    @StringRes val labelRes: Int,
    val viewId: Int,
    val cameraX: Quality,
) {
    FHD("fhd", R.string.settings_quality_fhd, R.id.settings_quality_fhd, Quality.FHD),
    HD("hd", R.string.settings_quality_hd, R.id.settings_quality_hd, Quality.HD),
    SD("sd", R.string.settings_quality_sd, R.id.settings_quality_sd, Quality.SD);

    /**
     * 只允许同档或更低档：低档不支持时宁可提示用户换档，也不能静默升到更高档。
     * 顺序本身就是优先级，调用方再按设备实际支持列表过滤。
     */
    val qualityOrder: List<Quality>
        get() = when (this) {
            FHD -> listOf(Quality.FHD, Quality.HD, Quality.SD)
            HD -> listOf(Quality.HD, Quality.SD)
            SD -> listOf(Quality.SD)
        }

    companion object {
        private const val PREFS = "recording_prefs"
        private const val KEY = "quality"
        private const val KEY_NEGOTIATED = "quality_negotiated"

        /** 720p 是默认档：清晰度与发热的折中，也是 2 小时长稳的推荐档 */
        val DEFAULT = HD

        fun selected(context: Context): RecordingQuality {
            val value = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY, null)
            return entries.firstOrNull { it.prefValue == value } ?: DEFAULT
        }

        fun set(context: Context, quality: RecordingQuality) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY, quality.prefValue)
                .apply()
        }

        /**
         * 设置页要区分「用户选的档」和「上次值守实际申请到的档」：
         * 设备可能不支持 720p 而落到 480p，只显示“已选择 720p”会让用户以为发热没降下来。
         */
        fun recordNegotiated(context: Context, quality: RecordingQuality) {
            context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_NEGOTIATED, quality.prefValue)
                .apply()
        }

        fun lastNegotiated(context: Context): RecordingQuality? {
            val value = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .getString(KEY_NEGOTIATED, null)
            return entries.firstOrNull { it.prefValue == value }
        }

        /** 未知的 view id 返回 null，由调用方恢复界面，绝不能静默写回 DEFAULT */
        fun fromViewId(id: Int): RecordingQuality? =
            entries.firstOrNull { it.viewId == id }
    }
}
