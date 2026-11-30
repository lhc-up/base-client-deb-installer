import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { TERMINAL_SCRIPT, SILENT_SCRIPT, paramsFile } = require('../src/scripts.js');
const { parseDesktopEntry, splitExec, buildCommand } = require('../src/installer.js');

function bashAvailable() {
    try {
        execFileSync('bash', ['--version'], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

describe('安装脚本', () => {
    it.runIf(bashAvailable())('两个脚本的 bash 语法正确', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'deb-installer-test-'));
        for (const [name, content] of [['t.sh', TERMINAL_SCRIPT], ['s.sh', SILENT_SCRIPT]]) {
            const file = path.join(dir, name);
            fs.writeFileSync(file, content);
            execFileSync('bash', ['-n', file]);
        }
        fs.rmSync(dir, { recursive: true, force: true });
    });

    it('需要 root 的部分合成一次 pkexec，按 dpkg-query 核对，126/127 视为未授权', () => {
        for (const script of [TERMINAL_SCRIPT, SILENT_SCRIPT]) {
            expect(script).toContain(`pkexec /bin/bash -c 'dpkg -i "$1" || apt-get install -f -y' bash "$deb"`);
            expect(script).toContain("dpkg-query -W -f='${Version} ${Status}'");
            expect(script).toMatch(/-eq 126 \] \|\| \[ "\$code" -eq 127/);
            expect(script).toContain("trap '' HUP");
        }
    });

    it('脚本内容固定：不含任何会随调用变化的值', () => {
        expect(TERMINAL_SCRIPT).not.toMatch(/questionaire|\/tmp\//);
        expect(SILENT_SCRIPT).not.toMatch(/questionaire|\/tmp\//);
    });

    it('静默脚本：结果写成 JSON，relaunch 来自参数文件并以 setsid 启动', () => {
        expect(SILENT_SCRIPT).toContain('"status":"%s"');
        expect(SILENT_SCRIPT).toContain('setsid "$relaunch_command" "${relaunch_args[@]}"');
    });

    it('两个脚本都从参数文件读取参数（命令行只有参数文件路径）', () => {
        for (const script of [TERMINAL_SCRIPT, SILENT_SCRIPT]) {
            expect(script.split('\n')[1]).toBe('source "$1"');
        }
    });

    it('参数文件：字符串与数组按 bash 单引号规则转义', () => {
        expect(paramsFile({ a: "it's", b: ['x y', "z'"], c: undefined })).toBe("a='it'\\''s'\nb=('x y' 'z'\\''')\n");
    });
});

describe('.desktop 解析', () => {
    it('只读 [Desktop Entry] 段，同名键取第一个', () => {
        const entry = parseDesktopEntry('[Desktop Entry]\nExec=a %u\nExec=b\n[Desktop Action x]\nExec=c\n');
        expect(entry.Exec).toBe('a %u');
    });

    it('Exec 支持引号与转义；文件占位符换成 deb 路径，其他占位符去掉', () => {
        expect(splitExec('"/opt/my app/run" --flag "a \\"b\\"" %F')).toEqual(['/opt/my app/run', '--flag', 'a "b"', '%F']);
        expect(buildCommand('/usr/bin/kylin-installer %u', '/tmp/a.deb')).toEqual({ program: '/usr/bin/kylin-installer', args: ['/tmp/a.deb'] });
        expect(buildCommand('x --icon %i %c %k %U', '/tmp/a.deb')).toEqual({ program: 'x', args: ['--icon', '/tmp/a.deb'] });
        expect(buildCommand('x', '/tmp/a.deb')).toEqual({ program: 'x', args: ['/tmp/a.deb'] });
    });
});
