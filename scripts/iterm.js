// 由 osascript -l JavaScript 运行（JavaScript for Automation），不是 Node.js 脚本。
const ownerVariable = 'user.alaunchWindowId';

function run([projectDir, windowProfile, ...commands]) {
    if (commands.length < 1 || commands.length > 4) throw new Error('需要 1～4 个面板命令');

    const iterm = Application('com.googlecode.iterm2');
    // 创建标签和分屏前先激活应用，保留原生入口的前台初始化时序。
    iterm.activate();
    const window = findManagedWindow(iterm.windows());
    const existing = window && findProjectTab(window, projectDir);
    const target = existing ?? createProjectTab(iterm, window, windowProfile, projectDir, commands);
    focusTab(iterm, target);
    return existing ? 'reused' : 'created';
}

function findManagedWindow(windows) {
    let managed;
    for (const window of windows) {
        if (window.isHotkeyWindow()) continue;
        // 标记随 pane 移动。只有仍在创建它的窗口里，才能证明该窗口属于启动器。
        const id = String(window.id());
        // 最后一个标签关闭时，窗口可能仍在列表中，但 JXA 已返回空值。
        const tabs = window.tabs() ?? [];
        const owned = tabs.some((tab) =>
            (tab.sessions() ?? []).some((pane) => pane.variable({ named: ownerVariable }) === id),
        );
        if (!owned) continue;
        if (managed) throw new Error('找到多个 alaunch 托管的 iTerm2 窗口，请先确认保留哪个窗口');
        managed = window;
    }
    return managed;
}

function findProjectTab(window, projectDir) {
    const matchesProject = (session) => session.variable({ named: 'session.path' }) === projectDir;
    const matches = [];
    const remainingTabs = [];
    for (const tab of window.tabs()) {
        const focused = focusedSession(tab);
        const preferred = focused ?? tab.sessions()[0];
        if (!preferred) continue;
        if (matchesProject(preferred)) {
            matches.push({ window, tab, sessionToSelect: focused ? undefined : preferred });
        } else {
            remainingTabs.push({ tab, preferred });
        }
    }

    if (matches.length === 0) {
        for (const { tab, preferred } of remainingTabs) {
            // JXA 的对象引用不代表身份；同一个 session 可能通过不同引用返回。
            const preferredId = preferred.id();
            const sessionToSelect = tab
                .sessions()
                .find((session) => session.id() !== preferredId && matchesProject(session));
            if (sessionToSelect) matches.push({ window, tab, sessionToSelect });
        }
    }
    if (matches.length > 1) throw new Error(`项目目录匹配多个 iTerm2 标签：${projectDir}`);
    return matches[0];
}

function focusedSession(tab) {
    try {
        return tab.currentSession();
    } catch (error) {
        // 除了缺失值，只将 Apple Event 的 errAENoSuchObject 视为没有焦点。
        if (error.errorNumber !== -1728) throw error;
    }
}

function createProjectTab(iterm, existingWindow, windowProfile, projectDir, commands) {
    // 窗口样式由 iTerm2 在创建时应用。已有窗口只加标签，不改变其全屏状态。
    const window =
        existingWindow ??
        (windowProfile ? iterm.createWindowWithProfile(windowProfile) : iterm.createWindowWithDefaultProfile());
    const tab = existingWindow ? window.createTabWithDefaultProfile() : window.currentTab();
    initializeProjectPanels(tab.currentSession(), String(window.id()), projectDir, commands);
    return { window, tab };
}

function initializeProjectPanels(firstSession, windowId, projectDir, commands) {
    const sessions = [firstSession];
    if (commands.length === 4) {
        // 先分上下两行，再左右分列；命令按左上、右上、左下、右下写入。
        const bottomLeft = firstSession.splitHorizontallyWithDefaultProfile();
        const topRight = firstSession.splitVerticallyWithDefaultProfile();
        const bottomRight = bottomLeft.splitVerticallyWithDefaultProfile();
        sessions.push(topRight, bottomLeft, bottomRight);
    } else if (commands.length > 1) {
        const right = firstSession.splitVerticallyWithDefaultProfile();
        sessions.push(right);
        if (commands.length === 3) sessions.push(right.splitHorizontallyWithDefaultProfile());
    }

    for (const pane of sessions) pane.setVariable({ named: ownerVariable, to: windowId });
    const directoryCommand = `cd '${projectDir.replace(/'/g, "'\\''")}' && clear`;
    for (let i = 0; i < commands.length; i++) {
        sessions[i].write({ text: directoryCommand });
        delay(0.3);
        sessions[i].write({ text: commands[i] });
    }
}

function focusTab(iterm, { window, tab, sessionToSelect }) {
    window.select();
    tab.select();
    sessionToSelect?.select();
    iterm.activate();
}
