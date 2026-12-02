// S5.18：一键卸载。主进程只负责隐藏 UI、确认、启动辅助进程并在确认后退出；
// 实际卸载文件由安装目录里的 NSIS uninstall.exe 完成，避免手写删除 Program Files。
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::tray::TrayIconId;
use tauri::{AppHandle, Emitter, Manager, State};

/// 卸载入口的编译期开关。需要临时关闭时改为 false 并重新构建；
/// 前端 src/uninstall-config.ts 里也有同名开关，两处都关闭才会隐藏入口并拒绝命令。
pub const UNINSTALL_ENABLED: bool = true;

const READY_TIMEOUT: Duration = Duration::from_secs(3);
const APP_EXIT_DELAY: Duration = Duration::from_millis(1200);

#[derive(Default)]
pub struct UninstallState {
    busy: bool,
    active_labels: Vec<String>,
    ready: HashSet<String>,
    hidden_visibility: Vec<(String, bool)>,
    tray_visible: bool,
    temp_dir: Option<PathBuf>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallResult {
    started: bool,
    canceled: bool,
    message: String,
}

fn is_app_window(label: &str) -> bool {
    label == "main"
        || label.starts_with("pet-")
        || label == "settings"
        || label == "advanced"
        || label == "texts"
}

fn is_pet_window(label: &str) -> bool {
    label == "main" || label.starts_with("pet-")
}

fn collect_pet_labels(app: &AppHandle) -> Vec<String> {
    let mut labels: Vec<String> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| is_pet_window(label))
        .map(|(label, _)| label)
        .collect();
    labels.sort();
    labels
}

fn write_temp_assets() -> Result<(PathBuf, PathBuf, PathBuf, PathBuf, PathBuf, PathBuf), String> {
    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "nailong-uninstall-{}-{}",
        std::process::id(),
        stamp
    ));
    fs::create_dir_all(&dir).map_err(|e| format!("创建卸载临时目录失败：{e}"))?;

    let helper = dir.join("uninstall-helper.ps1");
    let standing = dir.join("standing.png");
    let disappointed = dir.join("disappointed.png");
    let sleep = dir.join("sleep.png");
    let log = dir.join("uninstall.log");

    // Windows PowerShell 5.1 对无 BOM 的 UTF-8 脚本按 ANSI 读取，中文会乱码。
    let mut script_bytes = Vec::with_capacity(3 + include_str!("../uninstall-helper.ps1").len());
    script_bytes.extend_from_slice(&[0xEF, 0xBB, 0xBF]);
    script_bytes.extend_from_slice(include_str!("../uninstall-helper.ps1").as_bytes());
    fs::write(&helper, script_bytes).map_err(|e| format!("写入卸载辅助脚本失败：{e}"))?;
    fs::write(&standing, include_bytes!("../../public/pets/nailong/frames/idle-00.png"))
        .map_err(|e| format!("写入站立奶龙图片失败：{e}"))?;
    fs::write(
        &disappointed,
        include_bytes!("../../public/pets/nailong/frames/disappointed-00.png"),
    )
    .map_err(|e| format!("写入失望奶龙图片失败：{e}"))?;
    fs::write(&sleep, include_bytes!("../../public/pets/nailong/frames/sleep-00.png"))
        .map_err(|e| format!("写入睡觉奶龙图片失败：{e}"))?;

    Ok((dir, helper, standing, disappointed, sleep, log))
}

fn powershell_command() -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let mut command = Command::new("powershell.exe");
        // CREATE_NO_WINDOW：只隐藏 PowerShell 控制台；脚本中的 WinForms 窗口仍会显示。
        command.creation_flags(0x0800_0000);
        command
    }
    #[cfg(not(windows))]
    {
        Command::new("powershell.exe")
    }
}

fn build_helper_command(
    helper: &Path,
    mode: &str,
    app_pid: u32,
    uninstaller: &Path,
    app_dir: &Path,
    standing: &Path,
    disappointed: &Path,
    sleep: &Path,
    log: &Path,
) -> Command {
    let mut command = powershell_command();
    command
        .arg("-NoProfile")
        .arg("-ExecutionPolicy")
        .arg("Bypass")
        .arg("-WindowStyle")
        .arg("Hidden")
        .arg("-File")
        .arg(helper)
        .arg("-Mode")
        .arg(mode)
        .arg("-AppPid")
        .arg(app_pid.to_string())
        .arg("-Uninstaller")
        .arg(uninstaller)
        .arg("-AppDir")
        .arg(app_dir)
        .arg("-ImageStanding")
        .arg(standing)
        .arg("-ImageDisappointed")
        .arg(disappointed)
        .arg("-ImageSleep")
        .arg(sleep)
        .arg("-LogPath")
        .arg(log);
    command
}

fn hide_all_windows(app: &AppHandle, state: &State<'_, Mutex<UninstallState>>) -> Result<(), String> {
    let mut hidden = Vec::new();
    for (label, window) in app.webview_windows() {
        if !is_app_window(&label) {
            continue;
        }
        let visible = window.is_visible().unwrap_or(false);
        hidden.push((label, visible));
        let _ = window.hide();
    }

    {
        let mut s = state.lock().map_err(|e| format!("卸载状态锁失败：{e}"))?;
        s.hidden_visibility = hidden;
        s.tray_visible = true;
    }

    if let Some(tray) = app.tray_by_id(&TrayIconId::new("main-tray")) {
        let _ = tray.set_visible(false);
    }
    Ok(())
}

fn restore_ui(app: &AppHandle, state: &State<'_, Mutex<UninstallState>>) {
    let (hidden, was_tray_visible) = {
        match state.lock() {
            Ok(mut s) => (
                std::mem::take(&mut s.hidden_visibility),
                std::mem::take(&mut s.tray_visible),
            ),
            Err(_) => (Vec::new(), true),
        }
    };

    for (label, visible) in hidden {
        if let Some(window) = app.get_webview_window(&label) {
            if visible {
                let _ = window.show();
            }
        }
    }

    if was_tray_visible {
        if let Some(tray) = app.tray_by_id(&TrayIconId::new("main-tray")) {
            let _ = tray.set_visible(true);
        }
    }

    for label in collect_pet_labels(app) {
        if let Some(window) = app.get_webview_window(&label) {
            let _ = window.emit("uninstall-restore", ());
        }
    }
}

fn cleanup_temp(state: &State<'_, Mutex<UninstallState>>) {
    let temp_dir = state
        .lock()
        .ok()
        .and_then(|mut s| s.temp_dir.take());
    if let Some(dir) = temp_dir {
        // 只删除本次卸载创建的 temp 子目录，不触碰安装目录、备份目录或桌面。
        let _ = fs::remove_dir_all(dir);
    }
}

fn prepare_and_hide(
    app: &AppHandle,
    state: &State<'_, Mutex<UninstallState>>,
) -> Result<(), String> {
    let labels = collect_pet_labels(app);
    {
        let mut s = state.lock().map_err(|e| format!("卸载状态锁失败：{e}"))?;
        s.active_labels = labels.clone();
        s.ready.clear();
    }

    for label in &labels {
        if let Some(window) = app.get_webview_window(label) {
            let _ = window.emit("uninstall-prepare", ());
        }
    }

    // 主进程等待各奶龙窗口自然收尾，最多 3 秒；超时后也继续卸载，避免卡死。
    let deadline = Instant::now() + READY_TIMEOUT;
    loop {
        let all_ready = {
            match state.lock() {
                Ok(s) => labels.iter().all(|label| s.ready.contains(label)),
                Err(_) => false,
            }
        };
        if all_ready || Instant::now() >= deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    hide_all_windows(app, state)
}

#[tauri::command]
pub fn uninstall_ready(
    state: State<'_, Mutex<UninstallState>>,
    pet_id: String,
) -> Result<(), String> {
    let mut s = state.lock().map_err(|e| format!("卸载状态锁失败：{e}"))?;
    if s.busy {
        s.ready.insert(pet_id);
    }
    Ok(())
}

fn schedule_exit(app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(APP_EXIT_DELAY);
        app.exit(0);
    });
}

#[tauri::command]
pub fn uninstall_begin(
    app: AppHandle,
    state: State<'_, Mutex<UninstallState>>,
) -> Result<UninstallResult, String> {
    if !UNINSTALL_ENABLED {
        return Err("一键卸载入口已被编译期开关禁用".to_string());
    }

    {
        let mut s = state.lock().map_err(|e| format!("卸载状态锁失败：{e}"))?;
        if s.busy {
            return Err("卸载流程已在进行中".to_string());
        }
        s.busy = true;
    }

    let outcome = run_begin(&app, &state);

    if let Ok(mut s) = state.lock() {
        s.busy = false;
    }

    match outcome {
        Ok(result) => Ok(result),
        Err(error) => {
            restore_ui(&app, &state);
            cleanup_temp(&state);
            Err(error)
        }
    }
}

fn run_begin(
    app: &AppHandle,
    state: &State<'_, Mutex<UninstallState>>,
) -> Result<UninstallResult, String> {
    let exe = std::env::current_exe().map_err(|e| format!("读取当前程序路径失败：{e}"))?;
    let app_dir = exe
        .parent()
        .ok_or_else(|| "当前程序没有父目录，无法定位卸载程序".to_string())?
        .to_path_buf();
    // 不在这里直接拒绝“没有 uninstall.exe”：这属于运行期卸载失败，
    // 由独立进度窗口提示用户手动处理；这样重命名卸载器的失败路径也可验证。
    let uninstaller = app_dir.join("uninstall.exe");

    let (temp_dir, helper, standing, disappointed, sleep, log) = write_temp_assets()?;
    {
        let mut s = state.lock().map_err(|e| format!("卸载状态锁失败：{e}"))?;
        s.temp_dir = Some(temp_dir);
    }

    prepare_and_hide(app, state)?;

    let mut confirm = build_helper_command(
        &helper,
        "confirm",
        std::process::id(),
        &uninstaller,
        &app_dir,
        &standing,
        &disappointed,
        &sleep,
        &log,
    );
    let confirm_status = confirm
        .status()
        .map_err(|e| format!("启动卸载确认窗口失败：{e}"))?;

    match confirm_status.code() {
        Some(0) => {}
        Some(2) => {
            restore_ui(app, state);
            cleanup_temp(state);
            return Ok(UninstallResult {
                started: false,
                canceled: true,
                message: "已取消卸载".to_string(),
            });
        }
        other => {
            return Err(format!(
                "卸载确认窗口异常退出（{}），未执行卸载",
                other
                    .map(|code| code.to_string())
                    .unwrap_or_else(|| "无退出码".to_string())
            ));
        }
    }

    let mut progress = build_helper_command(
        &helper,
        "progress",
        std::process::id(),
        &uninstaller,
        &app_dir,
        &standing,
        &disappointed,
        &sleep,
        &log,
    );
    progress
        .spawn()
        .map_err(|e| format!("启动卸载进度窗口失败：{e}"))?;

    // 进度窗口已经独立进程化；主进程退出后它继续等待/调用卸载器。
    // 不能由前端先关闭所有窗口再调用卸载器，否则 WebView 和执行上下文会先消失。
    schedule_exit(app.clone());

    Ok(UninstallResult {
        started: true,
        canceled: false,
        message: "卸载已开始".to_string(),
    })
}
