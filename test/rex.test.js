import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const config = { commands: ["echo 'left'; echo $HOME", 'echo right'] };
const creationGroup = 'alaunch';
const hostId = 'local-rex';
const sessionId = 'session:alaunch';
const windowId = 'window:project';
const terminal = 'com.superlogical.terminal';
const client = {
    client_id: 'client:local',
    info: { kind: 'app', platform: 'macos' },
    principal: { transport: 'unix' },
};

function commandName(args) {
    const [command, ...rest] = args;
    if (command === 'api') return `api ${rest[1]}`;
    if (command === 'do') return `do ${rest[2]}`;
    // block call -s SESSION -b BLOCK METHOD [ARGS]：方法名在 -b 的块 ID 之后。
    if (command === 'block') return `block ${rest[rest.indexOf('-b') + 2]}`;
    if (command === 'client') return `client ${rest[0]}`;
    return command;
}

// CLI 假二进制进真实 PATH；GUI 用替身记录动作，不打开窗口。
function fixture(callback) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "rex launcher ' test-")));
    const project = join(dir, 'my-project');
    const bin = join(dir, 'bin');
    const state = join(dir, 'state');
    const callsPath = join(dir, 'calls.jsonl');
    const windowsPath = join(dir, 'windows.jsonl');
    const responsesPath = join(dir, 'responses.json');
    const identityDir = join(dir, 'Library/Application Support/rex');
    for (const path of [project, bin, identityDir]) mkdirSync(path, { recursive: true });
    writeFileSync(join(identityDir, 'host-id'), `${hostId}\n`);
    writeFileSync(
        join(bin, 'rex'),
        `#!${process.execPath}
const fs = require('node:fs');
const [timeoutFlag, duration, autostart, ...args] = process.argv.slice(2);
const name = (${commandName.toString()})(args);
const context = Object.keys(process.env).filter((key) =>
    ['REX_SESSION', 'REX_WINDOW', 'REX_BLOCK', 'REX_CLIENT', 'REX_SERVER', 'REX_RUNTIME_DIR'].includes(key));
fs.appendFileSync(process.env.REX_TEST_CALLS, JSON.stringify({ name, args, timeoutFlag, duration, autostart, context, cwd: process.cwd() }) + '\\n');
const file = process.env.REX_TEST_RESPONSES;
const remaining = JSON.parse(fs.readFileSync(file, 'utf8'));
const response = remaining.shift();
fs.writeFileSync(file, JSON.stringify(remaining));
if (response?.command !== name) {
    console.error('unexpected Rex request: ' + name + '; expected ' + response?.command);
    process.exit(97);
}
if (response.hang) { setInterval(() => {}, 1000); return; }
if (response.stdout !== undefined) process.stdout.write(response.stdout);
if (response.stderr) process.stderr.write(response.stderr);
process.exit(response.status ?? 0);
`,
        { mode: 0o755 },
    );
    const runner = join(dir, 'invoke.mjs');
    writeFileSync(
        runner,
        `import { launchRex } from ${JSON.stringify(pathToFileURL(resolve('dist/src/rex/launch.js')).href)};
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
const [project, config, options] = JSON.parse(process.env.REX_TEST_INPUT);
const log = process.env.REX_TEST_CALLS;
const count = () => existsSync(log) ? readFileSync(log, 'utf8').trim().split('\\n').length : 0;
function record(event, sessionId) {
    appendFileSync(process.env.REX_TEST_WINDOWS, JSON.stringify({event, sessionId, afterCalls: count()}) + '\\n');
}
const windows = {
    openIfNeeded() {
        record('open');
    },
    showSession(sessionId) {
        record('show', sessionId);
        if (options.failShow) throw new Error('focus denied');
        return options.windowed ? 'windowed' : 'fullscreen';
    },
    waitForFullscreen(sessionId) {
        record('fullscreen', sessionId);
    },
};
try {
    await launchRex(project, config, { windows });
    console.log(JSON.stringify({ok: true}));
} catch (error) {
    console.log(JSON.stringify({ok: false, message: error.message}));
    process.exitCode = 1;
}
`,
    );
    const env = {
        ...process.env,
        HOME: dir,
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        XDG_STATE_HOME: state,
        REX_SESSION: 'inherited-session',
        REX_WINDOW: 'inherited-window',
        REX_BLOCK: 'inherited-pane',
        REX_CLIENT: 'inherited-client',
        REX_SERVER: 'inherited-server',
        REX_RUNTIME_DIR: 'inherited-runtime',
        REX_TEST_CALLS: callsPath,
        REX_TEST_WINDOWS: windowsPath,
        REX_TEST_RESPONSES: responsesPath,
    };
    const readLines = (path) => (existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map(JSON.parse) : []);
    try {
        return callback({
            project,
            state,
            setHost(id) {
                writeFileSync(join(identityDir, 'host-id'), `${id}\n`);
            },
            invoke(responses, { configuration = config, ...options } = {}) {
                rmSync(callsPath, { force: true });
                rmSync(windowsPath, { force: true });
                writeFileSync(responsesPath, JSON.stringify(responses));
                const result = spawnSync(process.execPath, [runner], {
                    env: { ...env, REX_TEST_INPUT: JSON.stringify([project, configuration, options]) },
                    encoding: 'utf8',
                    timeout: 10000,
                    killSignal: 'SIGKILL',
                });
                assert.equal(result.error, undefined, '启动器应在自身超时内退出');
                const output = result.stdout.trim().split('\n');
                assert.ok(output.at(-1), result.stderr);
                return {
                    status: result.status,
                    outcome: JSON.parse(output.pop()),
                    output,
                    calls: readLines(callsPath),
                    windows: readLines(windowsPath),
                    remaining: JSON.parse(readFileSync(responsesPath, 'utf8')),
                };
            },
        });
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

function reply(command, value = {}) {
    return { command, stdout: JSON.stringify(value) };
}

function server(data = {}) {
    return reply('api server.status', { exit_empty: false, host_id: hostId, ...data });
}

function clients(records = [client]) {
    return reply('client ls', { clients: records });
}

function sessions(records = [{ session_id: sessionId, label: creationGroup }]) {
    return reply('ls', { sessions: records });
}

function ready() {
    return [server(), clients(), sessions()];
}

function pane(paneId, attrs = {}) {
    return { block_id: paneId, creator_name: terminal, host_id: hostId, ...attrs };
}

function tab(tabId, focused, blocks) {
    return { window_id: tabId, focused_block_id: focused, layers: [{ kind: 'tiled', blocks }] };
}

function viewIn(groupId, ...windows) {
    return reply('api session.view', { session_id: groupId, windows });
}

function view(...windows) {
    return viewIn(sessionId, ...windows);
}

function at(cwd) {
    return reply('block process', { foreground: { cwd } });
}

// pane 已被 App 接管、App 请求的尺寸已生效，且 zsh 已接管前台。
function settled(columns = 158, rows = 130) {
    return reply('block size', {
        owner: client.client_id,
        columns,
        rows,
        desired: [{ client_id: client.client_id, columns, rows }],
    });
}

function unsettled() {
    return reply('block size', {
        owner: client.client_id,
        columns: 80,
        rows: 24,
        desired: [],
    });
}

function shellAt(cwd) {
    return reply('block process', { foreground: { cwd, name: 'zsh' } });
}

// 一个就绪 pane 的探测序列（size + process），紧跟写命令。
function readyPane(cwd, ...extra) {
    return [settled(), shellAt(cwd), ...extra];
}

function written(command) {
    return { command: 'block write', stdout: JSON.stringify({ bytes_written: Buffer.byteLength(`${command}\n`) }) };
}

const select = reply('do session.select');
const fullscreen = reply('do client.window.fullscreen.toggle');
const focus = reply('api session.focus_block');
const created = reply('api session.new_window', { window_id: windowId });

function createdIn(groupId, ...blockIds) {
    return reply('api session.new_window', { window_id: windowId, block_ids: blockIds });
}

function createdSession(...blockIds) {
    return reply('api session.create', {
        session_id: sessionId,
        initial_windows: [{ window_id: windowId, block_ids: blockIds }],
    });
}

function succeeded(result, expected) {
    assert.equal(result.status, 0, result.outcome.message);
    assert.deepEqual(result.outcome, { ok: true });
    assert.deepEqual(result.output, [expected]);
    assert.deepEqual(result.remaining, []);
}

function failed(result, pattern) {
    assert.equal(result.status, 1);
    assert.equal(result.outcome.ok, false);
    assert.doesNotMatch(result.outcome.message, /unexpected Rex request/);
    assert.match(result.outcome.message, pattern);
    assert.deepEqual(result.remaining, []);
}

function selected(result, { window = windowId, clientId = client.client_id, group = sessionId } = {}) {
    const selections = result.calls.filter(({ name }) => name === select.command);
    assert.equal(selections.length, 1);
    assert.deepEqual(selections[0].args.slice(0, -1), ['do', '-C', clientId, 'session.select', '--args']);
    assert.deepEqual(JSON.parse(selections[0].args.at(-1)), { session_id: group, window_id: window });
}

function paneQueries(result) {
    return result.calls.filter(({ name }) => name === 'block process').map(({ args }) => args[5]);
}

// 复用阶段的目录探测：只算创建调用之前的 block process，就绪探测在创建之后。
function findTabProbes(result) {
    const createAt = result.calls.findIndex(
        ({ name }) => name === 'api session.new_window' || name === 'api session.create',
    );
    return result.calls
        .slice(0, createAt < 0 ? undefined : createAt)
        .filter(({ name }) => name === 'block process')
        .map(({ args }) => args[5]);
}

function focused(result, blockId) {
    const action = result.calls.find(({ name }) => name === focus.command);
    assert.deepEqual(JSON.parse(action.args.at(-1)), { session_id: sessionId, block_id: blockId });
}

const layoutCases = [
    ([a]) => a,
    ([a, b]) => split('horizontal', a, b),
    ([a, b, c]) => split('horizontal', a, split('vertical', b, c)),
    ([a, b, c, d]) => split('vertical', split('horizontal', a, b), split('horizontal', c, d)),
];

function split(direction, before, after) {
    return { split: { direction, before, after, ratio: 0.5 } };
}

function layoutPane(cwd) {
    return {
        block: {
            flavor: `${terminal}.shell`,
            options: { cwd, shell: 'none', command: ['/bin/zsh', '-il'] },
        },
    };
}

for (const [index, layout] of layoutCases.entries()) {
    test(`Rex 首建 ${index + 1} 栏：常驻 zsh 先启动，App 接管后再输入命令`, () => {
        fixture(({ project, state, invoke }) => {
            const commands = Array.from({ length: index + 1 }, (_, n) => `echo 'pane ${n}'; echo $HOME`);
            const paneIds = commands.map((_, n) => `pane:new-${n}`);
            const made = createdSession(...paneIds);
            const result = invoke(
                [
                    server(),
                    clients(),
                    sessions([]),
                    made,
                    select,
                    ...paneIds.flatMap(() => readyPane(project)),
                    ...commands.map((command) => written(command)),
                ],
                { configuration: { ...config, commands } },
            );
            succeeded(result, 'created');
            const creation = result.calls.find(({ name }) => name === made.command);
            const actual = JSON.parse(creation.args.at(-1));
            assert.deepEqual(actual, {
                label: creationGroup,
                initial_windows: [
                    {
                        window_label: basename(project),
                        layout: layout(commands.map(() => layoutPane(project))),
                    },
                ],
            });
            selected(result);
            // 布局不带 initial_input；命令在 select 之后、pane 就绪后才写入。
            const order = result.calls.map(({ name }) => name);
            const selectAt = order.indexOf(select.command);
            const firstWrite = order.indexOf('block write');
            assert.ok(selectAt < firstWrite, '命令应在选中标签之后写入');
            assert.deepEqual(
                result.calls
                    .filter(({ name }) => name === 'block write')
                    .map(({ args }) => JSON.parse(args.at(-1)).data),
                commands.map((command) => `${command}\n`),
            );
            assert.equal(creation.args.length, 4, '布局与命令封装为一个 JSON 参数');
            for (const call of result.calls) {
                assert.equal(call.cwd, project);
                assert.deepEqual(call.context, []);
                assert.equal(call.timeoutFlag, '--timeout');
                assert.match(call.duration, /^\d+ms$/);
                assert.equal(call.autostart, '--autostart=false');
            }
            assert.equal(existsSync(state), false);
        });
    });
}

test('新建 tab 且窗口非全屏时，选中项目后切换一次全屏', () => {
    fixture(({ project, invoke }) => {
        const result = invoke(
            [
                server(),
                clients(),
                sessions([]),
                createdSession('pane:new'),
                select,
                fullscreen,
                ...readyPane(project),
                written(config.commands[0]),
            ],
            { windowed: true, configuration: { commands: [config.commands[0]] } },
        );
        succeeded(result, 'created');
        assert.deepEqual(
            result.windows.map(({ event }) => event),
            ['open', 'show', 'fullscreen'],
        );
        assert.equal(result.calls.filter(({ name }) => name === fullscreen.command).length, 1);
    });
});

test('复用已有 tab 且窗口非全屏时，同样确保进入全屏', () => {
    fixture(({ project, invoke }) => {
        const result = invoke(
            [...ready(), view(tab(windowId, 'pane:a', [pane('pane:a')])), at(project), select, fullscreen],
            { windowed: true },
        );
        succeeded(result, 'reused');
        assert.deepEqual(
            result.windows.map(({ event }) => event),
            ['open', 'show', 'fullscreen'],
        );
        assert.equal(result.calls.filter(({ name }) => name === fullscreen.command).length, 1);
    });
});

test('pane 尺寸没有 desired 时继续等待，不提前写入命令', () => {
    fixture(({ project, invoke }) => {
        const result = invoke(
            [
                server(),
                clients(),
                sessions([]),
                createdSession('pane:new'),
                select,
                unsettled(),
                ...readyPane(project),
                written(config.commands[0]),
            ],
            { configuration: { commands: [config.commands[0]] } },
        );
        succeeded(result, 'created');
        assert.equal(result.calls.filter(({ name }) => name === 'block write').length, 1);
    });
});

test('同级的焦点 pane 优先，即使前面的 tab 另有一栏在项目里', () => {
    fixture(({ project, state, invoke }) => {
        const structure = view(
            tab('window:other', 'pane:other-focus', [pane('pane:other-focus'), pane('pane:other-match')]),
            tab(windowId, 'pane:focus', [pane('pane:first'), pane('pane:focus')]),
        );
        const result = invoke([...ready(), structure, at('/tmp/elsewhere'), at(project), select]);
        succeeded(result, 'reused');
        assert.deepEqual(paneQueries(result), ['pane:other-focus', 'pane:focus']);
        selected(result);
        assert.equal(
            result.calls.some(({ name }) => name === focus.command),
            false,
        );
        assert.equal(existsSync(state), false);
    });
});

test('无焦点时，以布局第一栏为优先 pane 并选中它', () => {
    fixture(({ project, invoke }) => {
        const result = invoke([
            ...ready(),
            view(tab(windowId, undefined, [pane('pane:first'), pane('pane:second')])),
            at(project),
            select,
            focus,
        ]);
        succeeded(result, 'reused');
        assert.deepEqual(paneQueries(result), ['pane:first']);
        selected(result);
        focused(result, 'pane:first');
    });
});

test('优先栏都不匹配时，复用其他 pane 命中的整个 tab 并聚焦该栏', () => {
    fixture(({ project, invoke }) => {
        const result = invoke([
            ...ready(),
            view(
                tab('window:other', 'pane:elsewhere', [pane('pane:elsewhere')]),
                tab(windowId, 'pane:focus', [pane('pane:match'), pane('pane:focus'), pane('pane:third')]),
            ),
            at('/tmp/other'),
            at('/tmp/also-other'),
            at(project),
            select,
            focus,
        ]);
        succeeded(result, 'reused');
        assert.deepEqual(paneQueries(result), ['pane:elsewhere', 'pane:focus', 'pane:match']);
        selected(result);
        focused(result, 'pane:match');
    });
});

for (const tier of ['优先栏', '其他栏']) {
    test(`Rex 多个 tab 的${tier}命中同一目录，不猜也不创建`, () => {
        fixture(({ project, invoke }) => {
            const structure = view(
                tab('window:a', 'pane:a-focus', [pane('pane:a-focus'), pane('pane:a-alt')]),
                tab('window:b', 'pane:b-focus', [pane('pane:b-focus'), pane('pane:b-alt')]),
            );
            const cwdReplies =
                tier === '优先栏' ? [at(project), at(project)] : [at('/tmp/a'), at('/tmp/b'), at(project), at(project)];
            const result = invoke([...ready(), structure, ...cwdReplies]);
            failed(result, /找到多个匹配该项目目录/);
            assert.deepEqual(
                result.windows.map(({ event }) => event),
                ['open'],
            );
        });
    });
}

test('跳过同名远端目录和非终端 pane，仍能在指定分组创建项目 tab', () => {
    fixture(({ project, invoke }) => {
        const result = invoke([
            ...ready(),
            view(
                tab('window:other', 'pane:remote', [
                    pane('pane:remote', { host_id: 'remote' }),
                    pane('pane:files', { creator_name: 'com.superlogical.files' }),
                    pane('pane:local'),
                ]),
            ),
            at('/tmp/elsewhere'),
            createdIn(sessionId, 'pane:new-a', 'pane:new-b'),
            select,
            ...readyPane(project),
            ...readyPane(project),
            ...config.commands.map((command) => written(command)),
        ]);
        succeeded(result, 'created');
        assert.deepEqual(findTabProbes(result), ['pane:local']);
        assert.deepEqual(JSON.parse(result.calls.find(({ name }) => name === created.command).args.at(-1)), {
            session_id: sessionId,
            window_label: basename(project),
            layout: split('horizontal', ...config.commands.map(() => layoutPane(project))),
            focus: false,
        });
        selected(result);
    });
});

test('旧 JSON 和 pending 均不参与查找，关闭后重建，下一次按实时目录复用', () => {
    fixture(({ project, state, invoke }) => {
        const legacy = join(state, 'alaunch', `${encodeURIComponent(project)}.json`);
        mkdirSync(join(state, 'alaunch'), { recursive: true });
        const original = '{old: intentionally unreadable}';
        writeFileSync(legacy, original);
        writeFileSync(`${legacy}.pending`, original);
        succeeded(
            invoke([
                ...ready(),
                view(),
                createdIn(sessionId, 'pane:new-a', 'pane:new-b'),
                select,
                ...readyPane(project),
                ...readyPane(project),
                ...config.commands.map((command) => written(command)),
            ]),
            'created',
        );
        succeeded(
            invoke([...ready(), view(tab(windowId, 'pane:new', [pane('pane:new')])), at(project), select]),
            'reused',
        );
        assert.equal(readFileSync(legacy, 'utf8'), original);
        assert.equal(readFileSync(`${legacy}.pending`, 'utf8'), original);
    });
});

for (const [label, last, pattern] of [
    ['另一分组的视图', reply('api session.view', { session_id: 'session:wrong', windows: [] }), /不同的分组/],
    ['无效的 tab 列表', reply('api session.view', { session_id: sessionId, windows: {} }), /有效列表/],
    ['无效的 pane 列表', view(tab(windowId, undefined, {})), /有效列表/],
]) {
    test(`Rex 查询到${label}时不当作项目不存在`, () => {
        fixture(({ invoke }) => failed(invoke([...ready(), last]), pattern));
    });
}

test('pane 工作目录探测失败时不新建或猜测项目归属', () => {
    fixture(({ invoke }) => {
        const broken = { command: 'block process', status: 1, stderr: 'test unable to inspect pane' };
        const result = invoke([...ready(), view(tab(windowId, 'pane:a', [pane('pane:a')])), broken]);
        failed(result, /test unable to inspect pane/);
    });
});

test('创建超时不重发；下一次由 Rex 的实际目录决定是否复用', () => {
    fixture(({ project, state, invoke }) => {
        failed(invoke([...ready(), view(), { command: created.command, hang: true }]), /Rex 请求超时/);
        const result = invoke([...ready(), view(tab(windowId, 'pane:late', [pane('pane:late')])), at(project), select]);
        succeeded(result, 'reused');
        assert.equal(existsSync(state), false);
    });
});

test('冷启动只等 Rex.app 的 Server，不自动抢启动', () => {
    fixture(({ project, invoke }) => {
        const unattached = {
            command: 'api server.status',
            status: 4,
            stderr: 'Error: no Rex server is running at /tmp/rex.sock, and autostart is disabled',
        };
        const result = invoke([
            unattached,
            server(),
            clients([]),
            clients(),
            sessions(),
            view(tab(windowId, 'pane:a', [pane('pane:a')])),
            at(project),
            select,
        ]);
        succeeded(result, 'reused');
        assert.equal(result.windows[0].afterCalls, 0);
        assert.ok(result.calls.every((call) => call.autostart === '--autostart=false'));
    });
});

for (const [status, pattern] of [
    [server({ exit_empty: true }), /CLI 临时服务/],
    [server({ exit_empty: undefined }), /exit_empty/],
    [server({ host_id: 'other-rex' }), /没有打开 Mac App 的本机工作区/],
    [{ command: 'api server.status', status: 4, stderr: 'permission denied' }, /permission denied/],
]) {
    test(`Rex 不对非预期服务创建项目：${pattern}`, () => {
        fixture(({ invoke }) => failed(invoke([status]), pattern));
    });
}

test('只选择已连接的本机 Rex.app，远端与重连中的客户端不参与匹配', () => {
    fixture(({ project, invoke }) => {
        const result = invoke([
            server(),
            clients([
                { ...client, client_id: 'client:lost', connection_state: 'lost' },
                { ...client, client_id: 'client:remote', principal: { transport: 'tcp' } },
                { client_id: 'client:transient' },
                client,
            ]),
            sessions(),
            view(tab(windowId, 'pane:a', [pane('pane:a')])),
            at(project),
            select,
        ]);
        succeeded(result, 'reused');
        selected(result);
    });
});

test('多个在线 Mac 客户端未指定时停止，指定标签时只操作该客户端', () => {
    fixture(({ project, invoke }) => {
        const other = { ...client, client_id: 'client:other', info: { ...client.info, label: 'Work Mac' } };
        failed(invoke([server(), clients([client, other])]), /多个已连接的 Rex Mac 客户端/);
        const result = invoke(
            [
                server(),
                clients([client, other]),
                sessions(),
                view(tab(windowId, 'pane:a', [pane('pane:a')])),
                at(project),
                select,
            ],
            { configuration: { ...config, client: 'Work Mac' } },
        );
        succeeded(result, 'reused');
        selected(result, { clientId: other.client_id });
    });
});

test('项目 tab 移到别的分组后仍能复用，不改名或搬动已有分组', () => {
    fixture(({ project, invoke }) => {
        const other = 'session:work';
        const result = invoke([
            server(),
            clients(),
            sessions([
                { session_id: sessionId, label: creationGroup },
                { session_id: other, label: 'Work' },
            ]),
            view(tab('window:unrelated', 'pane:unrelated', [pane('pane:unrelated'), pane('pane:alternate')])),
            viewIn(other, tab(windowId, 'pane:project', [pane('pane:project')])),
            at('/tmp/elsewhere'),
            at(project),
            select,
        ]);
        succeeded(result, 'reused');
        selected(result, { group: other });
        assert.deepEqual(paneQueries(result), ['pane:unrelated', 'pane:project']);
        assert.equal(result.windows[1].sessionId, other);
    });
});

test('跨两个 Rex 分组的同级 pane 命中也视为歧义，不新建', () => {
    fixture(({ project, invoke }) => {
        const other = 'session:work';
        const result = invoke([
            server(),
            clients(),
            sessions([
                { session_id: sessionId, label: creationGroup },
                { session_id: other, label: 'Work' },
            ]),
            view(tab('window:a', 'pane:a', [pane('pane:a')])),
            viewIn(other, tab('window:b', 'pane:b', [pane('pane:b')])),
            at(project),
            at(project),
        ]);
        failed(result, /找到多个匹配该项目目录/);
        assert.deepEqual(
            result.windows.map(({ event }) => event),
            ['open'],
        );
    });
});

test('没有项目命中时，不把新标签放进已有的其他分组', () => {
    fixture(({ project, invoke }) => {
        const other = 'session:projects';
        const result = invoke([
            server(),
            clients(),
            sessions([{ session_id: other, label: 'Projects' }]),
            viewIn(other, tab('window:unrelated', 'pane:unrelated', [pane('pane:unrelated')])),
            at('/tmp/elsewhere'),
            createdSession('pane:new-a', 'pane:new-b'),
            select,
            ...readyPane(project),
            ...readyPane(project),
            ...config.commands.map((command) => written(command)),
        ]);
        succeeded(result, 'created');
        const creation = result.calls.find(({ name }) => name === 'api session.create');
        assert.equal(JSON.parse(creation.args.at(-1)).label, creationGroup);
        selected(result);
    });
});

test('默认分组重名不妨碍复用，只在确实要新建时拒绝任意选组', () => {
    fixture(({ project, invoke }) => {
        const other = 'session:other';
        const list = sessions([
            { session_id: sessionId, label: creationGroup },
            { session_id: other, label: creationGroup },
        ]);
        const structure = [server(), clients(), list, view(), viewIn(other, tab(windowId, 'pane:a', [pane('pane:a')]))];
        const existing = invoke([...structure, at(project), select]);
        succeeded(existing, 'reused');
        selected(existing, { group: other });
        failed(invoke([...structure, at('/tmp/elsewhere')]), /多个名为 alaunch 的 Rex 分组/);
    });
});

test('Rex 复用时先显示分组，再选择目标标签，不额外操作窗口', () => {
    fixture(({ project, invoke }) => {
        const result = invoke([...ready(), view(tab(windowId, 'pane:a', [pane('pane:a')])), at(project), select]);
        succeeded(result, 'reused');
        selected(result);
        assert.deepEqual(
            result.windows.map(({ event }) => event),
            ['open', 'show'],
        );
        assert.equal(
            result.windows[1].afterCalls,
            result.calls.findIndex(({ name }) => name === select.command),
        );
    });
});

test('已创建但置前失败，下次复用现有 tab 而非重发初始化', () => {
    fixture(({ project, invoke }) => {
        failed(
            invoke([...ready(), view(), createdIn(sessionId, 'pane:new-a', 'pane:new-b')], { failShow: true }),
            /无法显示目标分组.*focus denied/,
        );
        succeeded(invoke([...ready(), view(tab(windowId, 'pane:a', [pane('pane:a')])), at(project), select]), 'reused');
    });
});
