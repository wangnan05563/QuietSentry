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

    companion object {
        private const val PREFS = "recording_prefs"
        private const val KEY = "quality"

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

        fun fromViewId(id: Int): RecordingQuality =
            entries.firstOrNull { it.viewId == id } ?: DEFAULT
    }
}
