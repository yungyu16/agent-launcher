import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface RexWindowControl {
    // 没有可用原生窗口时拉起 App。
    openIfNeeded(): void;
    // 返回目标分组置前后的窗口状态，供调用方决定是否需要切换全屏。
    showSession(sessionId: string): 'fullscreen' | 'windowed';
    waitForFullscreen(sessionId: string): void;
}

const bundleId = 'com.superlogical.rex';
const windowTimeout = 5000;
const script = fileURLToPath(import.meta.resolve('#scripts/rex.js'));

export function rexGuiEnvironment(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
    // macOS 的 open 和脚本激活都可能拉起 App。不能把调用终端的 Rex/XDG 目录覆盖传给 GUI。
    const gui = { ...source };
    for (const name of Object.keys(gui)) {
        if (name.startsWith('REX_')) delete gui[name];
    }
    delete gui.XDG_CONFIG_HOME;
    delete gui.XDG_DATA_HOME;
    delete gui.XDG_RUNTIME_DIR;
    delete gui.XDG_STATE_HOME;
    return gui;
}

function runMacCommand(program: string, args: string[], timeout = windowTimeout): string {
    const result = spawnSync(program, args, {
        encoding: 'utf8',
        env: rexGuiEnvironment(),
        timeout,
        killSignal: 'SIGKILL',
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error(result.stderr.trim() || `${program} 退出：${result.status}`);
    }
    return result.stdout.trim();
}

function runWindowScript(
    action: 'has-window' | 'show-session' | 'wait-front' | 'wait-fullscreen',
    ...args: string[]
): string {
    // 第一次显示分组时，macOS 可能需要等用户确认允许调用方控制 Rex。
    const timeout = action === 'show-session' ? 30_000 : windowTimeout;
    return runMacCommand('/usr/bin/osascript', ['-l', 'JavaScript', script, action, ...args], timeout);
}

function windowState(value: string): 'fullscreen' | 'windowed' {
    if (value === 'fullscreen' || value === 'windowed') return value;
    throw new Error(`Rex 窗口脚本返回未知状态：${value || '(空)'}`);
}

export const macRexWindow: RexWindowControl = {
    openIfNeeded() {
        if (runWindowScript('has-window') === 'no') runMacCommand('/usr/bin/open', ['-b', bundleId]);
    },
    showSession(sessionId) {
        runWindowScript('show-session', sessionId);
        return windowState(runWindowScript('wait-front', sessionId));
    },
    waitForFullscreen(sessionId) {
        runWindowScript('wait-fullscreen', sessionId);
    },
};
