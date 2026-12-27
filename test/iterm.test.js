import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../scripts/iterm.js', import.meta.url), 'utf8');
const project = '/tmp/Project';

// 执行真实脚本的编排，但只记录自动化调用，不启动 iTerm2。
function fixture(windows = [], hotkeys = []) {
    const calls = [];
    const pathReads = [];
    const marks = [];
    function session(id, path, owner) {
        return {
            id: () => id,
            variable({ named }) {
                if (named === 'user.alaunchWindowId') return owner;
                assert.equal(named, 'session.path');
                pathReads.push(id);
                return path;
            },
            setVariable({ named, to }) {
                assert.equal(named, 'user.alaunchWindowId');
                marks.push([id, to]);
            },
            select: () => calls.push(['select pane', id]),
            splitHorizontallyWithDefaultProfile(...args) {
                calls.push(['split horizontally', id, ...args]);
                return session(`${id}/bottom`);
            },
            splitVerticallyWithDefaultProfile(...args) {
                calls.push(['split vertically', id, ...args]);
                return session(`${id}/right`);
            },
            write({ text }) {
                calls.push(['write', id, text]);
            },
        };
    }
    function tab(id, { panes = [undefined], owners, focused = 0, focusError } = {}) {
        // 模拟两条 JXA 查询返回不同的对象引用，但同一 pane 的 id() 不变。
        const pane = (index) =>
            session(index === 0 ? id : `${id}/${index}`, panes[index], owners ? owners[index] : id.split(':')[0]);
        return {
            currentSession() {
                if (focusError) throw focusError;
                return focused === null ? null : pane(focused);
            },
            sessions: () => panes.map((_, index) => pane(index)),
            select: () => calls.push(['select tab', id]),
        };
    }
    function window(id, tabs) {
        const initialTab = tab(`${id}:initial`);
        return {
            id: () => id,
            isHotkeyWindow: () => hotkeys.includes(id),
            tabs: () => {
                assert.ok(!hotkeys.includes(id), '不读取热键窗口的标签');
                return tabs?.map((options, index) => tab(`${id}:${index}`, options));
            },
            currentTab: () => initialTab,
            createTabWithDefaultProfile(...args) {
                calls.push(['create tab', id, ...args]);
                return tab(`${id}:new`);
            },
            select: () => calls.push(['select window', id]),
        };
    }
    const run = runInNewContext(`${script}\nrun`, {
        Application(bundleId) {
            assert.equal(bundleId, 'com.googlecode.iterm2');
            return {
                activate: () => calls.push(['activate']),
                windows: () => {
                    calls.push(['windows']);
                    return windows.map((tabs, index) => window(index, tabs));
                },
                createWindowWithDefaultProfile(...args) {
                    calls.push(['create window', ...args]);
                    return window(windows.length, []);
                },
                createWindowWithProfile(name) {
                    calls.push(['create window with profile', name]);
                    return window(windows.length, []);
                },
            };
        },
        delay: (seconds) => calls.push(['delay', seconds]),
    });
    return { calls, pathReads, marks, run };
}

test('只在托管窗口匹配，手动窗口同目录不参与，标记可在非首个标签的非焦点 pane 上', () => {
    const { calls, pathReads, run } = fixture([
        [{ panes: [project], owners: [] }],
        [
            { panes: ['/tmp/other'], owners: [] },
            { panes: ['/tmp/other', project], owners: ['1'], focused: 1 },
        ],
    ]);
    assert.equal(run([project, 'Full Screen', 'one']), 'reused');
    assert.deepEqual(pathReads, ['1:0', '1:1/1']);
    assert.deepEqual(calls, [['activate'], ['windows'], ['select window', 1], ['select tab', '1:1'], ['activate']]);
});

test('只剩热键窗口、手动窗口和拖出的 pane 时，创建一个独立窗口', () => {
    const { calls, pathReads, marks, run } = fixture(
        [[{ panes: [project] }], [{ panes: [project], owners: [] }], [{ panes: [project], owners: ['99'] }]],
        [0],
    );
    assert.equal(run([project, 'Full Screen', 'one']), 'created');
    assert.deepEqual(pathReads, []);
    assert.deepEqual(calls[2], ['create window with profile', 'Full Screen']);
    assert.deepEqual(marks, [['3:initial', '3']]);
});

test('忽略标签列表已消失的关闭中窗口', () => {
    const { calls, run } = fixture([null, [{ panes: [project] }]]);
    assert.equal(run([project, '', 'one']), 'reused');
    assert.deepEqual(calls[2], ['select window', 1]);
});

test('多个有效托管窗口时拒绝猜测和新建', () => {
    const { calls, run } = fixture([[{}], [{}]]);
    assert.throws(() => run([project, '', 'one']), /多个 alaunch 托管/);
    assert.deepEqual(calls, [['activate'], ['windows']]);
});

for (const [description, focusError] of [
    ['返回空值', undefined],
    ['无法取得对象', Object.assign(new Error("Can't get object."), { errorNumber: -1728 })],
]) {
    test(`读取焦点${description}时，把布局第一栏作为优先 pane`, () => {
        const { calls, pathReads, run } = fixture([
            [{ panes: [project, '/tmp/other'], focused: null, focusError }, { panes: ['/tmp/other', project] }],
        ]);
        assert.equal(run([project, '', 'one']), 'reused');
        assert.deepEqual(pathReads, ['0:0', '0:1']);
        assert.deepEqual(calls, [
            ['activate'],
            ['windows'],
            ['select window', 0],
            ['select tab', '0:0'],
            ['select pane', '0:0'],
            ['activate'],
        ]);
    });
}

test('优先 pane 未命中才查其余 pane，同一标签只选第一个命中', () => {
    const { calls, pathReads, run } = fixture([
        [
            { panes: ['/tmp/other', '/tmp/focused', project, project], focused: 1 },
            { panes: ['/tmp/other', project + '/'] },
        ],
    ]);
    assert.equal(run([project, '', 'one']), 'reused');
    assert.deepEqual(pathReads, ['0:0/1', '0:1', '0:0', '0:0/2', '0:1/1']);
    assert.deepEqual(calls, [
        ['activate'],
        ['windows'],
        ['select window', 0],
        ['select tab', '0:0'],
        ['select pane', '0:0/2'],
        ['activate'],
    ]);
});

for (const [tier, panes] of [
    ['优先 pane', [project, '/tmp/other']],
    ['其余 pane', ['/tmp/other', project]],
]) {
    test(`${tier} 在不同标签同级命中时报错，不选择也不创建标签`, () => {
        const { calls, run } = fixture([[{ panes }, { panes }]]);
        assert.throws(() => run([project, '', 'one']), { message: `项目目录匹配多个 iTerm2 标签：${project}` });
        assert.deepEqual(calls, [['activate'], ['windows']]);
    });
}

test('读取焦点遇到其他自动化错误直接报错', () => {
    const focusError = Object.assign(new Error('Not authorized'), { errorNumber: -1743 });
    const { calls, run } = fixture([[{ panes: [project], focusError }]]);
    assert.throws(
        () => run([project, '', 'one']),
        (error) => error === focusError,
    );
    assert.deepEqual(calls, [['activate'], ['windows']]);
});

test('项目未命中时只在托管窗口创建默认 Profile 标签，标记新 pane', () => {
    const { calls, marks, run } = fixture([[{ panes: [project], owners: [] }], [{ panes: ['/tmp/other'] }]]);
    assert.equal(run([project, 'Full Screen', 'one']), 'created');
    assert.deepEqual(marks, [['1:new', '1']]);
    assert.deepEqual(calls, [
        ['activate'],
        ['windows'],
        ['create tab', 1],
        ['write', '1:new', `cd '${project}' && clear`],
        ['delay', 0.3],
        ['write', '1:new', 'one'],
        ['select window', 1],
        ['select tab', '1:new'],
        ['activate'],
    ]);
});

test('指定窗口 Profile 时仅用它创建首窗，分屏仍用默认 Profile', () => {
    const { calls, run } = fixture();
    assert.equal(run([project, 'Full Screen', 'one', 'two']), 'created');
    assert.deepEqual(calls.slice(2, 4), [
        ['create window with profile', 'Full Screen'],
        ['split vertically', '0:initial'],
    ]);
    assert.deepEqual(
        calls.filter(([action]) => action === 'write').map((call) => call[2]),
        [`cd '${project}' && clear`, 'one', `cd '${project}' && clear`, 'two'],
    );
});

const layouts = [
    { splits: [], panels: ['0:initial'] },
    { splits: [['split vertically', '0:initial']], panels: ['0:initial', '0:initial/right'] },
    {
        splits: [
            ['split vertically', '0:initial'],
            ['split horizontally', '0:initial/right'],
        ],
        panels: ['0:initial', '0:initial/right', '0:initial/right/bottom'],
    },
    {
        splits: [
            ['split horizontally', '0:initial'],
            ['split vertically', '0:initial'],
            ['split vertically', '0:initial/bottom'],
        ],
        panels: ['0:initial', '0:initial/right', '0:initial/bottom', '0:initial/bottom/right'],
    },
];

for (const { splits, panels } of layouts) {
    test(`没有窗口时使用随默认 Profile 窗口创建的标签：${panels.length} 个面板`, () => {
        const { calls, marks, run } = fixture();
        const path = '/tmp/带 空格\'"$x`x`*\\;';
        const commands = panels.map((_, index) => `echo '${index}'; printf "$HOME"`);
        assert.equal(run([path, '', ...commands]), 'created');
        assert.deepEqual(
            marks,
            panels.map((id) => [id, '0']),
        );
        assert.deepEqual(calls, [
            ['activate'],
            ['windows'],
            ['create window'],
            ...splits,
            ...panels.flatMap((id, index) => [
                ['write', id, `cd '/tmp/带 空格'\\''"$x\`x\`*\\;' && clear`],
                ['delay', 0.3],
                ['write', id, commands[index]],
            ]),
            ['select window', 0],
            ['select tab', '0:initial'],
            ['activate'],
        ]);
    });
}

test('面板数量不合法时在激活 iTerm2 前报错', () => {
    const { calls, run } = fixture();
    assert.throws(() => run([project, '']), /需要 1～4 个面板命令/);
    assert.throws(() => run([project, '', ...Array(5).fill('zsh')]), /需要 1～4 个面板命令/);
    assert.deepEqual(calls, []);
});
