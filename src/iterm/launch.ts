import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { ItermConfig } from '../config.ts';

const script = fileURLToPath(import.meta.resolve('#scripts/iterm.js'));

export function launchIterm(project: string, config: ItermConfig): number {
    const result = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', script, project, ...config.commands], {
        stdio: 'inherit',
    });
    if (result.error) throw result.error;
    return result.status ?? 1;
}
