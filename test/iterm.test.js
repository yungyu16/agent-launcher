import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../scripts/iterm.js', import.meta.url), 'utf8');
const project = '/tmp/Project';

// 执行真实脚本的编排，但只记录自动化调用，不启动 iTerm2。
function fixture(paths = []) {
    const calls = [];
    function session(id, path) {
        return {
            variable({ named }) {
                assert.equal(named, 'session.path');
                return path;
            },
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
    function tab(id, path) {
        return {
            currentSession: () => session(id, path),
            select: () => calls.push(['select tab', id]),
        };
    }
    function window(id, paths) {
        const initialTab = tab(`${id}:initial`);
        return {
            tabs: () => paths.map((path, index) => tab(`${id}:${index}`, path)),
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
                    return paths.map((tabs, index) => window(index, tabs));
                },
                createWindowWithDefaultProfile(...args) {
                    calls.push(['create window', ...args]);
                    return window(0, []);
                },
            };
        },
        delay: (seconds) => calls.push(['delay', seconds]),
    });
    return { calls, run };
}

test('精确查找所有窗口的当前 session.path，复用时只选中窗口和标签', () => {
    const { calls, run } = fixture([['/tmp/project', project + '/'], ['/tmp/other', project], [project]]);
    assert.equal(run([project, 'one']), 'reused');
    assert.deepEqual(calls, [['activate'], ['windows'], ['select window', 1], ['select tab', '1:1'], ['activate']]);
});

test('已有窗口无匹配项目时，在第一个窗口创建默认 Profile 标签', () => {
    const { calls, run } = fixture([['/tmp/other'], []]);
    assert.equal(run([project, 'one']), 'created');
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
        assert.equal(run([path, ...commands]), 'created');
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
    assert.throws(() => run([project]), /需要 1～4 个面板命令/);
    assert.throws(() => run([project, ...Array(5).fill('zsh')]), /需要 1～4 个面板命令/);
    assert.deepEqual(calls, []);
});
