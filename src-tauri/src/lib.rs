use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{Emitter, Manager, PhysicalPosition};

mod multi;
mod uninstall;

/// S5.12：指针驱动开关。只由 Tauri 命令改变；任何一步都先检查它，
/// 这样 Esc 停止后，即使有一帧命令还在 IPC 队列里，也不会再挪指针。
static DRIVER_ACTIVE: AtomicBool = AtomicBool::new(false);

/// S5.20：真假奶龙游戏进行中。进程级锁，托盘菜单与设置/安静/显示隐藏入口都读它。
static GAME_ACTIVE: AtomicBool = AtomicBool::new(false);

pub(crate) fn game_active() -> bool {
    GAME_ACTIVE.load(Ordering::SeqCst)
}

/// 托盘菜单项句柄，用于游戏开始时置灰“设置/安静模式/显示隐藏”，只保留“退出”。
struct TrayMenuState {
    settings: MenuItem<tauri::Wry>,
    quiet: CheckMenuItem<tauri::Wry>,
    toggle: MenuItem<tauri::Wry>,
}

pub(crate) fn stop_cursor_driver() {
    DRIVER_ACTIVE.store(false, Ordering::SeqCst);
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorPoint {
    x: i32,
    y: i32,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct CursorWorkArea {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct GrabStep {
    actual_x: i32,
    actual_y: i32,
    user_moved: bool,
    esc: bool,
}

#[cfg(windows)]
mod native_cursor {
    use super::{CursorPoint, CursorWorkArea};

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Point {
        pub x: i32,
        pub y: i32,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Rect {
        left: i32,
        top: i32,
        right: i32,
        bottom: i32,
    }

    #[repr(C)]
    struct MonitorInfo {
        cb_size: u32,
        rc_monitor: Rect,
        rc_work: Rect,
        dw_flags: u32,
    }

    const MONITOR_DEFAULTTONEAREST: u32 = 2;
    const VK_ESCAPE: i32 = 0x1b;

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetCursorPos(lppoint: *mut Point) -> i32;
        fn SetCursorPos(x: i32, y: i32) -> i32;
        fn MonitorFromPoint(point: Point, flags: u32) -> isize;
        fn GetMonitorInfoW(monitor: isize, info: *mut MonitorInfo) -> i32;
        fn GetAsyncKeyState(vkey: i32) -> i16;
    }

    pub fn get_cursor() -> Result<CursorPoint, String> {
        let mut p = Point { x: 0, y: 0 };
        let ok = unsafe { GetCursorPos(&mut p) };
        if ok == 0 {
            return Err("GetCursorPos failed".to_string());
        }
        Ok(CursorPoint { x: p.x, y: p.y })
    }

    pub fn set_cursor(x: i32, y: i32) -> Result<(), String> {
        let ok = unsafe { SetCursorPos(x, y) };
        if ok == 0 {
            return Err(format!("SetCursorPos({x},{y}) failed"));
        }
        Ok(())
    }

    pub fn work_area() -> Result<CursorWorkArea, String> {
        let p = get_cursor()?;
        let monitor = unsafe { MonitorFromPoint(Point { x: p.x, y: p.y }, MONITOR_DEFAULTTONEAREST) };
        if monitor == 0 {
            return Err("MonitorFromPoint failed".to_string());
        }
        let mut info = MonitorInfo {
            cb_size: std::mem::size_of::<MonitorInfo>() as u32,
            rc_monitor: Rect {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            rc_work: Rect {
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
            },
            dw_flags: 0,
        };
        let ok = unsafe { GetMonitorInfoW(monitor, &mut info) };
        if ok == 0 {
            return Err("GetMonitorInfoW failed".to_string());
        }
        Ok(CursorWorkArea {
            left: info.rc_work.left,
            top: info.rc_work.top,
            right: info.rc_work.right,
            bottom: info.rc_work.bottom,
        })
    }

    /// 只读取按键状态，不注册热键、不拦截按键；全局 Esc 作为安全阀。
    pub fn esc_down() -> bool {
        unsafe { (GetAsyncKeyState(VK_ESCAPE) & 0x8000u16 as i16) != 0 }
    }
}

#[cfg(not(windows))]
mod native_cursor {
    use super::{CursorPoint, CursorWorkArea};

    pub fn get_cursor() -> Result<CursorPoint, String> {
        Err("cursor driver is Windows-only".to_string())
    }
    pub fn set_cursor(_x: i32, _y: i32) -> Result<(), String> {
        Err("cursor driver is Windows-only".to_string())
    }
    pub fn work_area() -> Result<CursorWorkArea, String> {
        Err("cursor driver is Windows-only".to_string())
    }
    pub fn esc_down() -> bool {
        false
    }
}

#[tauri::command]
fn cursor_get() -> Result<CursorPoint, String> {
    native_cursor::get_cursor()
}

#[tauri::command]
fn cursor_work_area() -> Result<CursorWorkArea, String> {
    native_cursor::work_area()
}

#[tauri::command]
fn grab_arm() -> Result<(), String> {
    DRIVER_ACTIVE.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
fn grab_esc() -> bool {
    native_cursor::esc_down()
}

#[tauri::command]
fn grab_stop() -> Result<(), String> {
    DRIVER_ACTIVE.store(false, Ordering::SeqCst);
    Ok(())
}

/// 一个节拍内同时完成：读回实际指针（用于空闲形态的挣脱判定）、检查 Esc、
/// 设置指针、把奶龙窗口按指针反推的位置移动。只移动指针，不模拟点击/滚轮/键盘。
#[tauri::command]
fn grab_step(
    app: tauri::AppHandle,
    window_label: String,
    x: i32,
    y: i32,
    wx: i32,
    wy: i32,
    expected_x: i32,
    expected_y: i32,
    detect_user_move: bool,
    threshold: i32,
) -> Result<GrabStep, String> {
    if !DRIVER_ACTIVE.load(Ordering::SeqCst) {
        return Err("cursor driver is not armed".to_string());
    }
    if native_cursor::esc_down() {
        DRIVER_ACTIVE.store(false, Ordering::SeqCst);
        let actual = native_cursor::get_cursor()?;
        return Ok(GrabStep {
            actual_x: actual.x,
            actual_y: actual.y,
            user_moved: false,
            esc: true,
        });
    }

    let before = native_cursor::get_cursor()?;
    if detect_user_move
        && ((before.x - expected_x).abs() > threshold || (before.y - expected_y).abs() > threshold)
    {
        return Ok(GrabStep {
            actual_x: before.x,
            actual_y: before.y,
            user_moved: true,
            esc: false,
        });
    }

    native_cursor::set_cursor(x, y)?;
    if let Some(window) = app.get_webview_window(&window_label) {
        window
            .set_position(PhysicalPosition::new(wx, wy))
            .map_err(|e| format!("set window position failed: {e}"))?;
    }
    let actual = native_cursor::get_cursor()?;
    Ok(GrabStep {
        actual_x: actual.x,
        actual_y: actual.y,
        user_moved: false,
        esc: false,
    })
}

/// 供设置页显示"当前程序路径"，用它核对写入 HKCU\...\Run 的是不是安装后的 exe
#[tauri::command]
fn current_exe_path() -> String {
    std::env::current_exe()
        .map(|p| p.display().to_string())
        .unwrap_or_else(|_| "未知".to_string())
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

fn show_settings(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// S5.14：设置页 / 右键菜单切换安静模式后，把托盘勾选状态同步过来。
#[tauri::command]
fn sync_quiet_menu(app: tauri::AppHandle, quiet: bool) {
    if let Some(state) = app.try_state::<TrayMenuState>() {
        let _ = state.quiet.set_checked(quiet);
    }
}

/// S5.20：游戏开始/结束时锁定或恢复托盘菜单。退出项始终可用。
#[tauri::command]
fn game_set_active(app: tauri::AppHandle, active: bool) {
    GAME_ACTIVE.store(active, Ordering::SeqCst);
    if let Some(state) = app.try_state::<TrayMenuState>() {
        let _ = state.settings.set_enabled(!active);
        let _ = state.quiet.set_enabled(!active);
        let _ = state.toggle.set_enabled(!active);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .invoke_handler(tauri::generate_handler![
            current_exe_path,
            quit_app,
            cursor_get,
            cursor_work_area,
            grab_arm,
            grab_esc,
            grab_stop,
            grab_step,
            sync_quiet_menu,
            game_set_active,
            uninstall::uninstall_begin,
            uninstall::uninstall_ready,
            multi::multi_mouse_acquire,
            multi::multi_mouse_release,
            multi::multi_mouse_status,
            multi::multi_report_state,
            multi::multi_game_status,
            multi::multi_sync_targets,
            multi::multi_sync_broadcast,
            multi::multi_laugh_request,
            multi::multi_laugh_release,
            multi::multi_laugh_cancel,
            multi::multi_dialog_claim,
            multi::multi_dialog_release,
            multi::multi_proximity_claim,
            multi::multi_unregister_pet,
            multi::multi_shutdown
        ])
        .setup(|app| {
            app.manage(Mutex::new(multi::MultiState::default()));
            app.manage(Mutex::new(uninstall::UninstallState::default()));
            let settings_item = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
            let quiet_item =
                CheckMenuItem::with_id(app, "quiet", "安静模式", true, false, None::<&str>)?;
            let toggle = MenuItem::with_id(app, "toggle", "显示 / 隐藏奶龙", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
            let separator = tauri::menu::PredefinedMenuItem::separator(app)?;
            let menu =
                Menu::with_items(app, &[&settings_item, &quiet_item, &separator, &toggle, &quit])?;

            let icon = tauri::image::Image::from_bytes(include_bytes!("../icons/tray.png"))?;

            TrayIconBuilder::with_id("main-tray")
                .icon(icon)
                .tooltip("奶龙桌宠")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "settings" => {
                        if !game_active() {
                            show_settings(app);
                        }
                    }
                    "quiet" => {
                        if game_active() {
                            return;
                        }
                        // 实际状态由主窗统一维护，切换后通过 sync_quiet_menu 回写勾选。
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.emit("tray-toggle-quiet", ());
                        }
                    }
                    "toggle" => {
                        if game_active() {
                            return;
                        }
                        // S5.17：托盘显示/隐藏作用于全部奶龙窗口（主奶龙 + 普通奶龙）。
                        let windows: Vec<_> = app
                            .webview_windows()
                            .into_iter()
                            .filter(|(label, _)| label == "main" || label.starts_with("pet-"))
                            .map(|(_, window)| window)
                            .collect();
                        let any_visible = windows
                            .iter()
                            .any(|window| window.is_visible().unwrap_or(false));
                        for window in windows {
                            if any_visible {
                                let _ = window.hide();
                            } else {
                                let _ = window.show();
                            }
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            app.manage(TrayMenuState {
                settings: settings_item.clone(),
                quiet: quiet_item.clone(),
                toggle: toggle.clone(),
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
