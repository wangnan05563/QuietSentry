package com.quietsentry.app

import android.content.Context
import android.os.Build
import android.util.Log

/**
 * 局域网服务的常驻宿主（PRD FR-02 / FR-15）。
 *
 * 为什么从 CaptureService 搬到这里：配对整个流程都发生在“待机”状态——
 * 用户先在观看端看到设备在线，再扫码换令牌，最后才可能开始值守。
 * 若把服务绑在采集生命周期上，待机时设备在局域网里根本不存在，
 * “在线·待机”这条 PRD 要求的设备状态就无从体现。
 *
 * 代价是监听端口常驻，但端点除 /api/info、/api/pair 外一律要令牌，
 * 且服务只绑定本机网卡、不开公网映射，暴露面与原来相同。
 */
object LanServerHost {

    private const val TAG = "LanServerHost"

    private var server: DeviceServer? = null
    private var advertiser: LanAdvertiser? = null

    /** 幂等启动；返回实际端口，端口段全被占用时返回 null（不影响本地采集与回看） */
    @Synchronized
    fun ensure(context: Context): Int? {
        server?.let { return it.port }
        val app = context.applicationContext
        val pairing = PairingStore(app)
        val instance = DeviceServer(app, EventStore(app), pairing)
        val port = runCatching { instance.start() }.getOrElse {
            Log.w(TAG, "lan server unavailable", it)
            return null
        }
        // mDNS 失败不算致命：用户仍可用二维码里的 IP 手输，只是失去自动发现
        runCatching {
            LanAdvertiser(app).also {
                // 带上 TLS 端口：PC 控制台只允许经 HTTPS 配对，缺了这个键会被判 HTTP-only
                it.advertise(port, pairing.fingerprint(), Build.MODEL, instance.tlsPort)
                advertiser = it
            }
        }.onFailure { Log.w(TAG, "mdns advertise failed", it) }
        // RTSP 与 ONVIF 与 HTTP 服务同生命周期：设备发现阶段就要能连上，不能等到开始值守
        runCatching { RtspServer.ensure(app) }.onFailure { Log.w(TAG, "rtsp unavailable", it) }
        runCatching {
            OnvifService.ensureDiscovery(app) { instance.port }
        }.onFailure { Log.w(TAG, "onvif discovery unavailable", it) }
        server = instance
        return port
    }

    @Synchronized
    fun port(): Int = server?.port ?: 0

    /** 当前实时观看人数；采集侧据此决定是否降频 JPEG 编码（无人看时编码纯属浪费） */
    fun watchingCount(): Int = server?.watchingCount() ?: 0

    /** 断开第三方（Basic 认证）连接；自有观看端不受影响，见 DeviceServer.kickThirdParty */
    fun kickThirdParty(): Int = server?.kickThirdParty() ?: 0

    /** 目前只有测试或进程级重置需要用；正常使用中服务不随值守停止 */
    @Synchronized
    fun stop() {
        advertiser?.stop()
        advertiser = null
        server?.stop()
        server = null
        RtspServer.stop()
        OnvifService.stopDiscovery()
    }
}
