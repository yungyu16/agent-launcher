import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';

test('公共浮窗独立运行，标题和正文按原文传参，不改变调用方输出及退出码', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'alaunch-toast-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    // 替身等调用方退出后再写回参数，避免靠毫秒阈值判定。
    writeFileSync(
        join(dir, 'osascript'),
        `#!/bin/sh
        attempts=0
        while [ ! -e "$HOME/release" ]; do
            attempts=$((attempts + 1))
            [ "$attempts" -lt 300 ] || exit 1
            /bin/sleep 0.02
        done
        printf "%s\\0" "$@" > "$HOME/args.tmp"
        /bin/mv "$HOME/args.tmp" "$HOME/args"
        `,
        { mode: 0o755 },
    );
    const title = '项目提示';
    const message = '请检查路径\n/tmp/"foo" & $bar';
    const result = spawnSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            "import { showToast } from './dist/src/toast.js'; showToast(process.argv[1], process.argv[2])",
            title,
            message,
        ],
        { env: { PATH: dir, HOME: dir }, encoding: 'utf8', timeout: 5000 },
    );
    writeFileSync(join(dir, 'release'), '');
    const marker = join(dir, 'args');
    const deadline = Date.now() + 3000;
    while (!existsSync(marker) && Date.now() < deadline) await setTimeout(10);
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, '');
    const [flag, language, script, ...args] = readFileSync(marker, 'utf8').split('\0');
    assert.deepEqual([flag, language], ['-l', 'JavaScript']);
    assert.ok(script.endsWith('/scripts/toast.js'));
    assert.ok(existsSync(script));
    assert.deepEqual(args, [title, message, '']);
});
