/**
 * 真实执行两个安装脚本（bash），用假的 pkexec / sudo / dpkg-query / apt-get / setsid 代替系统命令，
 * 检查成败判断、未授权处理、结果文件与重新启动。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { TERMINAL_SCRIPT, SILENT_SCRIPT, paramsFile, messageParams } = require('../src/scripts.js');
const { DEFAULT_MESSAGES } = require('../src/options.js');

function bashAvailable() {
    try {
        execFileSync('bash', ['-c', 'mapfile -t a <<< "x"'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

let dir;
let binDir;

function fakeCommand(name, body) {
    const file = path.join(binDir, name);
    fs.writeFileSync(file, `#!/bin/bash\n${body}\n`);
    fs.chmodSync(file, 0o755);
}

/**
 * pkexec：记录调用，按 FAKE_PKEXEC_CODE 退出；为 0 时把 FAKE_INSTALLED 写进状态文件（模拟装上）。
 * dpkg-query：输出状态文件内容。
 */
function setupFakes() {
    fakeCommand('pkexec', [
        'echo "pkexec $*" >> "$FAKE_DIR/calls"',
        'code="${FAKE_PKEXEC_CODE:-0}"',
        'if [ "$code" = "0" ] && [ -n "$FAKE_INSTALLED" ]; then echo "$FAKE_INSTALLED" > "$FAKE_DIR/state"; fi',
        'echo "fake dpkg output"',
        'exit "$code"',
    ].join('\n'));
    fakeCommand('sudo', [
        'echo "sudo $*" >> "$FAKE_DIR/calls"',
        'if [ "$2" = "-i" ] && [ -n "$FAKE_INSTALLED" ]; then echo "$FAKE_INSTALLED" > "$FAKE_DIR/state"; fi',
        'exit 0',
    ].join('\n'));
    fakeCommand('dpkg-query', 'cat "$FAKE_DIR/state" 2>/dev/null');
    fakeCommand('setsid', 'echo "relaunch $*" >> "$FAKE_DIR/calls"');
    fakeCommand('sleep', 'exit 0');
}

/** 写参数文件后以 `bash 脚本 参数文件` 执行（与生产一致） */
function runScript(content, params, env = {}) {
    const file = path.join(dir, 'script.sh');
    fs.writeFileSync(file, content);
    const paramsPath = path.join(dir, 'params.sh');
    fs.writeFileSync(paramsPath, paramsFile(params));
    const result = spawnSync('bash', [file, paramsPath], {
        input: '\n',
        encoding: 'utf8',
        env: { ...process.env, PATH: `${binDir}${path.delimiter}${process.env.PATH}`, FAKE_DIR: dir, ...env },
    });
    return result;
}

const calls = () => (fs.existsSync(path.join(dir, 'calls')) ? fs.readFileSync(path.join(dir, 'calls'), 'utf8') : '');

/** 重新启动在后台执行（&），脚本退出时可能还没写入记录：最多等 3 秒 */
async function waitForCall(text) {
    for (let i = 0; i < 30; i += 1) {
        if (calls().includes(text)) {
            return true;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    return false;
}

describe.runIf(bashAvailable())('安装脚本（真实执行）', () => {
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deb-installer-run-'));
        binDir = path.join(dir, 'bin');
        fs.mkdirSync(binDir);
        setupFakes();
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const log = () => path.join(dir, 'install.log');
    const msg = messageParams(DEFAULT_MESSAGES);
    const terminal = (elevate, extra = {}) => ({ deb: '/x/a.deb', pkg: 'pkg', ver: '1.0', logfile: log(), elevate, ...msg, ...extra });
    const silent = (resultfile, extra = {}) => ({ deb: '/x/a.deb', pkg: 'pkg', ver: '1.0', logfile: log(), resultfile, ...extra });

    it('终端 + pkexec：装上 → 成功退出，只调用一次 pkexec', () => {
        const r = runScript(TERMINAL_SCRIPT, terminal('pkexec'), { FAKE_INSTALLED: '1.0 install ok installed' });
        expect(r.status).toBe(0);
        expect(r.stdout).toContain(DEFAULT_MESSAGES.success);
        expect(calls().match(/^pkexec/gm)).toHaveLength(1);
        expect(fs.readFileSync(log(), 'utf8')).toContain('fake dpkg output');
    });

    it('终端 + pkexec：返回 126 或 127 → 未授权提示，退出码 2', () => {
        for (const code of ['126', '127']) {
            const r = runScript(TERMINAL_SCRIPT, terminal('pkexec'), { FAKE_PKEXEC_CODE: code });
            expect(r.status).toBe(2);
            expect(r.stdout).toContain(DEFAULT_MESSAGES.unauthorized);
        }
    });

    it('终端 + pkexec：pkexec 返回 0 但没装上（补依赖成功）→ 判为失败', () => {
        const r = runScript(TERMINAL_SCRIPT, terminal('pkexec'), { FAKE_PKEXEC_CODE: '0' });
        expect(r.status).toBe(1);
        expect(r.stdout).toContain(DEFAULT_MESSAGES.failed);
    });

    it('终端 + sudo：dpkg 后核对，未装上再补依赖', () => {
        const r = runScript(TERMINAL_SCRIPT, terminal('sudo'));
        expect(r.status).toBe(1);
        expect(calls()).toContain('sudo dpkg -i /x/a.deb');
        expect(calls()).toContain('sudo apt-get install -f -y');
    });

    it('静默：成功 → 结果文件 success，并以 setsid 重新启动（参数为数组）', async () => {
        const resultFile = path.join(dir, 'result.json');
        runScript(SILENT_SCRIPT, silent(resultFile, { relaunch_command: '/opt/app/run', relaunch_args: ['--a', 'b c'] }), {
            FAKE_INSTALLED: '1.0 install ok installed',
        });
        const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
        expect(result).toMatchObject({ status: 'success', code: 0, packageName: 'pkg', version: '1.0', logFile: log() });
        expect(await waitForCall('relaunch /opt/app/run --a b c')).toBe(true);
    });

    it('静默：126/127 → unauthorized；没装上 → failed；未设置 relaunch 时不重新启动', () => {
        const resultFile = path.join(dir, 'result.json');
        runScript(SILENT_SCRIPT, silent(resultFile), { FAKE_PKEXEC_CODE: '127' });
        expect(JSON.parse(fs.readFileSync(resultFile, 'utf8'))).toMatchObject({ status: 'unauthorized', code: 127 });
        runScript(SILENT_SCRIPT, silent(resultFile));
        expect(JSON.parse(fs.readFileSync(resultFile, 'utf8'))).toMatchObject({ status: 'failed', code: 0 });
        expect(calls()).not.toContain('relaunch');
    });

    it('参数文件：值含单引号、空格、$、反引号、换行时原样传入', () => {
        const deb = path.join(dir, "it's $HOME `x` a.deb");
        const r = runScript(TERMINAL_SCRIPT, terminal('sudo', { deb, msg_failed: "失败'了\n第二行" }));
        expect(calls()).toContain(`sudo dpkg -i ${deb}`);
        expect(r.stdout).toContain("失败'了\n第二行");
    });

    it('终端：安装输出同时写入日志文件', () => {
        runScript(TERMINAL_SCRIPT, terminal('pkexec'), { FAKE_INSTALLED: '1.0 install ok installed' });
        const content = fs.readFileSync(log(), 'utf8');
        expect(content).toContain('fake dpkg output');
        expect(content).toContain('pkexec exit code: 0');
    });

    it('静默：日志路径含引号时结果文件仍是合法 JSON', () => {
        const resultFile = path.join(dir, 'result.json');
        const oddLog = path.join(dir, 'a"b.log');
        runScript(SILENT_SCRIPT, silent(resultFile, { logfile: oddLog }), { FAKE_INSTALLED: '1.0 install ok installed' });
        expect(JSON.parse(fs.readFileSync(resultFile, 'utf8')).logFile).toBe(oddLog);
    });
});
