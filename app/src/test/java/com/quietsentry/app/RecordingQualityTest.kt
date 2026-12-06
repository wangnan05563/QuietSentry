package com.quietsentry.app

import androidx.camera.video.Quality
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class RecordingQualityTest {

    @Test
    fun qualityOrderNeverEscalatesAboveSelected() {
        assertEquals(listOf(Quality.FHD, Quality.HD, Quality.SD), RecordingQuality.FHD.qualityOrder)
        assertEquals(listOf(Quality.HD, Quality.SD), RecordingQuality.HD.qualityOrder)
        assertEquals(listOf(Quality.SD), RecordingQuality.SD.qualityOrder)
    }

    @Test
    fun unknownViewIdIsRejectedInsteadOfFallingBackToDefault() {
        assertNull(RecordingQuality.fromViewId(Int.MIN_VALUE))
    }
}
