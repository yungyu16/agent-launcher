import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ItermConfig } from '../config.ts';

const script = fileURLToPath(import.meta.resolve('#scripts/iterm.js'));

export function launchIterm(project: string, config: ItermConfig): number {
    const args = ['-l', 'JavaScript', script, project, config.windowProfile ?? '', ...config.commands];
    const result = spawnSync('/usr/bin/osascript', args, { stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 1;
}
