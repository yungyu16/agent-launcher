import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';
import {
    findKettuProjects,
    kettuProjectLink,
    kettuProjectsPath,
    launchKettu,
    readKettuProjects,
} from '../dist/src/kettu/launch.js';

// 用替身记录跳转和弹窗参数，测试不触发真实 GUI。
function setup(t, projects) {
    const dir = mkdtempSync(join(tmpdir(), 'alaunch-kettu-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const home = join(dir, 'home');
    const state = join(home, 'Library', 'Application Support', 'Kettu', 'state');
    mkdirSync(state, { recursive: true });
    if (projects !== undefined) writeFileSync(join(state, 'projects.json'), JSON.stringify(projects));
    const bin = join(dir, 'bin');
    mkdirSync(bin);
    const calls = join(dir, 'calls.txt');
    writeFileSync(
        join(bin, 'open'),
        '#!/bin/sh\nprintf \'%s\\n\' "$@" >> "$KETTU_TEST_CALLS"\nexit "${KETTU_TEST_EXIT:-0}"\n',
        { mode: 0o755 },
    );
    const alerts = join(dir, 'alerts.txt');
    writeFileSync(join(bin, 'osascript'), '#!/bin/sh\nprintf "%s\\0" "$@" >> "$KETTU_TEST_ALERTS"\n', { mode: 0o755 });
    const env = { PATH: bin, KETTU_TEST_CALLS: calls, KETTU_TEST_ALERTS: alerts };
    const readAlert = async () => {
        // 提示脚本和 CLI 独立退出，等替身写完全部参数。
        const deadline = Date.now() + 3000;
        while (Date.now() < deadline) {
            const args = existsSync(alerts) ? readFileSync(alerts, 'utf8').split('\0').slice(0, -1) : [];
            if (args.length === 5) return args;
            await setTimeout(10);
        }
        assert.fail('未收到完整的提示参数');
    };
    const readCalls = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
    return { home, env, readCalls, readAlert, alerted: () => existsSync(alerts) };
}

test('项目登记读取容错与精确匹配', () => {
    const dir = mkdtempSync(join(tmpdir(), 'alaunch-kettu-read-'));
    try {
        const path = join(dir, 'projects.json');
        assert.equal(readKettuProjects(path), null);
        writeFileSync(path, 'broken = [');
        assert.equal(readKettuProjects(path), null);
        writeFileSync(path, JSON.stringify({ version: 1 }));
        assert.equal(readKettuProjects(path), null);
        writeFileSync(path, JSON.stringify({ projects: [{ path: '/a' }, { name: 'no-path' }, { path: '/b' }] }));
        const projects = readKettuProjects(path);
        assert.deepEqual(
            projects.map((p) => p.path),
            ['/a', '/b'],
        );
        assert.deepEqual(findKettuProjects(projects, '/b'), [{ path: '/b' }]);
        assert.deepEqual(findKettuProjects(projects, '/c'), []);
        assert.ok(
            kettuProjectsPath('/home/x').endsWith(
                join('Library', 'Application Support', 'Kettu', 'state', 'projects.json'),
            ),
        );
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('Deep Link 对项目路径做 URL 编码', () => {
    const path = '/tmp/a b/中文&x=1';
    assert.equal(kettuProjectLink(path), `kettu://project?path=${encodeURIComponent(path)}`);
    assert.match(kettuProjectLink(path), /%20/);
    assert.match(kettuProjectLink(path), /%26/);
});

test('已注册且激活的项目发送 project Deep Link', (t) => {
    const { home, env, readCalls, alerted } = setup(t, { projects: [{ path: '/proj', name: 'p' }] });
    const log = t.mock.method(console, 'log', () => {});
    assert.equal(launchKettu('/proj', { home, env }), 0);
    assert.deepEqual(readCalls(), [kettuProjectLink('/proj')]);
    assert.equal(alerted(), false);
    assert.deepEqual(
        log.mock.calls.map((c) => c.arguments[0]),
        ['opened'],
    );
});

const project = `/tmp/测试 "app" & 'server'`;
test('主目录匹配优先于其他项目的关联目录，忽略不合法的 folders', () => {
    const primary = { path: project };
    const other = { path: '/other', folders: [project] };
    assert.deepEqual(findKettuProjects([other, primary], project), [primary]);
    assert.deepEqual(findKettuProjects([{ path: '/other', folders: project }], project), []);
    assert.deepEqual(findKettuProjects([other], project + '/child'), []);
});

test('唯一关联目录用所属项目主目录跳转一次，不改登记文件', (t) => {
    const { home, env, readCalls, alerted } = setup(t, {
        projects: [{ path: project, folders: ['/extra', '/extra'], archivedAt: null }],
    });
    const path = kettuProjectsPath(home);
    const before = readFileSync(path);
    t.mock.method(console, 'log', () => {});
    assert.equal(launchKettu('/extra', { home, env }), 0);
    assert.deepEqual(readCalls(), [kettuProjectLink(project)]);
    assert.deepEqual(readFileSync(path), before);
    assert.equal(alerted(), false);
});

test('共享关联目录不按登记顺序猜项目，提示改用主目录', async (t) => {
    const { home, env, readCalls, readAlert } = setup(t, {
        projects: [
            { path: '/a', folders: [project] },
            { path: '/b', folders: [project] },
        ],
    });
    const log = t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    assert.equal(launchKettu(project, { home, env }), 1);
    assert.deepEqual(readCalls(), []);
    assert.equal(log.mock.calls[0].arguments[0], 'ambiguous');
    const [, , , title, message] = await readAlert();
    assert.match(title, /多个项目/);
    assert.ok(message.includes('主目录') && message.includes(project));
});

test('已归档主目录不回退到其他项目，关联目录报错也指明要恢复的主目录', async (t) => {
    const { home, env, readCalls, readAlert } = setup(t, {
        projects: [
            { path: '/b', folders: [project] },
            { path: project, archivedAt: 1, folders: ['/extra'] },
        ],
    });
    const projects = readKettuProjects(kettuProjectsPath(home));
    assert.deepEqual(findKettuProjects(projects, project), [projects[1]]);
    t.mock.method(console, 'log', () => {});
    t.mock.method(console, 'error', () => {});
    assert.equal(launchKettu('/extra', { home, env }), 1);
    assert.deepEqual(readCalls(), []);
    const [, , , title, message] = await readAlert();
    assert.match(title, /已归档/);
    assert.ok(message.includes(project));
});

for (const [reason, data, action] of [
    ['未注册', { projects: [] }, '添加'],
    ['已归档', { projects: [{ path: project, archivedAt: 1 }] }, '恢复'],
]) {
    test(`项目${reason}时提示${action}并退出失败，不激活 Kettu`, async (t) => {
        const { home, env, readCalls, readAlert } = setup(t, data);
        const log = t.mock.method(console, 'log', () => {});
        const error = t.mock.method(console, 'error', () => {});
        assert.equal(launchKettu(project, { home, env }), 1);
        assert.deepEqual(readCalls(), []);
        assert.deepEqual(
            log.mock.calls.map((c) => c.arguments[0]),
            ['unregistered'],
        );
        const [flag, language, script, title, message] = await readAlert();
        assert.deepEqual([flag, language], ['-l', 'JavaScript']);
        assert.ok(script.endsWith('/scripts/kettu.js'));
        assert.ok(existsSync(script));
        assert.ok(!script.includes(project));
        assert.ok(title.includes(reason));
        assert.ok(message.includes(action) && message.includes(project));
        assert.equal(error.mock.calls[0].arguments[0], `${title}：${message}`);
    });
}

test('缺少 Kettu 状态文件时提示检查登记文件，不误报未注册', async (t) => {
    const { home, env, readCalls, readAlert } = setup(t);
    t.mock.method(console, 'error', () => {});
    assert.equal(launchKettu(project, { home, env }), 1);
    assert.deepEqual(readCalls(), []);
    const [, , , title, message] = await readAlert();
    assert.match(title, /无法读取/);
    assert.ok(message.includes(kettuProjectsPath(home)));
});

test('打开链接失败时提示错误，不回退到无目标的窗口', async (t) => {
    const { home, env, readCalls, readAlert } = setup(t, { projects: [{ path: project }] });
    t.mock.method(console, 'error', () => {});
    assert.equal(launchKettu(project, { home, env: { ...env, KETTU_TEST_EXIT: '1' } }), 1);
    assert.deepEqual(readCalls(), [kettuProjectLink(project)]);
    assert.match((await readAlert())[3], /无法打开/);
});

test('浮窗不可用时保留原始失败原因和非零退出码', async (t) => {
    const { home, env } = setup(t, { projects: [] });
    t.mock.method(console, 'log', () => {});
    const error = t.mock.method(console, 'error', () => {});
    assert.equal(launchKettu(project, { home, env: { ...env, PATH: home } }), 1);
    assert.match(error.mock.calls[0].arguments[0], /未注册/);
    await setImmediate();
    assert.match(error.mock.calls[1].arguments[0], /无法启动提示/);
});

test('提示仍显示时，调用进程已经收到退出码和完整错误', async (t) => {
    const { home, env, readAlert } = setup(t, { projects: [] });
    // 让提示进程等调用方收到退出结果再写回参数，避免靠毫秒阈值判定。
    const release = join(home, 'release');
    const helper = join(env.PATH, 'osascript');
    writeFileSync(
        helper,
        `#!/bin/sh
        attempts=0
        while [ ! -e "$HOME/release" ]; do
            attempts=$((attempts + 1))
            [ "$attempts" -lt 300 ] || exit 1
            /bin/sleep 0.02
        done
        printf "%s\\0" "$@" > "$KETTU_TEST_ALERTS"
        `,
    );
    const result = spawnSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            "import { launchKettu } from './dist/src/kettu/launch.js'; process.exitCode = launchKettu('/missing')",
        ],
        { env: { ...env, HOME: home }, encoding: 'utf8', timeout: 5000 },
    );
    writeFileSync(release, '');
    await readAlert();
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, 'unregistered\n');
    assert.match(result.stderr, /未注册.*\/missing/s);
});
