package com.quietsentry.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * 镜头切换/倍率纯逻辑（T09023）：覆盖参考图档位与文案、单摄/无变焦降级、运行态快照。
 */
class CameraControlsTest {

    @Test
    fun `镜头键与朝向互转`() {
        assertEquals(CameraControls.LENS_FRONT, CameraControls.lensKey(CameraControls.FRONT))
        assertEquals(CameraControls.LENS_BACK, CameraControls.lensKey(CameraControls.BACK))
        assertEquals(CameraControls.LENS_EXTERNAL, CameraControls.lensKey(99))
        assertEquals(CameraControls.FRONT, CameraControls.parseLens("FRONT"))
        assertEquals(CameraControls.BACK, CameraControls.parseLens(" back "))
        assertNull(CameraControls.parseLens("unknown"))
    }

    @Test
    fun `双摄在后置与前置之间轮换`() {
        val lenses = listOf("back", "front")
        assertEquals("front", CameraControls.nextLens("back", lenses))
        assertEquals("back", CameraControls.nextLens("front", lenses))
    }

    @Test
    fun `单摄或无镜头没有下一颗可切`() {
        assertNull(CameraControls.nextLens("back", listOf("back")))
        assertNull(CameraControls.nextLens("front", emptyList()))
    }

    @Test
    fun `无前置时退回另一颗可用镜头`() {
        assertEquals("external", CameraControls.nextLens("back", listOf("back", "external")))
    }

    @Test
    fun `是否支持变焦按硬件范围判断`() {
        assertFalse(CameraControls.supportsZoom(1f, 1f))
        assertFalse(CameraControls.supportsZoom(1f, 1.005f))
        assertFalse(CameraControls.supportsZoom(2f, 2f))
        assertTrue(CameraControls.supportsZoom(1f, 2f))
        assertTrue(CameraControls.supportsZoom(0.6f, 10f))
    }

    @Test
    fun `倍率档位与参考图的 06 1x 2 3 10 一致`() {
        assertEquals(
            listOf(0.6f, 1f, 2f, 3f, 10f),
            CameraControls.zoomSteps(0.6f, 10f)
        )
    }

    @Test
    fun `纯数字变焦生成到硬件最大倍率`() {
        assertEquals(listOf(1f, 2f, 3f, 8f), CameraControls.zoomSteps(1f, 8f))
        assertEquals(listOf(1f, 2f, 3f, 4f), CameraControls.zoomSteps(1f, 4f))
    }

    @Test
    fun `变焦上限不足 3x 时只保留可达档位`() {
        assertEquals(listOf(1f, 2f), CameraControls.zoomSteps(1f, 2f))
        assertEquals(listOf(1f, 1.5f), CameraControls.zoomSteps(1f, 1.5f))
    }

    @Test
    fun `超广角机型保留下限档位`() {
        assertEquals(listOf(0.5f, 1f, 2f), CameraControls.zoomSteps(0.5f, 2f))
    }

    @Test
    fun `不支持变焦时可用档位为空`() {
        assertTrue(CameraControls.zoomSteps(1f, 1f).isEmpty())
        assertTrue(CameraControls.zoomSteps(1f, 1.005f).isEmpty())
    }

    @Test
    fun `倍率夹取范围且非法值回退 1x`() {
        assertEquals(8f, CameraControls.clampZoom(20f, 1f, 8f))
        assertEquals(1f, CameraControls.clampZoom(0.1f, 1f, 8f))
        assertEquals(1f, CameraControls.clampZoom(Float.NaN, 1f, 8f))
        assertEquals(1f, CameraControls.clampZoom(Float.POSITIVE_INFINITY, 1f, 8f))
        assertEquals(2.5f, CameraControls.clampZoom(2.5f, 0.6f, 8f))
    }

    @Test
    fun `倍率文案与参考图一致`() {
        assertEquals(".6", CameraControls.formatZoom(0.6f, selected = false))
        assertEquals("1x", CameraControls.formatZoom(1f, selected = true))
        assertEquals("2", CameraControls.formatZoom(2f, selected = false))
        assertEquals("3", CameraControls.formatZoom(3f, selected = false))
        assertEquals("10", CameraControls.formatZoom(10f, selected = false))
        assertEquals("1.5x", CameraControls.formatZoom(1.5f, selected = true))
        assertEquals(".6x", CameraControls.formatZoom(0.6f, selected = true))
    }

    @Test
    fun `最近档位命中当前倍率`() {
        assertEquals(2f, CameraControls.nearestStep(listOf(1f, 2f, 3f), 2.2f))
        assertEquals(1f, CameraControls.nearestStep(listOf(1f, 2f, 3f), 1.1f))
        assertNull(CameraControls.nearestStep(emptyList(), 1f))
    }

    @Test
    fun `运行态发布变焦能力并生成可用档位`() {
        CameraRuntime.reset()
        CameraRuntime.onZoomState("back", listOf("back", "front", "back"), 2f, 1f, 8f)
        val snapshot = CameraRuntime.snapshot
        assertEquals("back", snapshot.lens)
        assertEquals(listOf("back", "front"), snapshot.lenses)
        assertEquals(2f, snapshot.zoom)
        assertEquals(listOf(1f, 2f, 3f, 8f), snapshot.zoomSteps)
        assertTrue(snapshot.canSwitch)
        assertTrue(snapshot.zoomSupported)
        CameraRuntime.reset()
    }

    @Test
    fun `切换镜头后倍率能力重置直到新相机上报`() {
        CameraRuntime.reset()
        CameraRuntime.onZoomState("back", listOf("back", "front"), 2f, 1f, 8f)
        CameraRuntime.setLens("front")
        val pending = CameraRuntime.snapshot
        assertEquals("front", pending.lens)
        assertEquals(1f, pending.zoom)
        assertFalse(pending.zoomSupported)
        assertTrue(pending.canSwitch)
        // 前置镜头不支持变焦：上报 1x~1x 后倍率控件保持隐藏
        CameraRuntime.onZoomState("front", listOf("back", "front"), 1f, 1f, 1f)
        assertFalse(CameraRuntime.snapshot.zoomSupported)
        assertTrue(CameraRuntime.snapshot.zoomSteps.isEmpty())
        CameraRuntime.reset()
    }

    @Test
    fun `非法硬件范围与越界倍率被安全收敛`() {
        CameraRuntime.reset()
        CameraRuntime.onZoomState("back", listOf("back"), 99f, 1f, 4f)
        assertEquals(4f, CameraRuntime.snapshot.zoom)
        assertEquals(4f, CameraRuntime.snapshot.zoomMax)
        CameraRuntime.onZoomState("back", listOf("back"), Float.NaN, Float.NaN, 0f)
        assertEquals(1f, CameraRuntime.snapshot.zoom)
        assertEquals(1f, CameraRuntime.snapshot.zoomMin)
        assertEquals(1f, CameraRuntime.snapshot.zoomMax)
        CameraRuntime.reset()
    }
}