import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import type { ItermConfig } from './config.ts';
import { packageRoot } from './paths.ts';

const script = join(packageRoot, 'scripts/iterm.js');

export function launchIterm(project: string, config: ItermConfig): number {
    const result = spawnSync('/usr/bin/osascript', ['-l', 'JavaScript', script, project, ...config.commands], { stdio: 'inherit' });
    if (result.error) throw result.error;
    return result.status ?? 1;
}
