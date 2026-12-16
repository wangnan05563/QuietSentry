package com.quietsentry.app

import android.content.Context
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.media.MediaRecorder
import android.util.Size
import androidx.camera.camera2.interop.Camera2CameraInfo
import androidx.camera.core.CameraInfo
import androidx.camera.core.CameraSelector
import androidx.camera.core.DynamicRange
import androidx.camera.video.QualitySelector
import androidx.camera.video.Recorder

/**
 * 读系统真实能力而不是假设：旧设备的镜头组合与录制分辨率差异很大，
 * 质量选择必须基于 CameraX 实际会绑定的那颗镜头，不能在这里另选一颗。
 */
object CameraCapabilities {

    /** 值守要绑定的那一颗镜头；maxRecordSize 只用于展示，质量判断以 cameraInfo 为准 */
    data class Primary(
        val id: String,
        val facing: Int,
        val maxRecordSize: Size?,
        val cameraInfo: CameraInfo,
    )

    /**
     * 从 CameraX 已发现的镜头里优先后置，其次前置，最后任意可用镜头。
     * 不直接使用 CameraManager.cameraIdList：后者可能包含 CameraX 不暴露的物理 id，
     * 会造成“能力探测是一颗、实际绑定是另一颗”。也避免 DEFAULT_BACK_CAMERA 在多后置设备上
     * 选到与 primary 不同的镜头。
     */
    fun primary(context: Context, cameraInfos: List<CameraInfo>): Primary? =
        resolve(context, cameraInfos, null)

    /**
     * 在 CameraX 可用镜头里按朝向挑选目标镜头（T09023：本地预览切换前后置）。
     * 指定朝向不可用（如无前置镜头）时回退到 [primary] 的优先后置规则，绝不返回不存在的镜头。
     */
    fun resolve(context: Context, cameraInfos: List<CameraInfo>, preferredFacing: Int?): Primary? =
        pick(cameras(context, cameraInfos), preferredFacing)

    /** 从已枚举的镜头里按朝向挑选：指定朝向优先，否则后置 > 前置 > 任意 */
    fun pick(cameras: List<Primary>, preferredFacing: Int?): Primary? {
        if (cameras.isEmpty()) return null
        if (preferredFacing != null) {
            cameras.firstOrNull { it.facing == preferredFacing }?.let { return it }
        }
        return cameras.firstOrNull { it.facing == CameraCharacteristics.LENS_FACING_BACK }
            ?: cameras.firstOrNull { it.facing == CameraCharacteristics.LENS_FACING_FRONT }
            ?: cameras.firstOrNull()
    }

    /**
     * 枚举 CameraX 实际可绑定的镜头及其真实朝向。CameraX 的 cameraInfos 与 Camera2 id 一一映射，
     * 切换/隐藏控件必须基于这份列表，而不是 CameraManager.cameraIdList（可能含 CameraX 不暴露的物理镜头）。
     */
    fun cameras(context: Context, cameraInfos: List<CameraInfo>): List<Primary> {
        if (cameraInfos.isEmpty()) return emptyList()
        val manager = cameraManager(context) ?: return emptyList()
        return cameraInfos.mapNotNull { info ->
            runCatching {
                val id = Camera2CameraInfo.from(info).cameraId
                val chars = runCatching { manager.getCameraCharacteristics(id) }.getOrNull()
                Primary(
                    id = id,
                    facing = chars?.get(CameraCharacteristics.LENS_FACING)
                        ?: info.lensFacing
                        ?: UNKNOWN_FACING,
                    maxRecordSize = chars?.let(::maxRecordSize),
                    cameraInfo = info,
                )
            }.getOrNull()
        }
    }

    /**
     * 按 camera id 精确匹配，确保 cameraInfo、Recorder 和实际绑定是同一颗镜头。
     * 朝向匹配不可靠：多后置/外接设备上可能同时匹配到多颗，CameraX 选哪颗并不由这里决定。
     */
    fun selector(primary: Primary): CameraSelector =
        CameraSelector.Builder()
            .addCameraFilter { infos ->
                infos.filter { Camera2CameraInfo.from(it).cameraId == primary.id }
            }
            .build()

    /**
     * 只申请“同档或更低档”的画质，绝不因为低档不支持而自动升到更高档。
     * 用户选 480p/720p 的目的是省热，静默升到 1080p 会直接违背这个目标。
     * 返回 null 表示设备没有任何可用画质，由调用方给出明确提示。
     */
    fun recorder(primary: Primary, selected: RecordingQuality): Recorder.Builder? {
        val quality = negotiated(primary, selected) ?: return null
        return Recorder.Builder().setQualitySelector(QualitySelector.from(quality.cameraX))
    }

    /** 与 recorder 使用同一套过滤规则，供设置页展示“实际会申请哪一档” */
    fun negotiated(primary: Primary, selected: RecordingQuality): RecordingQuality? {
        // 外接/虚拟相机可能没有 VideoCapabilities；探测失败按“不支持”处理，
        // 不能让异常从 bindCamera 的 try 之前抛出去杀掉值守进程。
        val supported = runCatching {
            Recorder.getVideoCapabilities(primary.cameraInfo)
                .getSupportedQualities(DynamicRange.SDR)
        }.getOrDefault(emptyList())
        val quality = selected.qualityOrder.firstOrNull { it in supported } ?: return null
        return RecordingQuality.entries.firstOrNull { it.cameraX == quality }
    }

    fun describe(context: Context): String {
        val manager = cameraManager(context) ?: return "无法获取相机服务"

        return buildString {
            for (id in runCatching { manager.cameraIdList }.getOrDefault(emptyArray())) {
                val chars = runCatching { manager.getCameraCharacteristics(id) }.getOrNull() ?: continue
                appendLine(describeLens(id, chars))
            }
        }.trim()
    }

    /**
     * 设置页展示“值守会优先用哪颗”：与 primary 的优先后置规则一致。
     * 真正的绑定仍以 CameraX 可用列表为准，所以文案要保留“实际由设备可用性决定”。
     */
    fun describePrimary(context: Context): String? {
        val manager = cameraManager(context) ?: return null
        val ids = runCatching { manager.cameraIdList }.getOrDefault(emptyArray())
        val candidates = ids.mapNotNull { id ->
            runCatching { manager.getCameraCharacteristics(id) }.getOrNull()?.let { id to it }
        }
        val chosen = candidates.firstOrNull {
            it.second.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_BACK
        } ?: candidates.firstOrNull {
            it.second.get(CameraCharacteristics.LENS_FACING) == CameraCharacteristics.LENS_FACING_FRONT
        } ?: candidates.firstOrNull()
        return chosen?.let { (id, chars) -> describeLens(id, chars) }
    }

    private fun describeLens(id: String, chars: CameraCharacteristics): String {
        val facing = when (chars.get(CameraCharacteristics.LENS_FACING)) {
            CameraCharacteristics.LENS_FACING_BACK -> "后置"
            CameraCharacteristics.LENS_FACING_FRONT -> "前置"
            else -> "外部"
        }
        val maxSize = maxRecordSize(chars)
        return "镜头 $id · $facing · 最大录制 ${maxSize?.width ?: 0}x${maxSize?.height ?: 0}"
    }

    private fun cameraManager(context: Context): CameraManager? =
        context.getSystemService(Context.CAMERA_SERVICE) as? CameraManager

    private fun maxRecordSize(chars: CameraCharacteristics): Size? =
        chars.get(CameraCharacteristics.SCALER_STREAM_CONFIGURATION_MAP)
            ?.getOutputSizes(MediaRecorder::class.java)
            ?.maxByOrNull { it.width.toLong() * it.height.toLong() }

    private const val UNKNOWN_FACING = -1
}
