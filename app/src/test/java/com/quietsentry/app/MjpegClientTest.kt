package com.quietsentry.app

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread

/**
 * 观看端拉流（PRD FR-08）：帧边界靠 Content-Length，人形框靠帧头下发。
 * 这里用本机 ServerSocket 模拟相机端响应，验证“开流—读一帧—断流”和三种失败原因，
 * 不依赖真机也不碰 TLS。
 */
class MjpegClientTest {

    @Test
    fun `读到完整一帧并解析人形框`() {
        val jpeg = ByteArray(64) { (it + 1).toByte() }
        val port = serve(200, framePayload(jpeg, "0.1,0.2,0.3,0.4|0.5,0.6,0.7,0.8"))

        val client = MjpegClient("127.0.0.1", port, "token-1", "hd")
        assertTrue(client.open())

        val frame = client.readFrame()

        assertArrayEquals(jpeg, frame)
        assertEquals(2, client.personBoxes.size)
        assertEquals(0.1f, client.personBoxes[0][0], 0.0001f)
        assertEquals(0.8f, client.personBoxes[1][3], 0.0001f)
        client.close()
    }

    @Test
    fun `没有框头时保留空列表`() {
        val port = serve(200, framePayload(ByteArray(8) { 7 }, null))

        val client = MjpegClient("127.0.0.1", port, "t", "sd")
        assertTrue(client.open())
        assertEquals(8, client.readFrame()!!.size)
        assertEquals(0, client.personBoxes.size)
        client.close()
    }

    @Test
    fun `流结束后再读返回空`() {
        val port = serve(200, framePayload(ByteArray(4) { 1 }, null))

        val client = MjpegClient("127.0.0.1", port, "t", "sd")
        assertTrue(client.open())
        assertEquals(4, client.readFrame()!!.size)
        // 响应体写完后服务端关闭，第二次读必须返回 null 而不是半帧
        assertNull(client.readFrame())
        client.close()
    }

    @Test
    fun `令牌被拒时标记未授权`() {
        val port = serve(401, ByteArray(0))

        val client = MjpegClient("127.0.0.1", port, "bad", "hd")

        assertFalse(client.open())
        assertEquals(MjpegClient.Failure.UNAUTHORIZED, client.failure)
    }

    @Test
    fun `并发达上限时标记忙碌`() {
        val port = serve(503, ByteArray(0))

        val client = MjpegClient("127.0.0.1", port, "t", "hd")

        assertFalse(client.open())
        assertEquals(MjpegClient.Failure.BUSY, client.failure)
    }

    @Test
    fun `端口无人监听时标记离线`() {
        val closedPort = ServerSocket(0).use { it.localPort }
        val client = MjpegClient("127.0.0.1", closedPort, "t", "hd")

        assertFalse(client.open())
        assertEquals(MjpegClient.Failure.OFFLINE, client.failure)
    }

    /** 起一个只应答一次的极简 HTTP 服务，返回监听端口 */
    private fun serve(status: Int, payload: ByteArray): Int {
        val server = ServerSocket(0)
        thread(isDaemon = true, name = "mjpeg-stub") {
            runCatching {
                server.accept().use { client -> reply(client, status, payload) }
            }
            server.close()
        }
        return server.localPort
    }

    private fun reply(client: Socket, status: Int, payload: ByteArray) {
        val request = client.getInputStream().read(ByteArray(1024))
        if (request <= 0) return
        val head = buildString {
            append("HTTP/1.1 $status Test\r\n")
            append("Content-Length: ${payload.size}\r\n")
            append("Content-Type: multipart/x-mixed-replace; boundary=frame\r\n")
            append("Connection: close\r\n")
            append("\r\n")
        }
        client.getOutputStream().apply {
            write(head.toByteArray(Charsets.US_ASCII))
            write(payload)
            flush()
        }
    }

    private fun framePayload(jpeg: ByteArray, boxes: String?): ByteArray {
        val head = buildString {
            append("--frame\r\n")
            append("Content-Type: image/jpeg\r\n")
            append("Content-Length: ${jpeg.size}\r\n")
            if (boxes != null) append("X-Person-Boxes: $boxes\r\n")
            append("\r\n")
        }.toByteArray(Charsets.US_ASCII)
        return head + jpeg
    }
}
