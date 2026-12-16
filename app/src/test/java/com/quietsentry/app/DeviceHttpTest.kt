package com.quietsentry.app

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/**
 * 观看端访问相机端 HTTP 服务（PRD §12）。
 *
 * 只覆盖不依赖 JSON 解析的调用：leave / pause / talk / siren / snapshot 以及统一请求执行器。
 * info / status / pair / events 依赖 org.json，而 Android 单测里的 org.json 是桩实现
 * （返回 null/0），在没有引入真实 JSON 依赖前测不出有效结论，故不在本轮伪造通过。
 */
class DeviceHttpTest {

    @Test
    fun `交还令牌成功返回真`() {
        val port = serveOnce(200, ByteArray(0))

        assertTrue(DeviceHttp.leave("127.0.0.1", port, "tok"))
    }

    @Test
    fun `交还令牌失败返回假`() {
        val port = serveOnce(500, "boom".toByteArray())

        assertFalse(DeviceHttp.leave("127.0.0.1", port, "tok"))
    }

    @Test
    fun `远程暂停按状态码判定`() {
        val okPort = serveOnce(200, ByteArray(0))
        assertTrue(DeviceHttp.pause("127.0.0.1", okPort, "tok"))

        val failPort = serveOnce(403, "denied".toByteArray())
        assertFalse(DeviceHttp.pause("127.0.0.1", failPort, "tok"))
    }

    @Test
    fun `对讲上传按状态码判定`() {
        val okPort = serveOnce(200, ByteArray(0))
        assertTrue(DeviceHttp.talk("127.0.0.1", okPort, "tok", ByteArray(16) { 1 }))

        val failPort = serveOnce(500, ByteArray(0))
        assertFalse(DeviceHttp.talk("127.0.0.1", failPort, "tok", ByteArray(16) { 1 }))
    }

    @Test
    fun `威慑成功不解析响应体`() {
        val port = serveOnce(200, ByteArray(0))

        val result = DeviceHttp.siren("127.0.0.1", port, "tok")

        assertTrue(result.ok)
        assertEquals("", result.error)
        assertEquals(0, result.retryAfterSec)
    }

    @Test
    fun `威慑失败回落到 http 状态码`() {
        // 响应体不是 JSON：错误码必须退化为 http_503，而不是给出空错误让界面无法解释
        val port = serveOnce(503, "busy".toByteArray())

        val result = DeviceHttp.torch("127.0.0.1", port, "tok")

        assertFalse(result.ok)
        assertEquals("http_503", result.error)
    }

    @Test
    fun `快照带回服务端时间戳`() {
        val jpeg = ByteArray(3) { 9 }
        val port = serveOnce(200, jpeg, mapOf("X-Timestamp" to "1700000000123"))

        val result = DeviceHttp.snapshot("127.0.0.1", port, "tok")

        assertArrayEquals(jpeg, result?.jpeg)
        assertEquals(1_700_000_000_123L, result?.atMs)
    }

    @Test
    fun `快照非成功状态返回空`() {
        val port = serveOnce(404, ByteArray(0))

        assertNull(DeviceHttp.snapshot("127.0.0.1", port, "tok"))
    }

    @Test
    fun `设备离线时调用返回空`() {
        val closedPort = ServerSocket(0).use { it.localPort }

        assertNull(DeviceHttp.snapshot("127.0.0.1", closedPort, "tok"))
        assertFalse(DeviceHttp.leave("127.0.0.1", closedPort, "tok"))
    }

    @Test
    fun `切换镜头向服务端发送目标镜头`() {
        val captured = AtomicReference("")
        val port = serveOnceCapture(200, ByteArray(0), captured)

        val result = DeviceHttp.switchLens("127.0.0.1", port, "tok", "front")

        assertTrue(result.ok)
        val request = captured.get()
        assertTrue(request.startsWith("POST /api/camera/switch"))
        assertTrue(request.contains("\"lens\":\"front\""))
        assertTrue(request.contains("X-Auth-Token: tok", ignoreCase = true))
    }

    @Test
    fun `切换镜头失败回落到 http 状态码`() {
        val port = serveOnce(400, "{\"error\":\"lens_unavailable\"}".toByteArray())

        val result = DeviceHttp.switchLens("127.0.0.1", port, "tok", "front")

        assertFalse(result.ok)
        assertEquals("http_400", result.error)
    }

    @Test
    fun `变焦向服务端发送倍率数值`() {
        val captured = AtomicReference("")
        val port = serveOnceCapture(200, ByteArray(0), captured)

        val result = DeviceHttp.zoom("127.0.0.1", port, "tok", 2.5f)

        assertTrue(result.ok)
        val request = captured.get()
        assertTrue(request.startsWith("POST /api/camera/zoom"))
        assertTrue(request.contains("\"ratio\":2.5"))
    }

    @Test
    fun `非法倍率不发网络请求`() {
        val closedPort = ServerSocket(0).use { it.localPort }

        val nan = DeviceHttp.zoom("127.0.0.1", closedPort, "tok", Float.NaN)
        val zero = DeviceHttp.zoom("127.0.0.1", closedPort, "tok", 0f)

        assertFalse(nan.ok)
        assertEquals("bad_zoom", nan.error)
        assertFalse(zero.ok)
        assertEquals("bad_zoom", zero.error)
    }

    /** 只应答一次的极简 HTTP 服务；读掉请求体再回包，避免客户端写半截被重置 */
    private fun serveOnce(status: Int, body: ByteArray, headers: Map<String, String> = emptyMap()): Int {
        val server = ServerSocket(0)
        thread(isDaemon = true, name = "http-stub") {
            runCatching {
                server.accept().use { client -> reply(client, status, body, headers) }
            }
            server.close()
        }
        return server.localPort
    }

    /** 捕获完整请求报文（请求行 + 头 + 体）后应答一次，用于断言路径/方法与 JSON 体 */
    private fun serveOnceCapture(status: Int, body: ByteArray, captured: AtomicReference<String>): Int {
        val server = ServerSocket(0)
        thread(isDaemon = true, name = "http-stub-capture") {
            runCatching {
                server.accept().use { client ->
                    val input = client.getInputStream()
                    val buffer = ByteArray(4096)
                    val text = StringBuilder()
                    // 请求头与请求体可能分两次到达：先读到空行，再按 Content-Length 补齐请求体
                    var headerEnd = -1
                    while (headerEnd < 0) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        text.append(String(buffer, 0, read, Charsets.UTF_8))
                        headerEnd = text.indexOf("\r\n\r\n")
                    }
                    if (headerEnd >= 0) {
                        val head = text.substring(0, headerEnd)
                        val contentLength = Regex("(?i)content-length:\\s*(\\d+)")
                            .find(head)?.groupValues?.get(1)?.toIntOrNull() ?: 0
                        var missing = contentLength - (text.length - headerEnd - 4)
                        while (missing > 0) {
                            val read = input.read(buffer, 0, minOf(missing, buffer.size))
                            if (read <= 0) break
                            text.append(String(buffer, 0, read, Charsets.UTF_8))
                            missing -= read
                        }
                    }
                    captured.set(text.toString())
                    val head = "HTTP/1.1 $status Test\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n"
                    client.getOutputStream().apply {
                        write(head.toByteArray(Charsets.US_ASCII))
                        write(body)
                        flush()
                    }
                }
            }
            server.close()
        }
        return server.localPort
    }

    private fun reply(client: Socket, status: Int, body: ByteArray, headers: Map<String, String>) {
        val input = client.getInputStream()
        if (input.read(ByteArray(4096)) <= 0) return
        val head = buildString {
            append("HTTP/1.1 $status Test\r\n")
            append("Content-Length: ${body.size}\r\n")
            headers.forEach { (name, value) -> append("$name: $value\r\n") }
            append("Connection: close\r\n")
            append("\r\n")
        }
        client.getOutputStream().apply {
            write(head.toByteArray(Charsets.US_ASCII))
            write(body)
            flush()
        }
    }
}
