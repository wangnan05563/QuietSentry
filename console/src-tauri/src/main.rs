// release 构建必须走 Windows GUI 子系统，否则 os 会给进程挂一个常驻控制台黑窗。
// debug 保留 console 子系统，方便本地看日志与 panic 回溯。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    quietsentry_console_lib::run()
}
