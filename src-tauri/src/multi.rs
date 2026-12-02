use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

/// S5.17：跨窗口稀缺资源的进程级协调器。
/// 只在多奶龙模式启用时由主奶龙注册；单奶龙模式不调用任何命令。
pub struct MultiState {
    mouse_owner: Option<String>,
    mouse_priority: u8,
    laugh_owner: Option<String>,
    laugh_queue: VecDeque<LaughRequest>,
    pending_chain: Option<String>,
    dialog_slots: [Option<DialogSlot>; 2],
    proximity_claims: Vec<ProximityClaim>,
    proximity_gen: u64,
    /// S5.17：每只奶龙上报的运行态，用于同步广播前按规则筛选目标。
    /// 只保存状态，不驱动窗口；单奶龙模式不注册，因此不会产生同步目标。
    sync_states: HashMap<String, SyncPetState>,
}

#[derive(Clone)]
struct SyncPetState {
    state: String,
    quiet: bool,
    intro: bool,
    protect: bool,
}

#[derive(Clone)]
struct LaughRequest {
    pet_id: String,
    kind: String,
}

#[derive(Clone)]
struct DialogSlot {
    pet_id: String,
    kind: String,
}

#[derive(Clone)]
struct ProximityClaim {
    pet_id: String,
    distance: f64,
}

impl Default for MultiState {
    fn default() -> Self {
        Self {
            mouse_owner: None,
            mouse_priority: 0,
            laugh_owner: None,
            laugh_queue: VecDeque::new(),
            pending_chain: None,
            dialog_slots: [None, None],
            proximity_claims: Vec::new(),
            proximity_gen: 0,
            sync_states: HashMap::new(),
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseResult {
    granted: bool,
    owner: Option<String>,
    preempted: Option<String>,
    priority: u8,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MouseStatus {
    owner: Option<String>,
    priority: u8,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaughResult {
    status: String,
    queue_len: usize,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DialogResult {
    granted: bool,
    evicted: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LaughGrant {
    pet_id: String,
    kind: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreemptPayload {
    pet_id: String,
    reason: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProximityPayload {
    pet_id: String,
    winner: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SyncActionPayload {
    pet_id: String,
    action: String,
    delay_ms: u64,
}

fn lock_state<'a>(state: &'a State<'_, Mutex<MultiState>>) -> Result<std::sync::MutexGuard<'a, MultiState>, String> {
    state.lock().map_err(|_| "multi state poisoned".to_string())
}

/// 只发到指定窗口。Tauri 的 AppHandle::emit_to 在当前版本对字符串 target
/// 的表现等价于广播；这里改用 WebviewWindow::emit，避免抢占/唤醒事件串窗。
fn emit_to_window<S: Serialize + Clone>(
    app: &AppHandle,
    label: &str,
    event: &str,
    payload: S,
) {
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.emit(event, payload);
    }
}

fn take_next_laugh(state: &mut MultiState) -> Option<LaughRequest> {
    if let Some(chain) = state.pending_chain.take() {
        return Some(LaughRequest {
            pet_id: chain,
            kind: "chain".to_string(),
        });
    }
    state.laugh_queue.pop_front()
}

fn schedule_laugh_grant(app: &AppHandle, pet_id: String, kind: String) {
    let app = app.clone();
    std::thread::spawn(move || {
        // 普通大笑结束后 0.5 秒再让队首开始；第 11 条让位规则同样走这里。
        std::thread::sleep(std::time::Duration::from_millis(500));
        // 等待期间可能已经关闭多奶龙/该奶龙被移除；只有仍是当前 owner 才发授予事件。
        let state = app.state::<Mutex<MultiState>>();
        let still_owner = state
            .lock()
            .map(|s| s.laugh_owner.as_deref() == Some(pet_id.as_str()))
            .unwrap_or(false);
        if !still_owner {
            return;
        }
        emit_to_window(
            &app,
            pet_id.as_str(),
            "multi-laugh-granted",
            LaughGrant {
                pet_id: pet_id.clone(),
                kind,
            },
        );
    });
}

#[tauri::command]
pub fn multi_mouse_acquire(
    app: AppHandle,
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
    priority: u8,
) -> Result<MouseResult, String> {
    let mut s = lock_state(&state)?;
    if s.mouse_owner.as_deref() == Some(pet_id.as_str()) {
        return Ok(MouseResult {
            granted: true,
            owner: s.mouse_owner.clone(),
            preempted: None,
            priority: s.mouse_priority,
        });
    }
    let current = s.mouse_owner.clone();
    let can_take = match current.as_deref() {
        None => true,
        Some(_) => {
            // 惩罚 > 手动 > 空闲；同级申请不抢占，等当前流程结束。
            if priority == 3 {
                s.mouse_priority < 3
            } else if priority == 2 {
                s.mouse_priority == 1
            } else {
                false
            }
        }
    };
    if !can_take {
        return Ok(MouseResult {
            granted: false,
            owner: s.mouse_owner.clone(),
            preempted: None,
            priority: s.mouse_priority,
        });
    }
    let previous = s.mouse_owner.take();
    s.mouse_owner = Some(pet_id);
    s.mouse_priority = priority;
    let owner = s.mouse_owner.clone();
    drop(s);
    if previous.is_some() {
        // 旧占用者还没处理抢占事件前，先把进程级指针驱动停掉。
        crate::stop_cursor_driver();
    }
    if let Some(prev) = previous.clone() {
        emit_to_window(
            &app,
            prev.as_str(),
            "multi-mouse-preempted",
            PreemptPayload {
                pet_id: prev.clone(),
                reason: "higher-priority".to_string(),
            },
        );
    }
    Ok(MouseResult {
        granted: true,
        owner,
        preempted: previous,
        priority,
    })
}

#[tauri::command]
pub fn multi_mouse_release(
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
) -> Result<bool, String> {
    let mut s = lock_state(&state)?;
    if s.mouse_owner.as_deref() != Some(pet_id.as_str()) {
        return Ok(false);
    }
    s.mouse_owner = None;
    s.mouse_priority = 0;
    Ok(true)
}

#[tauri::command]
pub fn multi_mouse_status(
    state: State<'_, Mutex<MultiState>>,
) -> Result<MouseStatus, String> {
    let s = lock_state(&state)?;
    Ok(MouseStatus {
        owner: s.mouse_owner.clone(),
        priority: s.mouse_priority,
    })
}

/// S5.17：每个奶龙窗口在进入新状态、安静模式/保护期/自我介绍变化时上报。
/// 这只是状态登记，不触发窗口动作；广播前由 Rust 统一做规则筛选。
#[tauri::command]
pub fn multi_report_state(
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
    pet_state: String,
    quiet: bool,
    intro: bool,
    protect: bool,
) -> Result<(), String> {
    let mut s = lock_state(&state)?;
    s.sync_states.insert(
        pet_id,
        SyncPetState {
            state: pet_state,
            quiet,
            intro,
            protect,
        },
    );
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameStatus {
    ready: bool,
    reason: String,
}

/// S5.20：真假奶龙开始前的进程级前置检查。
/// 只检查已有上报的窗口数量、自我介绍、安静模式与唤醒保护期；
/// 游戏进行中由 GAME_ACTIVE 单独拦截，避免重复开局。
#[tauri::command]
pub fn multi_game_status(
    state: State<'_, Mutex<MultiState>>,
    expected: usize,
) -> Result<GameStatus, String> {
    if crate::game_active() {
        return Ok(GameStatus {
            ready: false,
            reason: "游戏进行中".to_string(),
        });
    }
    if expected < 2 {
        return Ok(GameStatus {
            ready: false,
            reason: "需要至少 2 只奶龙".to_string(),
        });
    }
    let s = lock_state(&state)?;
    let active: Vec<(&String, &SyncPetState)> = s
        .sync_states
        .iter()
        .filter(|(label, _)| label.as_str() == "main" || label.starts_with("pet-"))
        .collect();
    if active.len() != expected {
        return Ok(GameStatus {
            ready: false,
            reason: "奶龙尚未全部就绪".to_string(),
        });
    }
    let mut intro = false;
    let mut quiet = false;
    let mut protect = false;
    for (_, info) in active {
        intro |= info.intro || info.state == "intro";
        quiet |= info.quiet;
        protect |= info.protect || info.state == "wake-pause";
    }
    let reason = if intro {
        "有奶龙正在自我介绍"
    } else if quiet {
        "安静模式已开启"
    } else if protect {
        "有奶龙处于唤醒保护期"
    } else {
        ""
    };
    Ok(GameStatus {
        ready: reason.is_empty(),
        reason: reason.to_string(),
    })
}

/// S5.17：返回本次同步动作允许接收的奶龙 label。
/// 保护期、自我介绍、安静模式、睡觉中的奶龙在这里被排除；调用方只向返回值广播，
/// 因此被排除的奶龙不会收到事件、不会排队、不会补发。
#[tauri::command]
pub fn multi_sync_targets(
    state: State<'_, Mutex<MultiState>>,
    action: String,
) -> Result<Vec<String>, String> {
    if !matches!(action.as_str(), "laugh" | "walk" | "quiet") {
        return Err(format!("unknown sync action: {action}"));
    }
    let s = lock_state(&state)?;
    let mut labels: Vec<String> = s
        .sync_states
        .iter()
        .filter(|(label, info)| {
            if !(label.as_str() == "main" || label.starts_with("pet-")) {
                return false;
            }
            if action == "quiet" {
                return true;
            }
            !info.intro && !info.quiet && !info.protect && info.state != "sleep"
        })
        .map(|(label, _)| label.clone())
        .collect();
    labels.sort();
    Ok(labels)
}

/// S5.17：按目标列表逐窗发送同步动作；delays 为每只的启动延迟（毫秒）。
/// 只发送、不执行动作，不阻塞调用线程；前端收到后各自延迟进入状态。
#[tauri::command]
pub fn multi_sync_broadcast(
    app: AppHandle,
    action: String,
    targets: Vec<String>,
    delays: HashMap<String, u64>,
) -> Result<(), String> {
    if !matches!(action.as_str(), "laugh" | "walk" | "quiet") {
        return Err(format!("unknown sync action: {action}"));
    }
    for label in targets {
        let delay_ms = delays.get(&label).copied().unwrap_or(0);
        emit_to_window(
            &app,
            label.as_str(),
            "multi-sync-action",
            SyncActionPayload {
                pet_id: label.clone(),
                action: action.clone(),
                delay_ms,
            },
        );
    }
    Ok(())
}

#[tauri::command]
pub fn multi_laugh_request(
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
    kind: String,
) -> Result<LaughResult, String> {
    let mut s = lock_state(&state)?;
    let is_chain = kind == "chain";

    if s.laugh_owner.as_deref() == Some(pet_id.as_str()) {
        return Ok(LaughResult {
            status: "granted".to_string(),
            queue_len: s.laugh_queue.len(),
        });
    }
    if is_chain && s.pending_chain.as_deref() == Some(pet_id.as_str()) {
        return Ok(LaughResult {
            status: "queued".to_string(),
            queue_len: s.laugh_queue.len(),
        });
    }

    if s.laugh_owner.is_none() && s.pending_chain.is_none() {
        s.laugh_owner = Some(pet_id);
        return Ok(LaughResult {
            status: "granted".to_string(),
            queue_len: s.laugh_queue.len(),
        });
    }

    if is_chain {
        // 第 11 条优先于队列中的普通大笑，但排在当前正在播放的大笑之后。
        if s.pending_chain.is_none() {
            s.pending_chain = Some(pet_id);
            return Ok(LaughResult {
                status: "queued".to_string(),
                queue_len: s.laugh_queue.len(),
            });
        }
        // 已有另一只第 11 条等待，按普通等待处理（不插队）。
    }

    if s.laugh_queue.iter().any(|q| q.pet_id == pet_id) {
        return Ok(LaughResult {
            status: "queued".to_string(),
            queue_len: s.laugh_queue.len(),
        });
    }
    if s.laugh_queue.len() >= 3 {
        return Ok(LaughResult {
            status: "skipped".to_string(),
            queue_len: s.laugh_queue.len(),
        });
    }
    s.laugh_queue.push_back(LaughRequest {
        pet_id,
        kind: if is_chain { "chain".to_string() } else { "normal".to_string() },
    });
    Ok(LaughResult {
        status: "queued".to_string(),
        queue_len: s.laugh_queue.len(),
    })
}

#[tauri::command]
pub fn multi_laugh_release(
    app: AppHandle,
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
) -> Result<bool, String> {
    let mut s = lock_state(&state)?;
    if s.laugh_owner.as_deref() != Some(pet_id.as_str()) {
        return Ok(false);
    }
    s.laugh_owner = None;
    let next = take_next_laugh(&mut s);
    if let Some(req) = next {
        s.laugh_owner = Some(req.pet_id.clone());
        schedule_laugh_grant(&app, req.pet_id, req.kind);
    }
    Ok(true)
}

#[tauri::command]
pub fn multi_laugh_cancel(
    app: AppHandle,
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
) -> Result<bool, String> {
    let mut s = lock_state(&state)?;
    let was_owner = s.laugh_owner.as_deref() == Some(pet_id.as_str());
    s.laugh_queue.retain(|q| q.pet_id != pet_id);
    if s.pending_chain.as_deref() == Some(pet_id.as_str()) {
        s.pending_chain = None;
    }
    if was_owner {
        s.laugh_owner = None;
        let next = take_next_laugh(&mut s);
        if let Some(req) = next {
            s.laugh_owner = Some(req.pet_id.clone());
            schedule_laugh_grant(&app, req.pet_id, req.kind);
        }
    }
    Ok(was_owner)
}

#[tauri::command]
pub fn multi_dialog_claim(
    app: AppHandle,
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
    kind: String,
) -> Result<DialogResult, String> {
    let mut s = lock_state(&state)?;
    for slot in s.dialog_slots.iter_mut() {
        if let Some(existing) = slot {
            if existing.pet_id == pet_id {
                existing.kind = kind;
                return Ok(DialogResult {
                    granted: true,
                    evicted: None,
                });
            }
        }
    }
    if let Some(free) = s.dialog_slots.iter_mut().find(|slot| slot.is_none()) {
        *free = Some(DialogSlot {
            pet_id: pet_id.clone(),
            kind: kind.clone(),
        });
        return Ok(DialogResult {
            granted: true,
            evicted: None,
        });
    }

    if kind != "flow" {
        return Ok(DialogResult {
            granted: false,
            evicted: None,
        });
    }

    // 流程内对话必须能显示：优先挤掉随机对话；若两个都是流程，再按槽位 0 让位。
    let victim_index = s
        .dialog_slots
        .iter()
        .position(|slot| slot.as_ref().is_some_and(|x| x.kind == "random"))
        .unwrap_or(0);
    let victim = s.dialog_slots[victim_index]
        .take()
        .map(|x| x.pet_id);
    s.dialog_slots[victim_index] = Some(DialogSlot {
        pet_id,
        kind,
    });
    drop(s);
    if let Some(prev) = victim.clone() {
        emit_to_window(&app, prev.as_str(), "multi-dialog-evicted", PreemptPayload {
            pet_id: prev.clone(),
            reason: "flow-priority".to_string(),
        });
    }
    Ok(DialogResult {
        granted: true,
        evicted: victim,
    })
}

#[tauri::command]
pub fn multi_dialog_release(
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
) -> Result<bool, String> {
    let mut s = lock_state(&state)?;
    let mut released = false;
    for slot in s.dialog_slots.iter_mut() {
        if slot.as_ref().is_some_and(|x| x.pet_id == pet_id) {
            *slot = None;
            released = true;
        }
    }
    Ok(released)
}

/// 移除一只普通奶龙时清理它持有的全部全局资源。
/// 若它正占用鼠标，驱动也在 Rust 层立刻关闭。
#[tauri::command]
pub fn multi_unregister_pet(
    app: AppHandle,
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
) -> Result<(), String> {
    let mut s = lock_state(&state)?;
    let mut stop_driver = false;
    if s.mouse_owner.as_deref() == Some(pet_id.as_str()) {
        s.mouse_owner = None;
        s.mouse_priority = 0;
        stop_driver = true;
    }
    s.laugh_queue.retain(|q| q.pet_id != pet_id);
    if s.pending_chain.as_deref() == Some(pet_id.as_str()) {
        s.pending_chain = None;
    }
    let mut next = None;
    if s.laugh_owner.as_deref() == Some(pet_id.as_str()) {
        s.laugh_owner = None;
        next = take_next_laugh(&mut s);
        if let Some(req) = &next {
            s.laugh_owner = Some(req.pet_id.clone());
        }
    }
    for slot in s.dialog_slots.iter_mut() {
        if slot.as_ref().is_some_and(|x| x.pet_id == pet_id) {
            *slot = None;
        }
    }
    s.sync_states.remove(pet_id.as_str());
    drop(s);
    if stop_driver {
        crate::stop_cursor_driver();
    }
    if let Some(req) = next {
        schedule_laugh_grant(&app, req.pet_id, req.kind);
    }
    Ok(())
}

#[tauri::command]
pub fn multi_shutdown(state: State<'_, Mutex<MultiState>>) -> Result<(), String> {
    let mut s = lock_state(&state)?;
    let stop_driver = s
        .mouse_owner
        .as_deref()
        .is_some_and(|owner| owner.starts_with("pet-"));
    s.mouse_owner = None;
    s.mouse_priority = 0;
    s.laugh_owner = None;
    s.laugh_queue.clear();
    s.pending_chain = None;
    s.dialog_slots = [None, None];
    s.proximity_claims.clear();
    s.proximity_gen = s.proximity_gen.wrapping_add(1);
    s.sync_states.clear();
    drop(s);
    if stop_driver {
        crate::stop_cursor_driver();
    }
    Ok(())
}

/// 多只睡眠奶龙的唤醒区域重叠时，用一个很短的窗口收集候选，
/// 只让离鼠标最近的一只醒。每个候选窗口本身只在自己已武装时上报。
#[tauri::command]
pub fn multi_proximity_claim(
    app: AppHandle,
    state: State<'_, Mutex<MultiState>>,
    pet_id: String,
    distance: f64,
) -> Result<(), String> {
    let generation;
    {
        let mut s = lock_state(&state)?;
        s.proximity_gen = s.proximity_gen.wrapping_add(1);
        generation = s.proximity_gen;
        s.proximity_claims.push(ProximityClaim { pet_id, distance });
    }
    let app_for_task = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(120));
        let state = app_for_task.state::<Mutex<MultiState>>();
        let winner = {
            let mut s = match state.lock() {
                Ok(s) => s,
                Err(_) => return,
            };
            if s.proximity_gen != generation {
                return;
            }
            let claims = std::mem::take(&mut s.proximity_claims);
            let winner = claims
                .iter()
                .min_by(|a, b| a.distance.total_cmp(&b.distance))
                .map(|claim| claim.pet_id.clone());
            (winner, claims)
        };
        let (winner, claims) = winner;
        if let Some(winner) = winner {
            for claim in claims {
                if claim.pet_id == winner {
                    emit_to_window(
                        &app_for_task,
                        claim.pet_id.as_str(),
                        "multi-proximity-winner",
                        ProximityPayload {
                            pet_id: claim.pet_id.clone(),
                            winner: winner.clone(),
                        },
                    );
                } else {
                    emit_to_window(
                        &app_for_task,
                        claim.pet_id.as_str(),
                        "multi-proximity-denied",
                        ProximityPayload {
                            pet_id: claim.pet_id.clone(),
                            winner: winner.clone(),
                        },
                    );
                }
            }
        }
    });
    Ok(())
}
