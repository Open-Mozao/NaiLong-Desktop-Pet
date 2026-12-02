// S5.18：一键卸载入口的运行时开关。默认启用；临时关闭时改为 false 并重新构建。
// Rust 侧 src-tauri/src/uninstall.rs 也有同名编译期开关，两处都关闭才会隐藏入口并拒绝命令。
export const UNINSTALL_ENABLED = true;
