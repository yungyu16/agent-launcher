import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface RexWindowControl {
    openIfNeeded(): boolean; // 本次是否因没有原生窗口而请求开窗
    showSession(sessionId: string): boolean; // 显示目标分组后窗口是否已经全屏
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

export const macRexWindow: RexWindowControl = {
    openIfNeeded() {
        if (runWindowScript('has-window') === 'yes') return false;
        runMacCommand('/usr/bin/open', ['-b', bundleId]);
        return true;
    },
    showSession(sessionId) {
        runWindowScript('show-session', sessionId);
        return runWindowScript('wait-front', sessionId) === 'fullscreen';
    },
    waitForFullscreen(sessionId) {
        runWindowScript('wait-fullscreen', sessionId);
    },
};
