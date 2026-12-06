package com.quietsentry.app

import android.app.AlertDialog
import android.app.TimePickerDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import android.text.InputType
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * 设置与诊断（PRD FR-17 与 FR-09 的可配置入口）。
 *
 * 免打扰与接收级别直接写 AlertPolicy 的 prefs：EventNotifier 每次发通知前都会重读，
 * 所以这里改完立刻生效，不需要重启值守服务，也不需要通知服务做一次“刷新”。
 */
class SettingsActivity : AppCompatActivity() {

    private lateinit var quietSwitch: SwitchCompat
    private lateinit var quietStart: Button
    private lateinit var quietEnd: Button
    private lateinit var quietHint: TextView
    private lateinit var planSwitch: SwitchCompat
    private lateinit var planStart: Button
    private lateinit var planEnd: Button
    private lateinit var planHint: TextView
    private lateinit var levelGroup: RadioGroup
    private lateinit var qualityGroup: RadioGroup
    private lateinit var resultContainer: LinearLayout
    private lateinit var summary: TextView
    private lateinit var pinSwitch: SwitchCompat
    private lateinit var pinChange: Button
    private lateinit var maskButton: Button
    private lateinit var chargeOnlySwitch: SwitchCompat
    private lateinit var integrationSwitch: SwitchCompat
    private lateinit var integrationAddress: TextView
    private lateinit var updateButton: Button
    private lateinit var updateVersion: TextView
    private lateinit var updateProgress: ProgressBar

    /** 最近一次检查到的新版本；下载与“打开发布页”都复用它，不再发第二次请求 */
    private var pendingRelease: UpdateChecker.Release? = null
    private var pendingDownload: UpdateDownloader.Record? = null
    private var downloadPoll: Runnable? = null
    private var awaitingInstallPermission = false
    private val downloadHandler = Handler(Looper.getMainLooper())

    private var quiet = AlertPolicy.Quiet(false, 0, 0)
    private var plan = AlertPolicy.DetectPlan(false, 8 * 60, 22 * 60)
    private var checks: List<Diagnostics.Check> = emptyList()

    /** 程序化回填开关同样会触发监听器，用它区分"用户操作"与"渲染状态" */
    private var renderingPin = false

    /** 画质 RadioGroup.check() 也会触发监听器，避免回填时重复写 prefs */
    private var renderingQuality = false

    private var renderingIntegration = false

    /** 降低保护的动作已在本页确认过本人，会话内不重复弹 PIN */
    private var pinVerified = false

    private val createDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("text/plain")
    ) { uri ->
        if (uri == null) return@registerForActivityResult
        val ok = runCatching {
            contentResolver.openOutputStream(uri)?.use {
                it.write(Diagnostics.exportReport(this, checks).toByteArray())
            } ?: error("no stream")
        }.isSuccess
        Toast.makeText(
            this,
            if (ok) R.string.settings_diag_exported else R.string.settings_diag_export_failed,
            Toast.LENGTH_SHORT
        ).show()
    }

    private val createAuditDocument = registerForActivityResult(
        ActivityResultContracts.CreateDocument("text/plain")
    ) { uri ->
        if (uri == null) return@registerForActivityResult
        val ok = runCatching {
            contentResolver.openOutputStream(uri)?.use {
                it.write(AuditLog.exportText(this).toByteArray())
            } ?: error("no stream")
        }.isSuccess
        if (ok) AuditLog.record(this, AuditLog.EXPORT, "导出审计日志")
        Toast.makeText(
            this,
            if (ok) R.string.audit_export_saved else R.string.audit_export_failed,
            Toast.LENGTH_SHORT
        ).show()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_settings)

        // 设计文档把「镜头与画质」放在最前：MVP 没有画质档位，先把设备真实能力摆出来，
        // 用户至少能确认“这台机器能录到多大”，而不是以为应用在偷偷降画质
        val lensSummary = findViewById<TextView>(R.id.settings_lens_summary)
        lensSummary.text = runCatching {
            CameraCapabilities.describePrimary(this)
        }.getOrNull() ?: getString(R.string.settings_lens_unavailable)

        // 画质档位：越低越省热，2h 长稳推荐 720p；下一次开始值守生效
        qualityGroup = findViewById(R.id.settings_quality_group)
        renderQuality()
        qualityGroup.setOnCheckedChangeListener { _, checkedId ->
            if (renderingQuality) return@setOnCheckedChangeListener
            val next = RecordingQuality.fromViewId(checkedId) ?: run {
                // 未知 id 不写 prefs，也不假装选中了默认档
                renderQuality()
                return@setOnCheckedChangeListener
            }
            RecordingQuality.set(this, next)
            renderQualityHint()
        }

        quietSwitch = findViewById(R.id.settings_quiet_switch)
        quietStart = findViewById(R.id.settings_quiet_start)
        quietEnd = findViewById(R.id.settings_quiet_end)
        quietHint = findViewById(R.id.settings_quiet_hint)
        levelGroup = findViewById(R.id.settings_level_group)
        resultContainer = findViewById(R.id.settings_diag_result)
        summary = findViewById(R.id.settings_diag_summary)
        pinSwitch = findViewById(R.id.settings_pin_switch)
        pinChange = findViewById(R.id.settings_pin_change)
        maskButton = findViewById(R.id.settings_mask)
        // T04033：仅充电时值守此前只有默认值没有开关，用户改不了也看不到当前取值
        chargeOnlySwitch = findViewById(R.id.settings_charge_only_switch)
        chargeOnlySwitch.isChecked = PowerGuard.chargeOnly(this)
        chargeOnlySwitch.setOnCheckedChangeListener { _, checked ->
            PowerGuard.setChargeOnly(this, checked)
        }

        // 黑屏拍照震动反馈（T04023）：黑屏无快门动画，震动是唯一确认，尊重用户可关的选择
        val shutterSwitch = findViewById<SwitchCompat>(R.id.settings_shutter_switch)
        shutterSwitch.isChecked = ShutterFeedback.enabled(this)
        shutterSwitch.setOnCheckedChangeListener { _, checked ->
            ShutterFeedback.setEnabled(this, checked)
        }

        // 音量键快门（T04034）：与系统音量互斥，默认关，代价在提示里写清
        val volumeShutterSwitch = findViewById<SwitchCompat>(R.id.settings_volume_shutter_switch)
        volumeShutterSwitch.isChecked = VolumeShutter.enabled(this)
        volumeShutterSwitch.setOnCheckedChangeListener { _, checked ->
            VolumeShutter.setEnabled(this, checked)
        }

        findViewById<Button>(R.id.settings_back).setOnClickListener { finish() }
        findViewById<Button>(R.id.settings_diag_run).setOnClickListener { runDiagnostics() }
        findViewById<Button>(R.id.settings_diag_export).setOnClickListener {
            if (checks.isEmpty()) checks = Diagnostics.run(this)
            createDocument.launch("quietsentry-diag.txt")
        }
        findViewById<Button>(R.id.settings_quick_pairing).setOnClickListener {
            startActivity(Intent(this, PairingActivity::class.java))
        }
        findViewById<Button>(R.id.settings_quick_devices).setOnClickListener {
            startActivity(Intent(this, DeviceListActivity::class.java))
        }

        updateVersion = findViewById(R.id.settings_update_version)
        updateVersion.text =
            getString(R.string.settings_update_version, UpdateChecker.current(this).versionName)
        updateButton = findViewById(R.id.settings_update_check)
        updateButton.setOnClickListener {
            val release = pendingRelease
            if (release != null && UpdateChecker.isNewer(UpdateChecker.current(this).versionName, release.version)) {
                startUpdate(release)
            } else {
                checkUpdate(silent = false)
            }
        }
        updateProgress = findViewById(R.id.settings_update_progress)
        pendingDownload = UpdateDownloader.lastRecord(this)

        quiet = AlertPolicy.quiet(this)
        quietSwitch.setOnCheckedChangeListener { _, checked ->
            quiet = quiet.copy(enabled = checked)
            persistQuiet()
        }
        quietStart.setOnClickListener {
            pickTime(quiet.startMin) { quiet = quiet.copy(startMin = it); persistQuiet() }
        }
        quietEnd.setOnClickListener {
            pickTime(quiet.endMin) { quiet = quiet.copy(endMin = it); persistQuiet() }
        }
        renderQuiet()

        planSwitch = findViewById(R.id.settings_plan_switch)
        planStart = findViewById(R.id.settings_plan_start)
        planEnd = findViewById(R.id.settings_plan_end)
        planHint = findViewById(R.id.settings_plan_hint)
        plan = AlertPolicy.detectPlan(this)
        planSwitch.setOnCheckedChangeListener { _, checked ->
            plan = plan.copy(enabled = checked)
            persistPlan()
        }
        planStart.setOnClickListener {
            pickTime(plan.startMin) { plan = plan.copy(startMin = it); persistPlan() }
        }
        planEnd.setOnClickListener {
            pickTime(plan.endMin) { plan = plan.copy(endMin = it); persistPlan() }
        }
        renderPlan()

        renderLevel()
        levelGroup.setOnCheckedChangeListener { _, checkedId ->
            AlertPolicy.setMinLevel(this, levelOf(checkedId))
        }

        renderLastSummary()
        bindPrivacy()
        bindIntegration()
        // 进入设置页即自动比对一次内置仓库版本；节流避免反复打开设置时白白消耗 API 配额
        autoCheckUpdate()
    }

    override fun onResume() {
        super.onResume()
        // 监听端口可能在本页创建之后才就绪（服务随 App 启动），回到前台时重算一次地址
        if (::integrationAddress.isInitialized) renderIntegration()
        resumePendingDownload()
    }

    override fun onDestroy() {
        downloadPoll?.let(downloadHandler::removeCallbacks)
        super.onDestroy()
    }

    /**
     * 第三方集成（PRD FR-15）：默认关闭，开启必须先经过一次明确的隐私确认。
     * 确认放在这里而不是服务端：暴露面是否扩大是用户的决定，不能由某个 HTTP 请求替他做主。
     */
    private fun bindIntegration() {
        integrationSwitch = findViewById(R.id.settings_integration_switch)
        integrationAddress = findViewById(R.id.settings_integration_address)
        renderIntegration()
        integrationSwitch.setOnCheckedChangeListener { _, checked ->
            if (renderingIntegration) return@setOnCheckedChangeListener
            // 开启与关闭都不直接落库：开启要先弹提示，关闭要先踢连接，逻辑都在下面的方法里
            if (checked) confirmEnableIntegration() else disableIntegration()
        }
        findViewById<Button>(R.id.settings_integration_token).setOnClickListener {
            if (!LanIntegration.isEnabled(this)) return@setOnClickListener
            LanIntegration.resetToken(this)
            renderIntegration()
            Toast.makeText(this, R.string.settings_integration_token_done, Toast.LENGTH_SHORT).show()
        }
        findViewById<Button>(R.id.settings_integration_disable).setOnClickListener {
            if (!LanIntegration.isEnabled(this)) return@setOnClickListener
            disableIntegration()
            Toast.makeText(this, R.string.settings_integration_disabled, Toast.LENGTH_SHORT).show()
        }
    }

    private fun confirmEnableIntegration() {
        AlertDialog.Builder(this)
            .setTitle(R.string.settings_integration_enable_title)
            .setMessage(R.string.settings_integration_enable_message)
            .setPositiveButton(R.string.settings_integration_enable_ok) { _, _ -> setIntegrationEnabled() }
            // 取消必须回填，否则开关停在“开”而服务其实没开
            .setNegativeButton(R.string.settings_integration_cancel) { _, _ -> renderIntegration() }
            .setCancelable(false)
            .show()
    }

    private fun setIntegrationEnabled() {
        LanIntegration.setEnabled(this, true)
        // 集成端点复用的就是这台监听服务；服务没起来时地址无从展示，必须先确保端口就绪
        if (LanServerHost.ensure(applicationContext) == null) {
            LanIntegration.setEnabled(this, false)
            Toast.makeText(this, R.string.settings_integration_not_running, Toast.LENGTH_SHORT).show()
            renderIntegration()
            return
        }
        AuditLog.record(this, AuditLog.INTEGRATION, "开启第三方集成")
        renderIntegration()
    }

    private fun disableIntegration() {
        LanIntegration.setEnabled(this, false)
        // 已接入的外部客户端必须当场断开：只关开关会让它们的连接继续推流到关闭为止
        LanServerHost.kickThirdParty()
        AuditLog.record(this, AuditLog.INTEGRATION, "关闭第三方集成")
        renderIntegration()
    }

    private fun renderIntegration() {
        val enabled = LanIntegration.isEnabled(this)
        renderingIntegration = true
        integrationSwitch.isChecked = enabled
        renderingIntegration = false
        if (!enabled) {
            integrationAddress.text = ""
            return
        }
        val port = LanServerHost.port()
        val ip = PairingQr.localIpv4(this)
        integrationAddress.text = if (port <= 0 || ip == null) {
            getString(R.string.settings_integration_address_off)
        } else {
            getString(
                R.string.settings_integration_address,
                "http://$ip:$port/web",
                LanIntegration.USERNAME,
                LanIntegration.token(this)
            )
        }
    }

    private fun bindPrivacy() {
        renderPin()
        renderMask()
        pinSwitch.setOnCheckedChangeListener { _, checked ->
            if (renderingPin) return@setOnCheckedChangeListener
            if (checked) requestSetPin() else requestClearPin()
        }
        pinChange.setOnClickListener { ensureUnlocked { requestSetPin() } }
        maskButton.setOnClickListener { showMaskChooser() }
        findViewById<Button>(R.id.settings_audit_open).setOnClickListener { showAudit() }
    }

    private fun renderPin() {
        val hasPin = PrivacyGuard.hasPin(this)
        renderingPin = true
        pinSwitch.isChecked = hasPin
        renderingPin = false
        // 没有 PIN 时“修改”没有对象，禁用比点了再报错更省一次操作
        pinChange.isEnabled = hasPin
    }

    /**
     * 关闭或修改应用锁都只会降低保护强度，必须确认是本人操作。
     * 校验放在动作之前而不是页面创建时：只是看看设置不该被反复挡在门外。
     */
    private fun ensureUnlocked(onOk: () -> Unit) {
        if (pinVerified || PrivacyGuard.allow(this)) {
            pinVerified = true
            onOk()
            return
        }
        PrivacyGuard.prompt(this) { ok ->
            if (ok) {
                pinVerified = true
                onOk()
            } else {
                // 取消或输错都要按真实存储状态回填，否则开关停在“开”而实际并未开启
                renderPin()
            }
        }
    }

    private fun requestSetPin() {
        val input = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_NUMBER or InputType.TYPE_NUMBER_VARIATION_PASSWORD
            hint = getString(R.string.pin_hint)
            setSingleLine()
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.pin_set_title)
            .setMessage(R.string.pin_set_hint)
            .setView(input)
            .setPositiveButton(R.string.pin_ok) { _, _ -> applyPin(input.text.toString()) }
            .setNegativeButton(R.string.pin_cancel) { _, _ -> renderPin() }
            // 返回键关闭也要回填，否则开关停在“开”，用户会以为 PIN 已经设成
            .setOnCancelListener { renderPin() }
            .show()
    }

    private fun applyPin(pin: String) {
        val ok = PrivacyGuard.setPin(this, pin)
        Toast.makeText(
            this,
            if (ok) R.string.pin_set_done else R.string.pin_format_invalid,
            Toast.LENGTH_SHORT
        ).show()
        if (ok) pinVerified = true
        renderPin()
    }

    private fun requestClearPin() = ensureUnlocked {
        AlertDialog.Builder(this)
            .setTitle(R.string.pin_clear_title)
            .setMessage(R.string.pin_clear_message)
            .setPositiveButton(R.string.pin_ok) { _, _ ->
                PrivacyGuard.clearPin(this)
                Toast.makeText(this, R.string.pin_cleared, Toast.LENGTH_SHORT).show()
                renderPin()
            }
            .setNegativeButton(R.string.pin_cancel) { _, _ -> renderPin() }
            .setOnCancelListener { renderPin() }
            .show()
    }

    private fun showMaskChooser() {
        val modes = PrivacyGuard.MaskMode.entries
        val labels = modes.map { getString(it.labelRes) }
        AlertDialog.Builder(this)
            .setTitle(R.string.settings_mask)
            .setSingleChoiceItems(
                labels.toTypedArray(),
                modes.indexOf(PrivacyGuard.maskMode(this))
            ) { dialog, which ->
                PrivacyGuard.setMaskMode(this, modes[which])
                renderMask()
                dialog.dismiss()
            }
            .setNegativeButton(R.string.pin_cancel, null)
            .show()
    }

    private fun renderMask() {
        val label = getString(PrivacyGuard.maskMode(this).labelRes)
        maskButton.text = getString(R.string.settings_mask_value, label)
    }

    private fun showAudit() {
        val entries = AuditLog.recent(this, AUDIT_LIMIT)
        val body = if (entries.isEmpty()) {
            getString(R.string.audit_empty)
        } else {
            val format = SimpleDateFormat("MM-dd HH:mm:ss", Locale.US)
            entries.joinToString("\n") {
                "${format.format(Date(it.at))} [${AuditLog.typeLabel(it.type)}] ${it.detail}"
            }
        }
        // 上百条记录会超出对话框可视高度，套一层滚动容器，否则只能看到开头几条
        val text = TextView(this).apply {
            this.text = body
            textSize = 13f
            setPadding(dp(16), dp(8), dp(16), dp(8))
        }
        AlertDialog.Builder(this)
            .setTitle(R.string.audit_title)
            .setView(ScrollView(this).apply { addView(text) })
            .setPositiveButton(R.string.pin_ok, null)
            .setNeutralButton(R.string.settings_audit_export) { _, _ ->
                createAuditDocument.launch("quietsentry-audit.txt")
            }
            .show()
    }

    private fun persistPlan() {
        AlertPolicy.setDetectPlan(this, plan)
        renderPlan()
    }

    private fun renderPlan() {
        planSwitch.isChecked = plan.enabled
        planStart.text = plan.startLabel()
        planEnd.text = plan.endLabel()
        planHint.text = if (plan.crossesMidnight) {
            getString(R.string.settings_plan_cross_midnight)
        } else {
            getString(R.string.settings_plan_hint)
        }
    }

    private fun persistQuiet() {
        AlertPolicy.setQuiet(this, quiet)
        renderQuiet()
    }

    private fun renderQuiet() {
        quietSwitch.isChecked = quiet.enabled
        quietStart.text = getString(R.string.settings_quiet_start, quiet.startLabel())
        quietEnd.text = getString(R.string.settings_quiet_end, quiet.endLabel())
        // 关闭时禁用时间按钮：让人以为“关了还能改时间”会带来一次无效操作
        quietStart.isEnabled = quiet.enabled
        quietEnd.isEnabled = quiet.enabled
        quietHint.text = when {
            !quiet.enabled -> getString(R.string.settings_quiet_hint_off)
            quiet.crossesMidnight -> getString(
                R.string.settings_quiet_hint_cross, quiet.startLabel(), quiet.endLabel()
            )
            else -> getString(R.string.settings_quiet_hint_on, quiet.startLabel(), quiet.endLabel())
        }
    }

    /** 统一用 24 小时制选择器，避免和系统 12 小时制混在一起让用户误判 22:00 与 10:00 */
    private fun pickTime(initialMinuteOfDay: Int, onPicked: (Int) -> Unit) {
        TimePickerDialog(
            this,
            { _, hour, minute -> onPicked(hour * 60 + minute) },
            initialMinuteOfDay / 60,
            initialMinuteOfDay % 60,
            true,
        ).show()
    }

    private fun renderQuality() {
        val selected = RecordingQuality.selected(this)
        renderingQuality = true
        try {
            qualityGroup.check(selected.viewId)
        } finally {
            renderingQuality = false
        }
        renderQualityHint()
    }

    private fun renderQualityHint() {
        val selected = RecordingQuality.selected(this)
        val negotiated = RecordingQuality.lastNegotiated(this)
        val text = when {
            negotiated != null && negotiated != selected -> getString(
                R.string.settings_quality_negotiated,
                getString(selected.labelRes),
                getString(negotiated.labelRes),
            )
            // 1080p 是热保护高风险档：默认允许选，但必须把长稳风险说清楚
            selected == RecordingQuality.FHD -> getString(R.string.settings_quality_fhd_warning)
            else -> getString(R.string.settings_quality_hint, getString(selected.labelRes))
        }
        findViewById<TextView>(R.id.settings_quality_hint).text = text
    }

    private fun renderLevel() {
        val id = when (AlertPolicy.minLevel(this)) {
            AlertLevel.INFO -> R.id.settings_level_all
            AlertLevel.URGENT -> R.id.settings_level_urgent
            AlertLevel.NORMAL -> R.id.settings_level_normal
        }
        levelGroup.check(id)
    }

    private fun levelOf(checkedId: Int): AlertLevel = when (checkedId) {
        R.id.settings_level_all -> AlertLevel.INFO
        R.id.settings_level_urgent -> AlertLevel.URGENT
        else -> AlertLevel.NORMAL
    }

    /**
     * 在线更新（FR-17）：只比对 GitHub Releases 的公开版本，不做应用内静默下载。
     * 静默检查失败不打扰用户——设置页打开时网络不可用是常态，弹提示只会制造噪音。
     */
    private fun autoCheckUpdate() {
        val prefs = getSharedPreferences(UPDATE_PREFS, MODE_PRIVATE)
        val last = prefs.getLong(KEY_UPDATE_AT, 0L)
        if (System.currentTimeMillis() - last < UPDATE_INTERVAL_MS) return
        prefs.edit().putLong(KEY_UPDATE_AT, System.currentTimeMillis()).apply()
        checkUpdate(silent = true)
    }

    private fun checkUpdate(silent: Boolean) {
        val version = UpdateChecker.current(this).versionName
        if (!silent) {
            updateButton.isEnabled = false
            // 结果写在版本行而不是再弹一个 Toast：系统对连续 Toast 的替换并不可靠，
            // 实测 Android 15 上第二个 Toast 会被 ToastPresenter 直接丢弃，用户看不到任何结论
            updateVersion.text = getString(R.string.settings_update_checking_version, version)
        }
        UpdateChecker.check { result ->
            if (isFinishing || isDestroyed) return@check
            updateButton.isEnabled = true
            result.onSuccess { release ->
                if (release != null && UpdateChecker.isNewer(version, release.version)) {
                    pendingRelease = release
                    updateVersion.text = getString(R.string.settings_update_version, version)
                    // 检测到新版本后，主按钮直接变成“立即更新”，用户不必再点一次检查
                    updateButton.setText(R.string.settings_update_install)
                    showUpdateAvailable(version, release)
                } else {
                    pendingRelease = null
                    updateButton.setText(R.string.settings_update_check)
                    updateVersion.text = getString(R.string.settings_update_latest, version)
                }
            }.onFailure { error ->
                pendingRelease = null
                updateButton.setText(R.string.settings_update_check)
                updateVersion.text = if (error is UpdateChecker.NoRepoException) {
                    getString(R.string.settings_update_unbuilt, version)
                } else {
                    getString(R.string.settings_update_failed, version)
                }
            }
        }
    }

    private fun showUpdateAvailable(current: String, release: UpdateChecker.Release) {
        // 发布说明可能很长，对话框只展示前 500 字，完整内容交给发布页
        val notes = release.notes.trim().take(500)
        val hasApk = !release.apkUrl.isNullOrBlank() && UpdateDownloader.isTrustedApkUrl(release.apkUrl)
        val builder = AlertDialog.Builder(this)
            .setTitle(getString(R.string.settings_update_available_title, release.version))
            .setMessage(
                getString(
                    R.string.settings_update_available_message,
                    current,
                    release.version,
                    notes.ifEmpty { getString(R.string.settings_update_no_notes) }
                )
            )
            .setPositiveButton(
                if (hasApk) R.string.settings_update_install else R.string.settings_update_open
            ) { _, _ ->
                if (hasApk) startUpdate(release) else openReleasePage(release)
            }
            .setNegativeButton(R.string.settings_update_later, null)
        if (hasApk) {
            builder.setNeutralButton(R.string.settings_update_open) { _, _ -> openReleasePage(release) }
        }
        builder.show()
    }

    /** 点击“立即更新”后的入口：先确认安装权限，再交给系统下载器 */
    private fun startUpdate(release: UpdateChecker.Release) {
        val url = release.apkUrl.orEmpty()
        if (!UpdateDownloader.isTrustedApkUrl(url)) {
            Toast.makeText(this, R.string.settings_update_no_apk, Toast.LENGTH_LONG).show()
            openReleasePage(release)
            return
        }
        if (!UpdateDownloader.canInstall(this)) {
            pendingRelease = release
            awaitingInstallPermission = true
            showInstallPermission()
            return
        }
        enqueueDownload(release)
    }

    private fun showInstallPermission() {
        AlertDialog.Builder(this)
            .setTitle(R.string.settings_update_permission_title)
            .setMessage(R.string.settings_update_permission_message)
            .setPositiveButton(R.string.settings_update_permission_open) { _, _ ->
                startActivity(
                    Intent(
                        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:$packageName")
                    )
                )
            }
            .setNegativeButton(android.R.string.cancel) { _, _ ->
                awaitingInstallPermission = false
                pendingRelease = null
            }
            .setCancelable(false)
            .show()
    }

    private fun enqueueDownload(release: UpdateChecker.Release) {
        awaitingInstallPermission = false
        val id = try {
            UpdateDownloader.enqueue(this, release)
        } catch (error: Exception) {
            Toast.makeText(this, R.string.settings_update_download_failed, Toast.LENGTH_LONG).show()
            return
        }
        pendingDownload = UpdateDownloader.Record(id, release.version, release.apkUrl.orEmpty())
        updateProgress.visibility = ProgressBar.VISIBLE
        updateProgress.max = 100
        updateProgress.progress = 0
        updateVersion.text = getString(R.string.settings_update_downloading, 0)
        pollDownload(id)
    }

    private fun pollDownload(id: Long) {
        downloadPoll?.let(downloadHandler::removeCallbacks)
        val record = pendingDownload ?: return
        val progress = UpdateDownloader.query(this, id)
        when (progress.status) {
            android.app.DownloadManager.STATUS_RUNNING,
            android.app.DownloadManager.STATUS_PENDING,
            android.app.DownloadManager.STATUS_PAUSED -> {
                updateProgress.visibility = ProgressBar.VISIBLE
                updateProgress.progress = progress.percent
                updateVersion.text = getString(R.string.settings_update_downloading, progress.percent)
                val again = Runnable { pollDownload(id) }
                downloadPoll = again
                downloadHandler.postDelayed(again, 600L)
            }

            android.app.DownloadManager.STATUS_SUCCESSFUL -> {
                updateProgress.progress = 100
                updateVersion.text = getString(R.string.settings_update_verifying)
                val finish = Runnable { finishDownload(record) }
                downloadPoll = finish
                downloadHandler.postDelayed(finish, 200L)
            }

            else -> {
                updateProgress.visibility = ProgressBar.GONE
                updateVersion.text = getString(R.string.settings_update_download_failed)
                updateButton.setText(R.string.settings_update_check)
                UpdateDownloader.clear(this)
                pendingDownload = null
            }
        }
    }

    private fun finishDownload(record: UpdateDownloader.Record) {
        updateProgress.visibility = ProgressBar.GONE
        val apk = UpdateDownloader.apkFile(this, record.version)
        if (!UpdateDownloader.hasSameSigner(this, apk)) {
            apk.delete()
            UpdateDownloader.clear(this)
            pendingDownload = null
            updateVersion.text = getString(R.string.settings_update_signature_bad)
            updateButton.setText(R.string.settings_update_check)
            Toast.makeText(this, R.string.settings_update_signature_bad, Toast.LENGTH_LONG).show()
            return
        }
        updateVersion.text = getString(R.string.settings_update_ready, record.version)
        AlertDialog.Builder(this)
            .setTitle(R.string.settings_update_install_prompt)
            .setMessage(getString(R.string.settings_update_install_message, record.version))
            .setPositiveButton(R.string.settings_update_install_now) { _, _ ->
                UpdateDownloader.install(this, apk)
                UpdateDownloader.clear(this)
                pendingDownload = null
            }
            .setNegativeButton(R.string.settings_update_later, null)
            .show()
    }

    /** 从系统设置授权返回、或下载在后台完成后，回到本页继续原流程 */
    private fun resumePendingDownload() {
        if (awaitingInstallPermission && UpdateDownloader.canInstall(this)) {
            val release = pendingRelease
            awaitingInstallPermission = false
            if (release != null) {
                enqueueDownload(release)
                return
            }
        }
        val record = pendingDownload ?: return
        if (!UpdateChecker.isNewer(UpdateChecker.current(this).versionName, record.version)) {
            UpdateDownloader.clear(this)
            pendingDownload = null
            updateProgress.visibility = ProgressBar.GONE
            updateButton.setText(R.string.settings_update_check)
            return
        }
        when (UpdateDownloader.query(this, record.id).status) {
            android.app.DownloadManager.STATUS_SUCCESSFUL -> finishDownload(record)
            android.app.DownloadManager.STATUS_FAILED -> {
                UpdateDownloader.clear(this)
                pendingDownload = null
                updateProgress.visibility = ProgressBar.GONE
                updateVersion.text = getString(R.string.settings_update_download_failed)
                updateButton.setText(R.string.settings_update_check)
            }

            else -> pollDownload(record.id)
        }
    }

    private fun openReleasePage(release: UpdateChecker.Release) {
        // 优先跳发布页而不是直链 APK：用户需要先看到版本说明与签名来源，再决定是否中断值守升级
        val url = release.pageUrl.ifEmpty { release.apkUrl.orEmpty() }
        if (!UpdateChecker.openPage(this, url)) {
            Toast.makeText(this, R.string.settings_update_open_failed, Toast.LENGTH_SHORT).show()
        }
    }

    private fun runDiagnostics() {
        checks = Diagnostics.run(this)
        resultContainer.removeAllViews()
        checks.forEach { resultContainer.addView(checkRow(it)) }
        saveSummary()
    }

    private fun checkRow(check: Diagnostics.Check): LinearLayout {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = android.view.Gravity.CENTER_VERTICAL
            setPadding(0, dp(6), 0, dp(6))
        }
        row.addView(TextView(this).apply {
            text = getString(R.string.settings_diag_line, check.label, check.detail)
            setTextColor(statusColor(check.status))
            textSize = 14f
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        })
        if (check.target != Diagnostics.Target.NONE) {
            row.addView(Button(this).apply {
                text = getString(R.string.settings_diag_go)
                setOnClickListener { openTarget(check.target) }
            })
        }
        return row
    }

    private fun statusColor(status: Diagnostics.Status): Int = when (status) {
        Diagnostics.Status.PASS -> getColor(R.color.qs_ok)
        Diagnostics.Status.WARN -> getColor(R.color.qs_warn)
        Diagnostics.Status.BLOCK -> getColor(R.color.qs_danger)
    }

    private fun saveSummary() {
        val passed = checks.count { it.status == Diagnostics.Status.PASS }
        val warn = checks.count { it.status == Diagnostics.Status.WARN }
        val block = checks.count { it.status == Diagnostics.Status.BLOCK }
        getSharedPreferences(DIAG_PREFS, MODE_PRIVATE).edit()
            .putLong(KEY_DIAG_AT, System.currentTimeMillis())
            .putInt(KEY_DIAG_PASS, passed)
            .putInt(KEY_DIAG_WARN, warn)
            .putInt(KEY_DIAG_BLOCK, block)
            .apply()
        renderLastSummary()
    }

    private fun renderLastSummary() {
        val prefs = getSharedPreferences(DIAG_PREFS, MODE_PRIVATE)
        val at = prefs.getLong(KEY_DIAG_AT, 0L)
        summary.text = if (at <= 0L) {
            getString(R.string.settings_diag_never)
        } else {
            getString(
                R.string.settings_diag_summary,
                SimpleDateFormat("MM-dd HH:mm", Locale.US).format(Date(at)),
                prefs.getInt(KEY_DIAG_PASS, 0),
                prefs.getInt(KEY_DIAG_WARN, 0),
                prefs.getInt(KEY_DIAG_BLOCK, 0),
            )
        }
    }

    private fun openTarget(target: Diagnostics.Target) {
        val intent = when (target) {
            // 应用详情页同时是“应用设置”入口和自启动白名单的落点：后者没有统一的系统页面，
            // 只能让用户按 ROM 的入口自行找，两者复用同一个跳转
            Diagnostics.Target.APP_SETTINGS, Diagnostics.Target.AUTO_START -> Intent(
                Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                Uri.parse("package:$packageName")
            )
            Diagnostics.Target.NOTIFICATION -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            Diagnostics.Target.BATTERY -> Intent(
                Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                Uri.parse("package:$packageName")
            )
            Diagnostics.Target.WIFI -> Intent(Settings.ACTION_WIFI_SETTINGS)
            Diagnostics.Target.NONE -> return
        }
        // 部分 ROM 会裁剪这些系统页面，跳转失败不能让设置页崩掉
        runCatching { startActivity(intent) }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private companion object {
        const val DIAG_PREFS = "diag_prefs"
        const val KEY_DIAG_AT = "last_at"
        const val KEY_DIAG_PASS = "pass"
        const val KEY_DIAG_WARN = "warn"
        const val KEY_DIAG_BLOCK = "block"

        /** 审计页一次最多拉 100 条：再多也没人逐条读完，徒增滚动与拼串成本 */
        const val AUDIT_LIMIT = 100

        /** 自动检查节流：未认证 GitHub API 每小时只有 60 次配额，10 分钟一次足够 */
        const val UPDATE_PREFS = "update_prefs"
        const val KEY_UPDATE_AT = "last_check"
        const val UPDATE_INTERVAL_MS = 10 * 60 * 1000L
    }
}
