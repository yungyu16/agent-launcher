import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { rexGuiEnvironment } from '../dist/src/rex/window.js';

const script = readFileSync(new URL('../scripts/rex.js', import.meta.url), 'utf8');
const bundleId = 'com.superlogical.rex';
const target = 'session:target';
const makeSession = (host, id, remote = false) => ({ id: () => `${host}/${id}`, remote: () => remote });

function windowFixture({ sessions = [], current = () => null } = {}) {
    const actions = [];
    let time = 0;
    const app = {
        sessions: () => sessions,
        currentSession: () => current(time),
        show: (session) => actions.push(['show', session]),
        activate: () => actions.push(['activate']),
    };
    const bounds = { X: 20, Y: 50, Width: 900, Height: 700 };
    const run = runInNewContext(`${script}\nrun`, {
        Application(id) {
            assert.equal(id, bundleId);
            return app;
        },
        ObjC: {
            import() {},
            unwrap: (value) => value,
            deepUnwrap: (value) => value,
            castRefToObject: (value) => value,
        },
        $: {
            NSWorkspace: { sharedWorkspace: { frontmostApplication: { bundleIdentifier: bundleId } } },
            NSScreen: {
                screens: {
                    count: 1,
                    objectAtIndex: () => ({ deviceDescription: { objectForKey: () => ({ unsignedIntValue: 1 }) } }),
                },
            },
            CGDisplayBounds: () => ({ origin: { x: 20, y: 50 }, size: { width: 900, height: 700 } }),
            NSRunningApplication: {
                runningApplicationsWithBundleIdentifier: () => ({
                    count: 1,
                    objectAtIndex: () => ({ processIdentifier: 23 }),
                }),
            },
            CGWindowListCopyWindowInfo: () => [
                { kCGWindowOwnerPID: 23, kCGWindowBounds: bounds, kCGWindowLayer: 0, kCGWindowIsOnscreen: true },
            ],
            NSRunLoop: { currentRunLoop: { runUntilDate: () => (time += 1000) } },
            NSDate: { dateWithTimeIntervalSinceNow: () => 0 },
        },
        Date: { now: () => time },
    });
    return { run, actions, time: () => time };
}

test('Rex GUI 启动不继承终端的 Rex/XDG 覆盖，原环境不变', () => {
    const terminal = Object.freeze({
        HOME: '/home/user',
        PATH: '/usr/bin:/bin',
        XDG_CONFIG_HOME: '/tmp/cli-config',
        XDG_DATA_HOME: '/tmp/cli-data',
        XDG_RUNTIME_DIR: '/tmp/cli-runtime',
        XDG_STATE_HOME: '/tmp/cli-state',
        REX_BLOCK: 'block:origin',
        REX_SERVER: 'unix:///tmp/other.sock',
        REX_CONFIG: '/tmp/other.lua',
    });
    assert.deepEqual(rexGuiEnvironment(terminal), { HOME: '/home/user', PATH: '/usr/bin:/bin' });
    assert.equal(terminal.XDG_STATE_HOME, '/tmp/cli-state');
    assert.equal(terminal.REX_SERVER, 'unix:///tmp/other.sock');
});

test('Rex JXA 用本机 session 对象显示目标分组，不接受同 ID 的远端分组', () => {
    const local = makeSession('local-host', target);
    const { run, actions } = windowFixture({ sessions: [makeSession('remote-host', target, true), local] });
    run(['show-session', target]);
    assert.deepEqual(actions, [['show', local], ['activate']]);
});

test('Rex JXA 不把其他前台分组的窗口当作目标', () => {
    const other = makeSession('local-host', 'session:other');
    const local = makeSession('local-host', target);
    const { run, time } = windowFixture({ current: (now) => (now === 0 ? other : local) });
    assert.doesNotThrow(() => run(['wait-front', target]));
    assert.equal(time(), 1000);
    assert.throws(() => run(['wait-front', 'session:missing']), /目标分组未在前台显示/);
});
