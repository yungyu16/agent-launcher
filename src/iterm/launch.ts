import { spawnSync } from 'node:child_process';
import { closeSync, constants, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ItermConfig } from '../config.ts';

const script = fileURLToPath(import.meta.resolve('#scripts/iterm.js'));
// macOS <sys/fcntl.h> 的 O_EXLOCK，Node.js 未导出。打开时取得独占锁，进程退出自动释放。
const O_EXLOCK = 0x20;

export function launchIterm(project: string, config: ItermConfig): number {
    const args = ['-l', 'JavaScript', script, project, config.windowProfile ?? '', ...config.commands];
    // 所有项目共用一个窗口。先加锁再查询，避免两个入口同时看见空窗口列表。
    const lock = join(homedir(), 'Library', 'Caches', 'alaunch-iterm.lock');
    const fd = openSync(lock, constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | O_EXLOCK, 0o600);
    try {
        const result = spawnSync('/usr/bin/osascript', args, { stdio: 'inherit' });
        if (result.error) throw result.error;
        return result.status ?? 1;
    } finally {
        closeSync(fd);
    }
}
