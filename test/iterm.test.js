import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../scripts/iterm.js', import.meta.url), 'utf8');
const project = '/tmp/Project';

// 执行真实脚本的编排，但只记录自动化调用，不启动 iTerm2。
function fixture(windows = []) {
    const calls = [];
    const pathReads = [];
    function session(id, path) {
        return {
            id: () => id,
            variable({ named }) {
                assert.equal(named, 'session.path');
                pathReads.push(id);
                return path;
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
    function tab(id, { panes = [undefined], focused = 0, focusError } = {}) {
        // 模拟两条 JXA 查询返回不同的对象引用，但同一 pane 的 id() 不变。
        const pane = (index) => session(index === 0 ? id : `${id}/${index}`, panes[index]);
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
            tabs: () => tabs.map((options, index) => tab(`${id}:${index}`, options)),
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
                    return window(0, []);
                },
                createWindowWithProfile(name) {
                    calls.push(['create window with profile', name]);
                    return window(0, []);
                },
            };
        },
        delay: (seconds) => calls.push(['delay', seconds]),
    });
    return { calls, pathReads, run };
}

test('跨窗口精确匹配优先 pane，复用时不重复选择已聚焦 pane', () => {
    const { calls, pathReads, run } = fixture([
        [{ panes: ['/tmp/project'] }, { panes: [project + '/', project] }],
        [{ panes: ['/tmp/other'] }, { panes: ['/tmp/other', project], focused: 1 }],
    ]);
    assert.equal(run([project, 'Full Screen', 'one']), 'reused');
    assert.deepEqual(pathReads, ['0:0', '0:1', '1:0', '1:1/1']);
    assert.deepEqual(calls, [['activate'], ['windows'], ['select window', 1], ['select tab', '1:1'], ['activate']]);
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
        [{ panes: ['/tmp/other', '/tmp/focused', project, project], focused: 1 }],
        [{ panes: ['/tmp/other', project + '/'] }],
    ]);
    assert.equal(run([project, '', 'one']), 'reused');
    assert.deepEqual(pathReads, ['0:0/1', '1:0', '0:0', '0:0/2', '1:0/1']);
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
        const { calls, run } = fixture([[{ panes }], [{ panes }]]);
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

test('已有窗口无匹配项目时，在第一个窗口创建默认 Profile 标签', () => {
    const { calls, run } = fixture([[{ panes: ['/tmp/other'] }], []]);
    assert.equal(run([project, 'Full Screen', 'one']), 'created');
    assert.deepEqual(calls, [
        ['activate'],
        ['windows'],
        ['create tab', 0],
        ['write', '0:new', `cd '${project}' && clear`],
        ['delay', 0.3],
        ['write', '0:new', 'one'],
        ['select window', 0],
        ['select tab', '0:new'],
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
        const { calls, run } = fixture();
        const path = '/tmp/带 空格\'"$x`x`*\\;';
        const commands = panels.map((_, index) => `echo '${index}'; printf "$HOME"`);
        assert.equal(run([path, '', ...commands]), 'created');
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
