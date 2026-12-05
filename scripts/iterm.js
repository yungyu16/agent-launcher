// 由 osascript -l JavaScript 运行（JavaScript for Automation），不是 Node.js 脚本。
function run([projectDir, ...commands]) {
    if (commands.length < 1 || commands.length > 4) throw new Error('需要 1～4 个面板命令');

    const iterm = Application('com.googlecode.iterm2');
    // 创建标签和分屏前先激活应用，保留原生入口的前台初始化时序。
    iterm.activate();
    const windows = iterm.windows();
    for (const window of windows) {
        for (const tab of window.tabs()) {
            if (tab.currentSession().variable({ named: 'session.path' }) === projectDir) {
                focusTarget(iterm, window, tab);
                return 'reused';
            }
        }
    }

    const firstWindow = windows[0];
    const window = firstWindow ?? iterm.createWindowWithDefaultProfile();
    const tab = firstWindow ? window.createTabWithDefaultProfile() : window.currentTab();
    initializePanels(tab.currentSession(), projectDir, commands);
    focusTarget(iterm, window, tab);
    return 'created';
}

function initializePanels(firstSession, projectDir, commands) {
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

    const directoryCommand = `cd '${projectDir.replace(/'/g, "'\\''")}' && clear`;
    for (let i = 0; i < commands.length; i++) {
        sessions[i].write({ text: directoryCommand });
        delay(0.3);
        sessions[i].write({ text: commands[i] });
    }
}

function focusTarget(iterm, window, tab) {
    window.select();
    tab.select();
    iterm.activate();
}
