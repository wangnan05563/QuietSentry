package com.quietsentry.app

import java.util.Locale

/**
 * 摄像头切换与变焦的纯逻辑（T09023）。
 *
 * 为什么不直接写在 Activity/Service 里：倍率档位的取舍、前后置轮换规则与显示文案
 * 是本地值守端与远程观看端共用的一套口径；放在纯 Kotlin 对象里既避免两处各写一份走偏，
 * 也能在 JVM 单测里覆盖边界（无前置镜头、不支持变焦、超广角下限等）。
 */
object CameraControls {

    // 与 android.hardware.camera2.CameraCharacteristics / CameraSelector 的 LENS_FACING 取值一致
    const val FRONT = 0
    const val BACK = 1
    const val EXTERNAL = 2

    const val LENS_FRONT = "front"
    const val LENS_BACK = "back"
    const val LENS_EXTERNAL = "external"

    /** 倍率比较的浮点容差：CameraX 的 ZoomState 来自浮点运算，不能直接用 == 判断 */
    private const val EPS = 0.01f

    fun lensKey(facing: Int): String = when (facing) {
        FRONT -> LENS_FRONT
        BACK -> LENS_BACK
        else -> LENS_EXTERNAL
    }

    fun parseLens(key: String): Int? = when (key.trim().lowercase(Locale.US)) {
        LENS_FRONT -> FRONT
        LENS_BACK -> BACK
        LENS_EXTERNAL -> EXTERNAL
        else -> null
    }

    /**
     * 在可用镜头里找下一颗：后置优先切前置、前置优先切后置；没有对端时退回任意另一颗镜头。
     * 只有一颗镜头（或无可用镜头）时返回 null，调用方据此隐藏切换控件。
     */
    fun nextLens(current: String, available: List<String>): String? {
        val lenses = available.distinct()
        if (lenses.size < 2) return null
        val preferred = when (current) {
            LENS_BACK -> LENS_FRONT
            LENS_FRONT -> LENS_BACK
            else -> null
        }
        if (preferred != null && preferred in lenses) return preferred
        return lenses.firstOrNull { it != current }
    }

    /** 硬件是否支持变焦：最大倍率必须大于最小倍率且存在大于 1x 的区间 */
    fun supportsZoom(min: Float, max: Float): Boolean =
        min.isFinite() && max.isFinite() && min > 0f && max > min + EPS && max > 1f + EPS

    /** 把请求倍率夹到硬件范围内；非法数值回落到 1x 再夹取，避免把 NaN/Infinity 传给相机 */
    fun clampZoom(ratio: Float, min: Float, max: Float): Float {
        val safeMin = if (min.isFinite() && min > 0f) min else 1f
        val safeMax = if (max.isFinite() && max >= safeMin) max else safeMin
        val value = if (ratio.isFinite() && ratio > 0f) ratio else 1f
        return value.coerceIn(safeMin, safeMax)
    }

    /** 保留两位小数并四舍五入：接口展示与档位去重都用同一口径，避免 0.60000002 这类浮点噪音 */
    fun roundZoom(ratio: Float): Float =
        (Math.round(ratio.toDouble() * 100.0) / 100.0).toFloat()

    /** JSON 用两位小数 Double，避免 Float 转 Double 产生 0.6000000238418579 这类展示噪音 */
    fun roundZoomDouble(ratio: Float): Double =
        Math.round(ratio.toDouble() * 100.0) / 100.0

    /**
     * 生成可用倍率档位：超广角下限（min<1）、1x、2x、3x 以及硬件最大倍率，
     * 全部落在 [min,max] 内并去重排序；不支持变焦返回空列表（调用方隐藏倍率控件）。
     * 例：min=0.6/max=10 → [0.6, 1, 2, 3, 10]，与参考图的 `.6 1x 2 3 10` 一致。
     */
    fun zoomSteps(min: Float, max: Float): List<Float> {
        if (!supportsZoom(min, max)) return emptyList()
        val raw = ArrayList<Float>()
        fun add(value: Float) {
            val clamped = roundZoom(clampZoom(value, min, max))
            if (raw.none { kotlin.math.abs(it - clamped) < EPS }) raw.add(clamped)
        }
        if (min < 1f - EPS) add(min)
        add(1f)
        if (2f <= max + EPS) add(2f)
        if (3f <= max + EPS) add(3f)
        add(max)
        return raw.sorted()
    }

    /** 当前倍率最接近的档位，用于服务端返回非档位值时仍能高亮一个选项 */
    fun nearestStep(steps: List<Float>, zoom: Float): Float? =
        steps.minByOrNull { kotlin.math.abs(it - zoom) }

    /**
     * 参考图格式：选中项带 x 后缀（1x），未选中项不带 x；0.x 省略前导 0（.6）。
     * 例：0.6 未选中 → ".6"，1.0 选中 → "1x"，2.0 未选中 → "2"。
     */
    fun formatZoom(ratio: Float, selected: Boolean): String {
        val rounded = Math.round(ratio.toDouble() * 100.0) / 100.0
        val number = if (rounded == Math.floor(rounded)) {
            rounded.toLong().toString()
        } else {
            String.format(Locale.US, "%.2f", rounded).trimEnd('0').trimEnd('.')
        }
        val compact = if (number.startsWith("0.")) number.substring(1) else number
        return if (selected) compact + "x" else compact
    }
}

/**
 * 值守相机的进程内运行态（T09023）：DeviceServer 的远程接口与远程观看端据此渲染
 * 「是否可切镜头 / 当前镜头 / 是否支持变焦 / 可用倍率范围」。
 *
 * 写方只有 CaptureService（主线程绑定与 ZoomState 回调），读方是 HTTP 工作线程，
 * 因此用不可变 Snapshot + @Volatile 发布，读端永远拿到自洽的一组值。
 */
object CameraRuntime {

    data class Snapshot(
        val lens: String = CameraControls.LENS_BACK,
        val lenses: List<String> = emptyList(),
        val zoom: Float = 1f,
        val zoomMin: Float = 1f,
        val zoomMax: Float = 1f,
    ) {
        /** 有另一颗可切换的镜头（无前置机型返回 false，界面隐藏切换图标） */
        val canSwitch: Boolean get() = CameraControls.nextLens(lens, lenses) != null

        /** 硬件支持变焦（返回 false 时界面隐藏倍率图标） */
        val zoomSupported: Boolean get() = CameraControls.supportsZoom(zoomMin, zoomMax)

        /** 按硬件范围动态生成的可用倍率档位 */
        val zoomSteps: List<Float> get() = CameraControls.zoomSteps(zoomMin, zoomMax)
    }

    @Volatile
    var snapshot: Snapshot = Snapshot()
        private set

    /** 相机已绑定但 ZoomState 尚未回调：先发布镜头与可切换性，倍率能力暂按不支持处理 */
    fun onBound(lens: String, lenses: List<String>) {
        snapshot = Snapshot(lens = lens, lenses = lenses.distinct(), zoom = 1f, zoomMin = 1f, zoomMax = 1f)
    }

    /** CameraX ZoomState 回调：硬件范围与实际倍率都以相机上报为准 */
    fun onZoomState(lens: String, lenses: List<String>, zoom: Float, min: Float, max: Float) {
        val safeMin = if (min.isFinite() && min > 0f) min else 1f
        val safeMax = if (max.isFinite() && max >= safeMin) max else safeMin
        snapshot = Snapshot(
            lens = lens,
            lenses = lenses.distinct(),
            zoom = CameraControls.roundZoom(CameraControls.clampZoom(zoom, safeMin, safeMax)),
            zoomMin = CameraControls.roundZoom(safeMin),
            zoomMax = CameraControls.roundZoom(safeMax),
        )
    }

    /** 切换镜头受理时先乐观发布目标镜头；新镜头 ZoomState 到达前倍率能力暂置为不支持 */
    fun setLens(lens: String) {
        snapshot = snapshot.copy(lens = lens, zoom = 1f, zoomMin = 1f, zoomMax = 1f)
    }

    /** 变焦请求已受理：立即对外反映目标倍率（实际值由后续 ZoomState 回调校准） */
    fun setZoom(ratio: Float) {
        snapshot = snapshot.copy(zoom = CameraControls.roundZoom(ratio))
    }

    fun reset() {
        snapshot = Snapshot()
    }
}