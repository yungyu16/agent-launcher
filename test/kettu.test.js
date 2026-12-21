import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
    findKettuProject,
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
    const readAlert = () => (existsSync(alerts) ? readFileSync(alerts, 'utf8').split('\0').slice(0, -1) : []);
    const readCalls = () => (existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n') : []);
    return { home, env, readCalls, readAlert };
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
        assert.equal(findKettuProject(projects, '/b').path, '/b');
        assert.equal(findKettuProject(projects, '/c'), undefined);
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
    const { home, env, readCalls, readAlert } = setup(t, { projects: [{ path: '/proj', name: 'p' }] });
    const log = t.mock.method(console, 'log', () => {});
    assert.equal(launchKettu('/proj', { home, env }), 0);
    assert.deepEqual(readCalls(), [kettuProjectLink('/proj')]);
    assert.deepEqual(readAlert(), []);
    assert.deepEqual(
        log.mock.calls.map((c) => c.arguments[0]),
        ['opened'],
    );
});

const project = `/tmp/测试 "app" & 'server'`;
for (const [reason, data, action] of [
    ['未注册', { projects: [] }, '添加'],
    ['已归档', { projects: [{ path: project, archivedAt: 1 }] }, '恢复'],
]) {
    test(`项目${reason}时提示${action}并退出失败，不激活 Kettu`, (t) => {
        const { home, env, readCalls, readAlert } = setup(t, data);
        const log = t.mock.method(console, 'log', () => {});
        const error = t.mock.method(console, 'error', () => {});
        assert.equal(launchKettu(project, { home, env }), 1);
        assert.deepEqual(readCalls(), []);
        assert.deepEqual(
            log.mock.calls.map((c) => c.arguments[0]),
            ['unregistered'],
        );
        const [flag, script, title, message] = readAlert();
        assert.equal(flag, '-e');
        assert.match(script, /display alert/);
        assert.ok(!script.includes(project));
        assert.ok(title.includes(reason));
        assert.ok(message.includes(action) && message.includes(project));
        assert.equal(error.mock.calls[0].arguments[0], `${title}：${message}`);
    });
}

test('缺少 Kettu 状态文件时提示检查登记文件，不误报未注册', (t) => {
    const { home, env, readCalls, readAlert } = setup(t);
    t.mock.method(console, 'error', () => {});
    assert.equal(launchKettu(project, { home, env }), 1);
    assert.deepEqual(readCalls(), []);
    assert.match(readAlert()[2], /无法读取/);
    assert.ok(readAlert()[3].includes(kettuProjectsPath(home)));
});

test('打开链接失败时提示错误，不回退到无目标的窗口', (t) => {
    const { home, env, readCalls, readAlert } = setup(t, { projects: [{ path: project }] });
    t.mock.method(console, 'error', () => {});
    assert.equal(launchKettu(project, { home, env: { ...env, KETTU_TEST_EXIT: '1' } }), 1);
    assert.deepEqual(readCalls(), [kettuProjectLink(project)]);
    assert.match(readAlert()[2], /无法打开/);
});

test('弹窗不可用时保留原始失败原因和非零退出码', (t) => {
    const { home, env } = setup(t, { projects: [] });
    t.mock.method(console, 'log', () => {});
    const error = t.mock.method(console, 'error', () => {});
    assert.equal(launchKettu(project, { home, env: { ...env, PATH: home } }), 1);
    assert.match(error.mock.calls[0].arguments[0], /未注册/);
    assert.match(error.mock.calls[1].arguments[0], /无法显示提示/);
});
