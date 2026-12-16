package com.quietsentry.app

import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.os.Handler
import android.os.Looper
import java.util.concurrent.LinkedBlockingQueue

/**
 * 对讲下行播放（PRD FR-16）：观看端把 PCM 分块 POST 上来，这里按顺序写进 AudioTrack。
 *
 * 为什么用 16kHz/16bit 单声道裸流而不是 AAC：
 * 不需要编解码器、不需要容器，每一块都能独立播放；对讲只要“听得清”，
 * 用编码换来的那点带宽在局域网里没有意义，却会多出一整条无法在此环境验证的编解码链路。
 *
 * 为什么按“空闲超时”收尾：HTTP 是无状态的，服务端无法从连接本身知道对方已经松手，
 * 只能根据“多久没有新数据”判定结束。
 *
 * 为什么改成入队 + 单消费线程：AudioTrack 的阻塞写入与音频时长绑定（64 KB ≈ 2 秒），
 * 若在请求线程里同步写，8 个工作线程被 5 路对讲就能占满，所有状态轮询与直播接入都会排队。
 * 入队后立即返回，播放时长不再占用 HTTP 工作线程。
 */
object TalkPlayer {

    const val SAMPLE_RATE = 16_000
    /** 16 位单声道：每毫秒 32 字节 */
    private const val BYTES_PER_MS = 32
    /** 1.5 秒没有新数据就判定“松手了”，避免残留缓冲把上一句话拖进下一句 */
    private const val IDLE_STOP_MS = 1_500L
    /**
     * 队列按 500ms 音频块估算：32 块 ≈ 16 秒。
     * 足够吸收网络抖动，又能在对端失控时快速拒绝，避免内存被无限堆积的音频撑大。
     */
    private const val MAX_QUEUED_CHUNKS = 32

    private val handler = Handler(Looper.getMainLooper())
    private val stopWhenIdle = Runnable { release() }
    private val queue = LinkedBlockingQueue<ByteArray>(MAX_QUEUED_CHUNKS)

    /**
     * 播放器抽象：把 AudioTrack 的创建/写入/释放收敛到 [Sink]，JVM 单测可注入假实现
     * 验证“同一路对讲复用同一个播放器”这一回归点（T09024）。
     */
    internal interface Sink {
        /** 返回实际写入字节数，<= 0 视为写入失败 */
        fun write(pcm: ByteArray): Int

        fun release()
    }

    /**
     * 当前这一路对讲使用的播放器。T09024 修复前这里永远为 null：
     * feed() 调用 create() 后没有把新播放器写回，导致每 0.5 秒新建一个 AudioTrack、
     * 旧的既不释放也不复用，很快耗尽系统音频客户端名额，表现为按住对话无声。
     */
    @Volatile
    private var sink: Sink? = null

    /** 播放器创建与释放的短暂临界区；阻塞写入不在这把锁内，不会把主线程卡在 WRITE_BLOCKING 上 */
    private val lock = Any()

    /** 供单测注入假播放器；生产环境保持 null，走 AudioTrack 实现 */
    @Volatile
    internal var sinkFactory: (() -> Sink?)? = null

    /** 服务线程写入、HTTP 线程读取，用 @Volatile 保证“是否在对讲”不会读到过期值 */
    @Volatile
    private var playing = false

    private val worker = Thread({ consume() }, "talk-player").apply {
        isDaemon = true
        start()
    }

    @Synchronized
    fun isPlaying(): Boolean = playing

    /**
     * 入队并立即返回。返回 false 表示队列已满（对端发送速度超过播放速度）。
     * 入队即把 playing 置位：连续分块的上传不应被重复判定成多次“对讲开始”。
     */
    fun enqueue(pcm: ByteArray): Boolean {
        if (pcm.isEmpty()) return false
        val accepted = queue.offer(pcm)
        if (accepted) playing = true
        return accepted
    }

    /** 单消费者线程：按入队顺序阻塞写入，顺序与时长由 AudioTrack 自身保证 */
    private fun consume() {
        while (true) {
            val chunk = runCatching { queue.take() }.getOrNull() ?: continue
            if (!feed(chunk)) {
                // 播放器创建/写入失败时丢弃积压：继续保留只会让观众听到越来越晚的旧声音
                queue.clear()
                playing = false
            }
        }
    }

    private fun feed(pcm: ByteArray): Boolean {
        if (pcm.isEmpty()) return false
        val player = acquire() ?: return false
        val written = runCatching { player.write(pcm) }.getOrDefault(-1)
        if (written <= 0) {
            releaseIfCurrent(player)
            return false
        }
        synchronized(lock) {
            // 写入期间可能已被空闲回收/服务销毁：不能再把 playing 拉回 true
            if (sink !== player) return true
            playing = true
            // 每收到一块就重置空闲计时：只要对方一直按住说话，播放器就一直开着
            handler.removeCallbacks(stopWhenIdle)
            handler.postDelayed(stopWhenIdle, IDLE_STOP_MS)
        }
        return true
    }

    /**
     * 取当前播放器；没有才新建并写回 [sink]。
     * 并发 release 与创建重叠时，只保留先写入的那个，另一个立即释放，避免泄漏第二个 AudioTrack。
     */
    private fun acquire(): Sink? {
        sink?.let { return it }
        val created = createSink() ?: return null
        synchronized(lock) {
            val current = sink
            if (current == null) {
                sink = created
                return created
            }
            runCatching { created.release() }
            return current
        }
    }

    private fun releaseIfCurrent(player: Sink) {
        val current = synchronized(lock) {
            if (sink === player) {
                sink = null
                true
            } else {
                false
            }
        }
        if (current) runCatching { player.release() }
    }

    fun release() {
        handler.removeCallbacks(stopWhenIdle)
        releaseInternal()
    }

    private fun releaseInternal() {
        val player = synchronized(lock) {
            queue.clear()
            playing = false
            val current = sink
            sink = null
            current
        }
        if (player != null) runCatching { player.release() }
    }

    /** 生产实现：新建 AudioTrack 并在初始化成功后开始播放；返回 null 表示设备当前不可用 */
    private fun createSink(): Sink? {
        val factory = sinkFactory
        if (factory != null) return factory()
        return runCatching {
            val minBuffer = AudioTrack.getMinBufferSize(
                SAMPLE_RATE,
                AudioFormat.CHANNEL_OUT_MONO,
                AudioFormat.ENCODING_PCM_16BIT
            )
            if (minBuffer <= 0) return null
            // 最小缓冲容易被"写一块、播一块"的节奏打断出杂音，给两倍余量留出抖动空间
            val bufferSize = maxOf(minBuffer, BYTES_PER_MS * 500)
            val track = AudioTrack.Builder()
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        // 用 MUSIC 而不是 SYSTEM：警笛误触时用户能立刻从音量键关小
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build()
                )
                .setAudioFormat(
                    AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build()
                )
                .setTransferMode(AudioTrack.MODE_STREAM)
                .setBufferSizeInBytes(bufferSize * 2)
                .build()
            if (track.state != AudioTrack.STATE_INITIALIZED) {
                runCatching { track.release() }
                return null
            }
            if (runCatching { track.play() }.isFailure) {
                runCatching { track.release() }
                return null
            }
            object : Sink {
                override fun write(pcm: ByteArray): Int =
                    track.write(pcm, 0, pcm.size, AudioTrack.WRITE_BLOCKING)

                override fun release() {
                    runCatching { track.stop() }
                    runCatching { track.release() }
                }
            }
        }.getOrNull()
    }

    /** 供状态接口判断对讲是否正在进行；界面只需要知道“有没有人说话”，不需要播放进度 */
    fun isActive(): Boolean = playing
}