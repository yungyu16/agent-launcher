// 由 osascript -l JavaScript 运行（JavaScript for Automation），不是 Node.js 脚本。
ObjC.import('AppKit');
ObjC.import('CoreGraphics');

const bundleId = 'com.superlogical.rex';

function run([action, sessionId]) {
    if (action === 'has-window') return windows().length > 0 ? 'yes' : 'no';
    if (action === 'show-session') {
        showSession(sessionId);
        return;
    }
    if (action === 'wait-front') {
        const window = waitForWindow(sessionId, () => true, 'Rex 目标分组未在前台显示');
        return isFullscreen(window) ? 'fullscreen' : 'windowed';
    }
    if (action === 'wait-fullscreen') {
        waitForWindow(sessionId, isFullscreen, 'Rex 目标分组的首窗未进入全屏');
        return 'fullscreen';
    }
    throw new Error(`未知的 Rex 窗口操作：${action}`);
}

function showSession(sessionId) {
    const rex = Application(bundleId);
    const matches = rex.sessions().filter((session) => isLocalSession(session, sessionId));
    if (matches.length !== 1) throw new Error(`无法在 Rex.app 唯一定位本机分组 ${sessionId}`);
    // 先指定要显示的工作区，再请求应用激活；单独 activate 可能只有菜单栏切过去。
    rex.show(matches[0]);
    rex.activate();
}

function isLocalSession(session, sessionId) {
    // Rex 脚本接口的 ID 带 host 前缀；Remote Control 返回的是本机 server 的 session ID。
    return session && session.id().split('/').pop() === sessionId && !session.remote();
}

function windows() {
    const apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundleId);
    const count = Number(apps.count);
    if (count > 1) throw new Error('无法唯一定位本机 Rex 实例');
    if (count === 0) return [];
    const pid = Number(apps.objectAtIndex(0).processIdentifier);
    // 包括其他 Space 和不在屏幕上的窗口；只看当前屏幕会把这些窗口误当成已关闭。
    const info = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(16, 0))); // excludeDesktopElements
    if (!Array.isArray(info)) throw new Error('无法读取 macOS 窗口列表');
    // 忽略 Rex 的菜单栏、标题条和小型面板，不依赖窗口标题或屏幕录制权限。
    return info.filter(
        (item) =>
            item.kCGWindowOwnerPID === pid &&
            item.kCGWindowLayer === 0 &&
            item.kCGWindowBounds.Width > 64 &&
            item.kCGWindowBounds.Height > 64,
    );
}

function isSessionInFront(sessionId) {
    const active = $.NSWorkspace.sharedWorkspace.frontmostApplication;
    if (ObjC.unwrap(active.bundleIdentifier) !== bundleId) return false;
    // 成为活动应用不等于可见；窗口还可能停在别的 Space。
    return (
        windows().some((item) => item.kCGWindowIsOnscreen) &&
        isLocalSession(Application(bundleId).currentSession(), sessionId)
    );
}

function activeWindow(sessionId) {
    if (!isSessionInFront(sessionId)) return undefined;
    return windows().find((item) => item.kCGWindowIsOnscreen);
}

function waitForWindow(sessionId, predicate, failure) {
    const deadline = Date.now() + 4000;
    do {
        const window = activeWindow(sessionId);
        if (window && predicate(window)) return window;
        $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.05));
    } while (Date.now() < deadline);
    throw new Error(failure);
}

function isFullscreen(window) {
    const bounds = window.kCGWindowBounds;
    const screens = $.NSScreen.screens;
    for (let i = 0; i < Number(screens.count); i++) {
        const id = screens.objectAtIndex(i).deviceDescription.objectForKey('NSScreenNumber').unsignedIntValue;
        const { origin, size } = $.CGDisplayBounds(id);
        if (
            bounds.X === origin.x &&
            bounds.Y === origin.y &&
            bounds.Width === size.width &&
            bounds.Height === size.height
        )
            return true;
    }
    return false;
}
