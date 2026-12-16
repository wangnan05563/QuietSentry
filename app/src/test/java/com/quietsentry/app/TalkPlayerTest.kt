package com.quietsentry.app

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/**
 * 对讲下行播放器回归（T09024）。
 *
 * 修复前的缺陷：feed() 拿到 create() 新建的 AudioTrack 后没有写回 track 字段，
 * 于是每一块 0.5 秒音频都会新建一个播放器且旧实例永不释放，系统音频客户端名额
 * 耗尽后对讲直接无声。这里用假 Sink 验证：连续分块复用同一个播放器、释放走真实路径。
 */
class TalkPlayerTest {

    private class FakeSink(private val writeResult: (Int) -> Int = { it }) : TalkPlayer.Sink {
        val chunks = mutableListOf<ByteArray>()
        var released = false

        override fun write(pcm: ByteArray): Int {
            chunks += pcm.copyOf()
            return writeResult(pcm.size)
        }

        override fun release() {
            released = true
        }
    }

    private val created = mutableListOf<FakeSink>()

    @Before
    fun setUp() {
        TalkPlayer.release()
        created.clear()
        TalkPlayer.sinkFactory = { FakeSink().also { created += it } }
    }

    @After
    fun tearDown() {
        TalkPlayer.sinkFactory = null
        TalkPlayer.release()
    }

    @Test
    fun `连续分块只创建一个播放器并顺序写入`() {
        val first = ByteArray(16_000) { 1 }
        val second = ByteArray(16_000) { 2 }

        assertTrue(TalkPlayer.enqueue(first))
        assertTrue(TalkPlayer.enqueue(second))

        waitUntil { created.firstOrNull()?.chunks?.size == 2 }
        assertEquals("同一路对讲不应每块重建播放器", 1, created.size)
        val sink = created.single()
        assertEquals(1.toByte(), sink.chunks[0][0])
        assertEquals(2.toByte(), sink.chunks[1][0])
        waitUntil { TalkPlayer.isPlaying() }
    }

    @Test
    fun `释放会停止并释放当前播放器且清空播放态`() {
        assertTrue(TalkPlayer.enqueue(ByteArray(16_000)))
        waitUntil { created.firstOrNull()?.chunks?.size == 1 }

        TalkPlayer.release()

        assertEquals(1, created.size)
        assertTrue("释放后当前播放器必须被 stop/release", created.single().released)
        assertFalse(TalkPlayer.isPlaying())
    }

    @Test
    fun `写入失败会释放当前播放器且下一块重新创建`() {
        var failFirst = true
        TalkPlayer.sinkFactory = {
            val sink = FakeSink(writeResult = { size ->
                if (failFirst) {
                    failFirst = false
                    0
                } else {
                    size
                }
            })
            created += sink
            sink
        }

        assertTrue(TalkPlayer.enqueue(ByteArray(16_000)))
        waitUntil { created.firstOrNull()?.released == true }
        assertEquals(1, created.size)

        assertTrue(TalkPlayer.enqueue(ByteArray(16_000)))
        waitUntil { created.size == 2 && created[1].chunks.size == 1 }
        assertEquals(2, created.size)
        assertTrue(created[1].chunks.single().isNotEmpty())
    }

    private fun waitUntil(timeoutMs: Long = 3_000L, condition: () -> Boolean) {
        val deadline = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < deadline) {
            if (condition()) return
            Thread.sleep(10)
        }
        assertTrue("等待条件超时（${timeoutMs}ms）", condition())
    }
}