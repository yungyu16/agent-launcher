import test from 'node:test';
import assert from 'node:assert/strict';
import {
    existsSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

// 响应由测试按已核实的 CLI 契约提供；替身只执行协议，不运行任何布局命令。
function fixture(callback) {
    const dir = mkdtempSync(join(tmpdir(), "rex launcher ' test-"));
    const binaryDir = join(dir, 'bin');
    const log = join(dir, 'calls.jsonl');
    const responses = join(dir, 'responses.json');
    const windowLog = join(dir, 'windows.jsonl');
    const state = join(dir, 'state');
    mkdirSync(binaryDir);
    mkdirSync(state);
    writeFileSync(responses, '[]');
    writeFileSync(
        join(binaryDir, 'rex'),
        `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const cwd = process.cwd();
const context = Object.fromEntries(Object.entries(process.env).filter(([key]) => ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_CLIENT', 'REX_SERVER', 'REX_RUNTIME_DIR'].includes(key)));
const name = (${commandName.toString()})(args);
const pendingPath = require('node:path').join(process.env.XDG_STATE_HOME, 'alaunch', encodeURIComponent(cwd) + '.json.pending');
const pending = fs.existsSync(pendingPath);
fs.appendFileSync(process.env.REX_TEST_LOG, JSON.stringify({args, cwd, context, pending}) + '\\n');
const path = process.env.REX_TEST_RESPONSES;
const responses = JSON.parse(fs.readFileSync(path, 'utf8'));
const index = responses.findIndex(response => response.command === name);
const response = responses[index];
if (response && !response.repeat) responses.splice(index, 1);
fs.writeFileSync(path, JSON.stringify(responses));
if (!response) { console.error('unexpected Rex request: ' + JSON.stringify(args)); process.exit(97); }
if (response.hang) { process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); return; }
if (response.stdout) process.stdout.write(response.stdout);
if (response.stderr) process.stderr.write(response.stderr);
process.exit(response.status ?? 0);
`,
        { mode: 0o755 },
    );
    const env = {
        ...process.env,
        PATH: `${binaryDir}:${process.env.PATH ?? ''}`,
        XDG_STATE_HOME: state,
        REX_TEST_LOG: log,
        REX_TEST_RESPONSES: responses,
        REX_TEST_WINDOWS: windowLog,
        REX_SESSION: 'inherited-session',
        REX_WINDOW: 'inherited-window',
        REX_BLOCK: 'inherited-block',
        REX_CLIENT: 'inherited-client',
        REX_SERVER: 'inherited-server',
        REX_RUNTIME_DIR: 'inherited-runtime',
    };
    const runner = join(dir, 'invoke.mjs');
    writeFileSync(
        runner,
        `import { launchRex } from ${JSON.stringify(pathToFileURL(resolve('dist/src/rex/launch.js')).href)};
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const [project, config, options] = JSON.parse(process.env.REX_TEST_INPUT);
function record(phase, sessionId) {
    const log = process.env.REX_TEST_LOG;
    const cliCalls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\\n').length : 0;
    appendFileSync(process.env.REX_TEST_WINDOWS, JSON.stringify({phase, cliCalls, sessionId}) + '\\n');
}
const windows = {
    openIfNeeded() {
        record('launch');
        return options.openRequested ?? false;
    },
    showSession(sessionId) {
        record('show', sessionId);
        if (options.failShow) throw new Error('focus denied');
        return options.alreadyFullscreen ?? false;
    },
    waitForFullscreen() {
        record('wait-fullscreen');
        if (options.failFullscreen) throw new Error('fullscreen denied');
    },
};
try {
    const value = await launchRex(project, config, { windows });
    console.log(JSON.stringify({ok: true, value}));
} catch (error) {
    console.log(JSON.stringify({ok: false, message: error.message, code: error.code}));
    process.exitCode = 1;
}
`,
    );
    const api = {
        dir,
        state,
        respond(entries) {
            writeFileSync(responses, JSON.stringify(entries));
        },
        calls() {
            return existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
        },
        windowCalls() {
            return existsSync(windowLog)
                ? readFileSync(windowLog, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
                : [];
        },
        remaining() {
            return JSON.parse(readFileSync(responses, 'utf8'));
        },
        invoke(project, config, options = {}) {
            const started = performance.now();
            const result = spawnSync(process.execPath, [runner], {
                encoding: 'utf8',
                env: {
                    ...env,
                    REX_TEST_INPUT: JSON.stringify([realpathSync(project), config, options]),
                },
                timeout: 10000,
                killSignal: 'SIGKILL',
            });
            assert.equal(result.error, undefined, '启动器必须自行退出，不能依赖测试外部超时');
            const output = result.stdout.trim().split('\n').at(-1);
            assert.ok(output, result.stderr);
            return { ...result, outcome: JSON.parse(output), elapsed: performance.now() - started };
        },
    };
    try {
        return callback(api);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const config = { session: 'Projects', commands: ["echo 'left'; echo $HOME", 'echo right'] };
const session = { session_id: 'session-1', label: 'Projects' };
const window = { window_id: 'window-1', label: 'project' };
const client = { client_id: 'client-1', info: { kind: 'app', platform: 'macos' }, principal: { transport: 'unix' } };
const hostId = 'host-app';

function json(command, data) {
    return { command, stdout: JSON.stringify(data) };
}

function serverStatus(data = {}) {
    return json('api call server.status', { exit_empty: false, host_id: hostId, ...data });
}

function replies({ sessions = [], windows, create, clients = [client], select = true, fullscreen = false } = {}) {
    const plan = [serverStatus(), json('client ls', { clients }), json('ls', { sessions })];
    if (windows !== undefined) plan.push(json('window ls', { session_id: session.session_id, windows }));
    if (create === 'session')
        plan.push(
            json('api call session.create', {
                session_id: session.session_id,
                initial_windows: [{ window_id: window.window_id }],
            }),
        );
    if (create === 'window') plan.push(json('api call session.new_window', { window_id: window.window_id }));
    if (select) plan.push({ command: 'do' });
    if (fullscreen) plan.push({ command: 'do' });
    return plan;
}

function commandName(args) {
    const offset = 3;
    const command = args[offset];
    if (command === 'api') return args.slice(offset, offset + 3).join(' ');
    if (['window', 'client'].includes(command)) return args.slice(offset, offset + 2).join(' ');
    return command;
}

function command(call) {
    return commandName(call.args);
}

function request(call) {
    return JSON.parse(call.args[6]);
}

function pane(project, command) {
    return {
        block: {
            flavor: 'com.superlogical.terminal.shell',
            options: {
                cwd: realpathSync(project),
                shell: 'none',
                command: ['/bin/zsh', '-il'],
                initial_input: `${command}\n`,
            },
        },
    };
}

function split(direction, before, after) {
    return { split: { direction, before, after, ratio: 0.5 } };
}

function mappingPath(f, project) {
    return join(f.state, 'alaunch', `${encodeURIComponent(realpathSync(project))}.json`);
}

function seed(f, project, record = {}) {
    const path = mappingPath(f, project);
    mkdirSync(join(f.state, 'alaunch'), { recursive: true });
    writeFileSync(
        path,
        JSON.stringify({
            version: 1,
            project: realpathSync(project),
            rex: { session: config.session, sessionId: session.session_id, windowId: window.window_id, ...record },
        }),
    );
    return path;
}

function succeeded(result) {
    assert.equal(result.status, 0, JSON.stringify(result.outcome) + result.stderr);
    assert.deepEqual(result.outcome, { ok: true, value: 0 });
}

function failed(result, pattern) {
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.equal(result.outcome.ok, false);
    assert.doesNotMatch(
        result.outcome.message,
        /unexpected Rex request/,
        '失败必须来自被测场景，不能由替身缺少响应造成',
    );
    if (pattern) assert.match(result.outcome.message, pattern);
}

function noLayout(calls) {
    assert.ok(
        !calls.some((call) =>
            ['api call session.create', 'api call session.new_window', 'new', 'window new', 'split'].includes(
                command(call),
            ),
        ),
        JSON.stringify(calls),
    );
}

function assertSelection(calls, clientId = client.client_id, windowId = window.window_id) {
    const selections = calls.filter((call) => command(call) === 'do' && call.args.includes('session.select'));
    assert.equal(selections.length, 1, '必须精确选择一次目标 tab');
    const [select] = selections;
    assert.deepEqual(select.args.slice(3, -1), ['do', '-C', clientId, 'session.select', '--args']);
    assert.deepEqual(JSON.parse(select.args.at(-1)), { session_id: session.session_id, window_id: windowId });
    return select;
}

test('Rex 首建 session/tab：隔离命令参数、创建默认布局并持久化映射', () => {
    fixture((f) => {
        f.respond(replies({ create: 'session' }));
        const result = f.invoke(f.dir, config);
        succeeded(result);
        assert.match(result.stdout, /^created$/m);
        const calls = f.calls();
        assert.deepEqual(calls.map(command), [
            'api call server.status',
            'client ls',
            'ls',
            'api call session.create',
            'do',
        ]);
        const select = assertSelection(calls);
        assert.deepEqual(f.windowCalls(), [
            { phase: 'launch', cliCalls: 0 },
            { phase: 'show', cliCalls: calls.indexOf(select), sessionId: session.session_id },
        ]);
        for (const call of calls) {
            assert.deepEqual(call.context, {}, 'CLI 不应继承来源 pane 的 Rex namespace 或远端 server');
            assert.equal(call.cwd, realpathSync(f.dir));
            assert.equal(call.args[0], '--timeout');
            assert.equal(call.args[2], '--autostart=false');
            // 服务端和客户端探测共用启动预算。
            if (['api call server.status', 'client ls'].includes(command(call)))
                assert.ok(
                    /^\d+ms$/.test(call.args[1]) &&
                        parseInt(call.args[1], 10) > 0 &&
                        parseInt(call.args[1], 10) <= 5000,
                );
            else assert.equal(call.args[1], '5000ms');
        }
        const create = calls[3];
        assert.equal(create.args.length, 7, '布局与命令必须封装为一个 JSON 参数');
        assert.equal(create.pending, true, '先写 pending，再发送创建请求');
        assert.deepEqual(request(create), {
            label: config.session,
            initial_windows: [
                {
                    window_label: basename(f.dir),
                    layout: split('horizontal', pane(f.dir, config.commands[0]), pane(f.dir, config.commands[1])),
                },
            ],
        });
        assert.deepEqual(JSON.parse(readFileSync(mappingPath(f, f.dir), 'utf8')), {
            version: 1,
            project: realpathSync(f.dir),
            rex: { session: config.session, sessionId: session.session_id, windowId: window.window_id, hostId },
        });
        assert.equal(existsSync(`${mappingPath(f, f.dir)}.pending`), false, '正常保存映射后必须清除创建意图');
        assert.equal(existsSync(join(f.state, 'alaunch', 'launch.lock')), false);
        assert.equal(f.remaining().length, 0);
    });
});

test('项目状态文件名编码真实路径，元数据包含可扩展的 Rex 对象', () => {
    fixture((f) => {
        f.respond(replies({ create: 'session' }));
        succeeded(f.invoke(f.dir, config));
        const file = mappingPath(f, f.dir);
        assert.equal(file, join(f.state, 'alaunch', `${encodeURIComponent(realpathSync(f.dir))}.json`));
        const value = JSON.parse(readFileSync(file, 'utf8'));
        assert.equal(value.project, realpathSync(f.dir));
        assert.deepEqual(value.rex, {
            session: config.session,
            sessionId: session.session_id,
            windowId: window.window_id,
            hostId,
        });
        assert.equal(value.metadata, undefined);
        assert.deepEqual(readdirSync(join(f.state, 'alaunch')), [`${encodeURIComponent(realpathSync(f.dir))}.json`]);
    });
});

test('Rex 带空格的 Team Projects 分组名称可创建及读回复用', () => {
    fixture((f) => {
        const spacedConfig = { ...config, session: 'Team Projects' };
        f.respond(replies({ create: 'session' }));
        succeeded(f.invoke(f.dir, spacedConfig));
        assert.equal(request(f.calls()[3]).label, spacedConfig.session);
        assert.equal(JSON.parse(readFileSync(mappingPath(f, f.dir), 'utf8')).rex.session, spacedConfig.session);
        f.respond(replies({ sessions: [{ ...session, label: spacedConfig.session }], windows: [window] }));
        const retry = f.invoke(f.dir, spacedConfig);
        succeeded(retry);
        assert.match(retry.stdout, /^reused$/m);
        assert.deepEqual(f.calls().slice(5).map(command), [
            'api call server.status',
            'client ls',
            'ls',
            'window ls',
            'do',
        ]);
        assert.equal(f.remaining().length, 0);
    });
});

test('Rex 240 字节编码状态文件名可正常落盘并读回', () => {
    fixture((f) => {
        const parent = join(f.dir, 'long-parent-expanding-state-name');
        mkdirSync(parent);
        const overhead = Buffer.byteLength(`${encodeURIComponent(realpathSync(parent) + '/')}.json`);
        const project = join(parent, 'x'.repeat(240 - overhead));
        mkdirSync(project);
        const file = mappingPath(f, project);
        assert.equal(Buffer.byteLength(basename(file)), 240);
        f.respond(replies({ create: 'session' }));
        succeeded(f.invoke(project, config));
        assert.equal(JSON.parse(readFileSync(file, 'utf8')).project, realpathSync(project));
        assert.deepEqual(readdirSync(join(f.state, 'alaunch')), [basename(file)]);
        f.respond(replies({ sessions: [session], windows: [window] }));
        const retry = f.invoke(project, config);
        succeeded(retry);
        assert.match(retry.stdout, /^reused$/m);
        assert.equal(f.remaining().length, 0);
    });
});

for (const recordHost of [hostId, undefined]) {
    test(`Rex 同一分组中关闭项目 tab 后，直接创建并只初始化一次（${recordHost ? '已记录工作区' : '原分组仍在'}）`, () => {
        fixture((f) => {
            const file = seed(f, f.dir, { hostId: recordHost, windowId: 'closed-window' });
            // 原分组改名也不影响定位，更不需要再建一个同名分组。
            f.respond(replies({ sessions: [{ ...session, label: 'renamed' }], windows: [], create: 'window' }));
            const first = f.invoke(f.dir, config);
            succeeded(first);
            assert.match(first.stdout, /^created$/m);
            const calls = f.calls();
            assert.deepEqual(calls.map(command), [
                'api call server.status',
                'client ls',
                'ls',
                'window ls',
                'api call session.new_window',
                'do',
            ]);
            assertSelection(calls);
            assert.equal(existsSync(`${file}.pending`), false);
            assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).rex, {
                session: config.session,
                sessionId: session.session_id,
                windowId: window.window_id,
                hostId,
            });
            f.respond(replies({ sessions: [session], windows: [window] }));
            const second = f.invoke(f.dir, config);
            succeeded(second);
            assert.match(second.stdout, /^reused$/m);
            noLayout(f.calls().slice(calls.length));
            assert.equal(f.remaining().length, 0);
        });
    });
}

test('Rex 复用按持久化 ID：重命名 session/tab 和手动 panes 后不重新初始化', () => {
    fixture((f) => {
        seed(f, f.dir);
        f.respond(
            replies({
                sessions: [{ ...session, label: 'renamed session' }],
                windows: [{ ...window, label: 'renamed tab', block_ids: ['manual-1', 'manual-2', 'manual-3'] }],
            }),
        );
        const result = f.invoke(f.dir, { ...config, commands: ['changed command'] });
        succeeded(result);
        assert.match(result.stdout, /^reused$/m);
        const calls = f.calls();
        assert.deepEqual(calls.map(command), ['api call server.status', 'client ls', 'ls', 'window ls', 'do']);
        const select = assertSelection(calls);
        assert.deepEqual(f.windowCalls(), [
            { phase: 'launch', cliCalls: 0 },
            { phase: 'show', cliCalls: calls.indexOf(select), sessionId: session.session_id },
        ]);
        noLayout(calls);
        assert.equal(f.remaining().length, 0);
    });
});

for (const [scenario, openRequested, alreadyFullscreen, fullscreen] of [
    ['本次新开普通窗口才切换全屏并等待', true, false, true],
    ['已有普通窗口不切换全屏', false, false, false],
    ['本次新开的窗口已经全屏则不切换', true, true, false],
]) {
    test(`Rex ${scenario}，仍复用持久化 tab`, () => {
        fixture((f) => {
            seed(f, f.dir);
            const otherClient = { ...client, client_id: 'client-2', info: { ...client.info, label: 'Work Mac' } };
            f.respond(replies({ sessions: [session], windows: [window], clients: [client, otherClient], fullscreen }));
            const result = f.invoke(
                f.dir,
                { ...config, client: otherClient.info.label },
                { openRequested, alreadyFullscreen },
            );
            succeeded(result);
            assert.match(result.stdout, /^reused$/m);
            const calls = f.calls();
            noLayout(calls);
            const select = assertSelection(calls, otherClient.client_id);
            const actions = calls.filter((call) => command(call) === 'do');
            assert.equal(actions.length, fullscreen ? 2 : 1);
            assert.equal(actions[0], select);
            if (fullscreen)
                assert.deepEqual(actions[1].args.slice(3), [
                    'do',
                    '-C',
                    otherClient.client_id,
                    'client.window.fullscreen.toggle',
                ]);
            assert.deepEqual(f.windowCalls(), [
                { phase: 'launch', cliCalls: 0 },
                { phase: 'show', cliCalls: calls.indexOf(select), sessionId: session.session_id },
                ...(fullscreen ? [{ phase: 'wait-fullscreen', cliCalls: calls.indexOf(actions[1]) + 1 }] : []),
            ]);
            assert.equal(f.remaining().length, 0);
        });
    });
}

test('Rex 显示 session 失败保留布局且不选择标签，重试复用并按首窗顺序全屏', () => {
    fixture((f) => {
        f.respond(replies({ create: 'session', select: false }));
        const first = f.invoke(f.dir, config, { openRequested: true, failShow: true });
        failed(first, /显示.*focus denied/);
        assert.doesNotMatch(first.outcome.message, /全屏/);
        assert.doesNotMatch(first.stdout, /^created$/m);
        const path = mappingPath(f, f.dir);
        assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).rex, {
            session: config.session,
            sessionId: session.session_id,
            windowId: window.window_id,
            hostId,
        });
        assert.equal(existsSync(`${path}.pending`), false);
        const firstCalls = f.calls();
        assert.deepEqual(firstCalls.map(command), [
            'api call server.status',
            'client ls',
            'ls',
            'api call session.create',
        ]);
        assert.deepEqual(f.windowCalls(), [
            { phase: 'launch', cliCalls: 0 },
            { phase: 'show', cliCalls: firstCalls.length, sessionId: session.session_id },
        ]);
        assert.equal(f.remaining().length, 0);
        f.respond(replies({ sessions: [session], windows: [window], fullscreen: true }));
        const retry = f.invoke(f.dir, config, { openRequested: true });
        succeeded(retry);
        assert.match(retry.stdout, /^reused$/m);
        const calls = f.calls();
        const retryCalls = calls.slice(firstCalls.length);
        assert.deepEqual(retryCalls.map(command), [
            'api call server.status',
            'client ls',
            'ls',
            'window ls',
            'do',
            'do',
        ]);
        const select = assertSelection(retryCalls);
        assert.equal(retryCalls[4], select);
        assert.deepEqual(retryCalls[5].args.slice(3), [
            'do',
            '-C',
            client.client_id,
            'client.window.fullscreen.toggle',
        ]);
        assert.deepEqual(f.windowCalls().slice(2), [
            { phase: 'launch', cliCalls: firstCalls.length },
            { phase: 'show', cliCalls: calls.indexOf(select), sessionId: session.session_id },
            { phase: 'wait-fullscreen', cliCalls: calls.length },
        ]);
        assert.equal(f.remaining().length, 0);
    });
});

test('Rex 首窗等待全屏失败时报告全屏阶段，目标标签已选中', () => {
    fixture((f) => {
        seed(f, f.dir);
        f.respond(replies({ sessions: [session], windows: [window], fullscreen: true }));
        const result = f.invoke(f.dir, config, { openRequested: true, failFullscreen: true });
        failed(result, /全屏.*fullscreen denied/);
        assert.doesNotMatch(result.outcome.message, /显示/);
        const calls = f.calls();
        const select = assertSelection(calls);
        assert.deepEqual(calls.at(-1).args.slice(3), ['do', '-C', client.client_id, 'client.window.fullscreen.toggle']);
        assert.deepEqual(f.windowCalls(), [
            { phase: 'launch', cliCalls: 0 },
            { phase: 'show', cliCalls: calls.indexOf(select), sessionId: session.session_id },
            { phase: 'wait-fullscreen', cliCalls: calls.length },
        ]);
        assert.equal(f.remaining().length, 0);
    });
});

test('Rex 已有分组、项目无映射时创建标签，不查询标签列表', () => {
    fixture((f) => {
        f.respond(replies({ sessions: [session], create: 'window' }));
        succeeded(f.invoke(f.dir, config));
        const calls = f.calls();
        assert.deepEqual(calls.map(command), [
            'api call server.status',
            'client ls',
            'ls',
            'api call session.new_window',
            'do',
        ]);
        assert.deepEqual(request(calls[3]), {
            session_id: session.session_id,
            window_label: basename(f.dir),
            layout: split('horizontal', pane(f.dir, config.commands[0]), pane(f.dir, config.commands[1])),
            focus: false,
        });
        assertSelection(calls);
        assert.equal(f.remaining().length, 0);
    });
});

test('Rex 旧记录没有工作区身份、原分组不在时，不向同名分组新建标签', () => {
    fixture((f) => {
        const file = seed(f, f.dir, { sessionId: 'old-session' });
        const original = readFileSync(file, 'utf8');
        f.respond(replies({ sessions: [session], select: false }));
        failed(f.invoke(f.dir, config), /找不到此项目原来的分组/);
        assert.equal(readFileSync(file, 'utf8'), original);
        noLayout(f.calls());
        assert.equal(existsSync(`${file}.pending`), false);
    });
});

for (const [name, contents] of [
    ['无效 JSON', '{broken'],
    ['版本不支持', JSON.stringify({ version: 2, project: '/other', sessionId: 's', windowId: 'w' })],
    ['字段缺失', JSON.stringify({ version: 1 })],
    ['缺少 Rex 映射', (project) => JSON.stringify({ version: 1, project })],
    ['项目不匹配', JSON.stringify({ version: 1, project: '/other', sessionId: 's', windowId: 'w' })],
]) {
    test(`Rex 损坏映射 ${name} 拒绝创建，保留原文件`, () => {
        fixture((f) => {
            const path = seed(f, f.dir);
            const text = typeof contents === 'function' ? contents(realpathSync(f.dir)) : contents;
            writeFileSync(path, text);
            f.respond(replies({ create: 'session' }));
            failed(f.invoke(f.dir, config));
            noLayout(f.calls());
            assert.equal(readFileSync(path, 'utf8'), text);
            assert.deepEqual(f.calls(), [], '损坏记录必须在 CLI 与 GUI 操作前拒绝');
            assert.deepEqual(f.windowCalls(), []);
            assert.equal(
                existsSync(join(f.state, 'alaunch', 'launch.lock')),
                false,
                '读取记录失败也应释放本次取得的锁',
            );
        });
    });
}

for (const [name, response] of [
    ['无效 JSON', { stdout: 'not-json' }],
    ['结构错误', { stdout: '{"sessions":null}' }],
    ['分组条目缺少 ID', { stdout: '{"sessions":[{"label":"Projects"}]}' }],
    ['分组条目缺少名称', { stdout: '{"sessions":[{"session_id":"session-1"}]}' }],
    ['结构化错误 stderr', { status: 1, stderr: '{"error":{"code":"permission_denied","message":"test denied"}}' }],
    ['结构化错误 stdout', { status: 1, stdout: '{"error":{"code":"permission_denied","message":"test denied"}}' }],
    ['非 JSON 错误', { status: 1, stderr: 'test plain failure' }],
]) {
    test(`Rex 查询 ${name} 不重发、不初始化布局`, () => {
        fixture((f) => {
            f.respond([serverStatus(), json('client ls', { clients: [client] }), { command: 'ls', ...response }]);
            const result = f.invoke(f.dir, config);
            failed(result);
            if (response.stderr?.includes('test denied') || response.stdout?.includes('test denied'))
                assert.match(result.outcome.message, /test denied/);
            if (response.stderr === 'test plain failure') assert.match(result.outcome.message, /test plain failure/);
            assert.equal(f.remaining().length, 0);
            assert.equal(f.calls().filter((call) => command(call) === 'ls').length, 1);
            noLayout(f.calls());
            assert.ok(!f.calls().some((call) => command(call) === 'do'));
        });
    });
}

for (const [scenario, reply, pattern] of [
    ['无效列表', { session_id: session.session_id, windows: null }, /有效列表/],
    ['单个 tab 缺少 ID', { session_id: session.session_id, windows: [{ label: 'possibly the project' }] }, /有效 ID/],
    ['返回不同 session', { session_id: 'other-session', windows: [] }, /不同的 session/],
    ['缺少 session ID', { windows: [] }, /有效 ID/],
]) {
    test(`Rex 查询逻辑 tab ${scenario}时不当作 tab 已关闭`, () => {
        fixture((f) => {
            const path = seed(f, f.dir);
            const original = readFileSync(path, 'utf8');
            const plan = replies({ sessions: [session] });
            f.respond([...plan.slice(0, -1), json('window ls', reply)]);
            failed(f.invoke(f.dir, config), pattern);
            assert.deepEqual(f.calls().map(command), ['api call server.status', 'client ls', 'ls', 'window ls']);
            assert.equal(readFileSync(path, 'utf8'), original);
            assert.equal(existsSync(`${path}.pending`), false);
            assert.equal(f.remaining().length, 0);
        });
    });
}

for (const [create, invalidIds] of [
    [
        'session',
        {
            session_id: session.session_id,
            initial_windows: [{ window_id: window.window_id }, { window_id: 'other-window' }],
        },
    ],
    ['window', { window_id: null }],
]) {
    for (const [failure, response, pattern] of [
        ['超时', { hang: true }, /超时|timeout/i],
        ['无效 JSON', { stdout: 'not-json' }, /无效 JSON/],
        ['无法确认唯一有效 ID', { stdout: JSON.stringify(invalidIds) }, /唯一初始 window|有效 ID/],
    ]) {
        test(`Rex ${create} 创建${failure}保留 pending，第二次启动不再调用 CLI`, () => {
            fixture((f) => {
                const plan = replies(create === 'session' ? { create } : { sessions: [session], create });
                const name = create === 'session' ? 'api call session.create' : 'api call session.new_window';
                Object.assign(
                    plan.find((reply) => reply.command === name),
                    response,
                );
                f.respond(plan);
                const result = f.invoke(f.dir, config);
                failed(result, pattern);
                assert.ok(result.elapsed < 8500, `请求应在内部预算内结束：${result.elapsed}ms`);
                const creates = f.calls().filter((call) => command(call) === name);
                assert.equal(creates.length, 1);
                assert.equal(creates[0].pending, true);
                assert.ok(!f.calls().some((call) => command(call) === 'do'));
                const pending = `${mappingPath(f, f.dir)}.pending`;
                assert.ok(existsSync(pending));
                assert.equal(existsSync(mappingPath(f, f.dir)), false);
                const pendingContents = readFileSync(pending, 'utf8');
                assert.equal(JSON.parse(pendingContents).hostId, hostId);
                assert.equal(
                    JSON.parse(pendingContents).sessionId,
                    create === 'window' ? session.session_id : undefined,
                );
                const calls = f.calls();
                const windowCalls = f.windowCalls();
                f.respond([]);
                failed(f.invoke(f.dir, config), /创建结果尚未确认|pending/);
                assert.deepEqual(f.calls(), calls, 'pending 必须在探测 Server 或任何 CLI 请求前拒绝');
                assert.deepEqual(f.windowCalls(), windowCalls, 'pending 拒绝时也不能操作 GUI');
                assert.equal(readFileSync(pending, 'utf8'), pendingContents);
                assert.equal(
                    existsSync(join(f.state, 'alaunch', 'launch.lock')),
                    false,
                    'pending 拒绝后必须释放本次取得的锁',
                );
            });
        });
    }
}

test('Rex 冷启动只等待 App 启动 Server，原标签恢复后直接复用', () => {
    fixture((f) => {
        const file = seed(f, f.dir, { hostId });
        const original = readFileSync(file, 'utf8');
        const unavailable = {
            command: 'api call server.status',
            status: 4,
            stderr: 'Error: no Rex server is running at /tmp/rex.sock, and autostart is disabled\n',
        };
        f.respond([unavailable, ...replies({ sessions: [session], windows: [window] })]);
        const result = f.invoke(f.dir, config, { openRequested: true, alreadyFullscreen: true });
        succeeded(result);
        assert.match(result.stdout, /^reused$/m);
        assert.deepEqual(f.calls().map(command), [
            'api call server.status',
            'api call server.status',
            'client ls',
            'ls',
            'window ls',
            'do',
        ]);
        assert.ok(f.calls().every(({ args }) => args.includes('--autostart=false')));
        assert.equal(readFileSync(file, 'utf8'), original);
        assert.equal(existsSync(`${file}.pending`), false);
    });
});

for (const [name, status, expected] of [
    ['CLI 临时服务', serverStatus({ exit_empty: true }), /CLI 临时服务/],
    ['无法确认启动归属', serverStatus({ exit_empty: undefined }), /exit_empty/],
    ['无法确认存档身份', serverStatus({ host_id: undefined }), /host_id/],
    [
        '其他服务端连接错误',
        { command: 'api call server.status', status: 4, stderr: 'permission denied' },
        /permission denied/,
    ],
]) {
    test(`Rex ${name}时不接受连接，不创建标签或覆盖映射`, () => {
        fixture((f) => {
            const file = seed(f, f.dir, { hostId });
            const original = readFileSync(file, 'utf8');
            f.respond([status]);
            failed(f.invoke(f.dir, config), expected);
            assert.deepEqual(f.calls().map(command), ['api call server.status']);
            assert.equal(readFileSync(file, 'utf8'), original);
            assert.equal(existsSync(`${file}.pending`), false);
        });
    });
}

for (const [name, record, expected] of [
    ['返回不同工作区', { hostId: 'host-other' }, /不是此项目原来的工作区/],
    ['已绑定项目修改分组配置', { session: 'Old Projects' }, /与当前配置 Projects 不一致/],
]) {
    test(`Rex ${name}时不查询项目或覆盖映射`, () => {
        fixture((f) => {
            const file = seed(f, f.dir, record);
            const original = readFileSync(file, 'utf8');
            f.respond([serverStatus(), json('client ls', { clients: [client] })]);
            failed(f.invoke(f.dir, config), expected);
            assert.deepEqual(f.calls().map(command), ['api call server.status', 'client ls']);
            assert.equal(readFileSync(file, 'utf8'), original);
            assert.equal(existsSync(`${file}.pending`), false);
        });
    });
}

test('Rex 客户端列表只接受本机 Unix App，忽略无 info 的 CLI 和远端 App', () => {
    fixture((f) => {
        seed(f, f.dir);
        const remoteMac = { ...client, client_id: 'remote-mac', principal: { transport: 'tcp' } };
        f.respond(
            replies({
                sessions: [session],
                windows: [window],
                clients: [{ client_id: 'temporary-cli' }, remoteMac, client],
            }),
        );
        succeeded(f.invoke(f.dir, config));
        noLayout(f.calls());
        assertSelection(f.calls());
        assert.equal(f.calls().filter((call) => command(call) === 'client ls').length, 1);
        assert.equal(f.remaining().length, 0);
    });
});

for (const selectedClient of [undefined, 'Work Mac']) {
    test(`Rex 忽略同名待重连客户端，选中在线客户端（${selectedClient ?? '自动'}）`, () => {
        fixture((f) => {
            seed(f, f.dir);
            const current = { ...client, info: { ...client.info, label: 'Work Mac' }, connection_state: 'connected' };
            const lost = { ...current, client_id: 'client-old', connection_state: 'lost' };
            f.respond(replies({ sessions: [session], windows: [window], clients: [lost, current] }));
            succeeded(f.invoke(f.dir, { ...config, client: selectedClient }));
            noLayout(f.calls());
            assertSelection(f.calls(), current.client_id);
            assert.equal(f.remaining().length, 0);
        });
    });
}

test('Rex 等待指定客户端重连后再选中标签', () => {
    fixture((f) => {
        seed(f, f.dir);
        const responses = replies({
            sessions: [session],
            windows: [window],
            clients: [{ ...client, connection_state: 'connected' }],
        });
        responses.splice(1, 0, json('client ls', { clients: [{ ...client, connection_state: 'lost' }] }));
        f.respond(responses);
        succeeded(f.invoke(f.dir, { ...config, client: client.client_id }));
        assert.deepEqual(f.calls().map(command), [
            'api call server.status',
            'client ls',
            'client ls',
            'ls',
            'window ls',
            'do',
        ]);
        assertSelection(f.calls());
        assert.equal(f.remaining().length, 0);
    });
});

test('Rex 首次开窗时，等待尚未出现在列表里的指定客户端', () => {
    fixture((f) => {
        seed(f, f.dir);
        const responses = replies({ sessions: [session], windows: [window] });
        responses.splice(1, 0, json('client ls', { clients: [] }));
        f.respond(responses);
        succeeded(
            f.invoke(f.dir, { ...config, client: client.client_id }, { openRequested: true, alreadyFullscreen: true }),
        );
        assert.deepEqual(f.calls().map(command), [
            'api call server.status',
            'client ls',
            'client ls',
            'ls',
            'window ls',
            'do',
        ]);
        assertSelection(f.calls());
    });
});

test('Rex 多个 app client 未指定目标时拒绝选择', () => {
    fixture((f) => {
        seed(f, f.dir);
        f.respond(
            replies({
                sessions: [session],
                windows: [window],
                clients: [client, { ...client, client_id: 'client-2' }],
            }),
        );
        failed(f.invoke(f.dir, config));
        noLayout(f.calls());
        assert.ok(!f.calls().some((call) => command(call) === 'do'));
    });
});

for (const target of ['client-2', 'Work Mac']) {
    test(`Rex 显式 client ${target} 经 client ls 验证并解析完整 app ID`, () => {
        fixture((f) => {
            seed(f, f.dir);
            f.respond(
                replies({
                    sessions: [session],
                    windows: [window],
                    clients: [
                        client,
                        { ...client, client_id: 'client-2', info: { ...client.info, label: 'Work Mac' } },
                    ],
                }),
            );
            succeeded(f.invoke(f.dir, { ...config, client: target }));
            noLayout(f.calls());
            assertSelection(f.calls(), 'client-2');
            assert.deepEqual(f.calls().map(command), ['api call server.status', 'client ls', 'ls', 'window ls', 'do']);
            assert.equal(f.remaining().length, 0);
        });
    });
}

for (const [name, target, clients] of [
    [
        '重名 app label',
        'Work Mac',
        [
            { ...client, client_id: 'client-1', info: { ...client.info, label: 'Work Mac' } },
            { ...client, client_id: 'client-2', info: { ...client.info, label: 'Work Mac' } },
        ],
    ],
    ['不存在的目标', 'missing-app', [client]],
    ['CLI client ID', 'temporary-cli', [{ client_id: 'temporary-cli' }, client]],
    [
        'CLI client label',
        'CLI only',
        [{ client_id: 'cli-1', info: { kind: 'cli', platform: 'macos', label: 'CLI only' } }, client],
    ],
]) {
    test(`Rex 显式目标为${name}时在创建布局前拒绝`, () => {
        fixture((f) => {
            f.respond([serverStatus(), { ...json('client ls', { clients }), repeat: true }]);
            failed(
                f.invoke(f.dir, { ...config, client: target }),
                name === '重名 app label' ? /多个.*客户端/ : /等待指定.*连接超时/,
            );
            const [first, ...polls] = f.calls().map(command);
            assert.equal(first, 'api call server.status');
            assert.ok(polls.length >= 1 && polls.every((action) => action === 'client ls'));
            assert.equal(existsSync(mappingPath(f, f.dir)), false);
            assert.equal(existsSync(`${mappingPath(f, f.dir)}.pending`), false);
        });
    });
}

test('Rex 同名目录映射彼此独立，软链接统一为真实项目目录', () => {
    fixture((f) => {
        const first = join(f.dir, 'one', 'project');
        const second = join(f.dir, 'two', 'project');
        const link = join(f.dir, 'linked-project');
        mkdirSync(first, { recursive: true });
        mkdirSync(second, { recursive: true });
        symlinkSync(first, link);
        f.respond(replies({ create: 'session' }));
        succeeded(f.invoke(first, config));
        const secondPlan = replies({ sessions: [session], create: 'window' });
        secondPlan.find((response) => response.command === 'api call session.new_window').stdout = JSON.stringify({
            window_id: 'window-2',
        });
        f.respond(secondPlan);
        succeeded(f.invoke(second, config));
        assert.notEqual(mappingPath(f, first), mappingPath(f, second));
        assert.ok(existsSync(mappingPath(f, first)));
        assert.ok(existsSync(mappingPath(f, second)));
        assert.equal(JSON.parse(readFileSync(mappingPath(f, second), 'utf8')).rex.windowId, 'window-2');
        assert.equal(JSON.parse(readFileSync(mappingPath(f, first), 'utf8')).rex.windowId, window.window_id);
        const count = f.calls().length;
        f.respond(replies({ sessions: [session], windows: [window] }));
        succeeded(f.invoke(link, config));
        noLayout(f.calls().slice(count));
        assert.equal(mappingPath(f, first), mappingPath(f, link));
        assert.equal(JSON.parse(readFileSync(mappingPath(f, link), 'utf8')).project, realpathSync(first));
    });
});

for (const [count, expectedLayout] of [
    [1, ([left]) => left],
    [3, ([left, topRight, bottomRight]) => split('horizontal', left, split('vertical', topRight, bottomRight))],
    [
        4,
        ([topLeft, topRight, bottomLeft, bottomRight]) =>
            split('vertical', split('horizontal', topLeft, topRight), split('horizontal', bottomLeft, bottomRight)),
    ],
]) {
    test(`Rex 首建 ${count} 个 pane：单请求保留布局、cwd 与命令顺序`, () => {
        fixture((f) => {
            const commands = Array.from({ length: count }, (_, index) => `echo command-${index}`);
            f.respond(replies({ create: 'session' }));
            succeeded(f.invoke(f.dir, { ...config, commands }));
            const calls = f.calls();
            assert.deepEqual(calls.map(command), [
                'api call server.status',
                'client ls',
                'ls',
                'api call session.create',
                'do',
            ]);
            assert.deepEqual(
                request(calls[3]).initial_windows[0].layout,
                expectedLayout(commands.map((cmd) => pane(f.dir, cmd))),
            );
            assert.equal(f.remaining().length, 0);
        });
    });
}

test('Rex 同一个工作区关闭了整个原分组时，重新创建分组及首个项目标签', () => {
    fixture((f) => {
        const file = seed(f, f.dir, { hostId, sessionId: 'closed-session' });
        f.respond(replies({ create: 'session' }));
        const result = f.invoke(f.dir, config);
        succeeded(result);
        assert.match(result.stdout, /^created$/m);
        assert.deepEqual(f.calls().map(command), [
            'api call server.status',
            'client ls',
            'ls',
            'api call session.create',
            'do',
        ]);
        assert.equal(JSON.parse(readFileSync(file, 'utf8')).rex.sessionId, session.session_id);
        assert.equal(existsSync(`${file}.pending`), false);
        assertSelection(f.calls());
    });
});

test('Rex 全局 launch.lock 已占用时拒绝并发且不删除其他调用的锁', () => {
    fixture((f) => {
        const lock = join(f.state, 'alaunch', 'launch.lock');
        mkdirSync(lock, { recursive: true });
        f.respond(replies({ create: 'session' }));
        failed(f.invoke(f.dir, config));
        noLayout(f.calls());
        assert.ok(existsSync(lock));
    });
});
