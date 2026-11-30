import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const api = require('../src/index.js');
const { createFakeSystem, DEB, debInfo } = require('./helpers.js');

const KYLIN_DESKTOP = '[Desktop Entry]\nName=kylin-installer\nExec=/usr/bin/kylin-installer %u\nCategories=PackageManager;\n';
const DEEPIN_DESKTOP = '[Desktop Entry]\nName=Package Installer\nExec=deepin-deb-installer %F\n';
const LOONG_DESKTOP = '[Desktop Entry]\nName=AppInstaller\nExec=/opt/apps/appinstaller/apps/AppInstall %U\n';
const ARCHIVE_DESKTOP = '[Desktop Entry]\nName=Engrampa\nExec=engrampa %U\n';

function kylinSystem(extra = {}) {
    return createFakeSystem({
        files: { [DEB]: 'deb', '/usr/share/applications/kylin-installer.desktop': KYLIN_DESKTOP, ...extra.files },
        executables: ['/usr/bin/dpkg-deb', '/usr/bin/xdg-mime', '/usr/bin/kylin-installer', '/usr/bin/pkexec',
            '/usr/bin/x-terminal-emulator', '/usr/bin/bash', ...(extra.executables || [])],
        links: { '/usr/bin/x-terminal-emulator': '/usr/bin/mate-terminal.wrapper', ...extra.links },
        runResults: { ...debInfo(), 'xdg-mime query default': { stdout: 'kylin-installer.desktop\n' }, ...extra.runResults },
        launchResults: extra.launchResults,
        platform: extra.platform,
        symlinkError: extra.symlinkError,
    });
}

let fake;
function use(system) {
    fake = system;
    api.__setSystem(system);
}

afterAll(() => api.__setSystem(null));

describe('参数与安装包校验', () => {
    it('非 Linux 直接返回 not-linux', async () => {
        use(kylinSystem({ platform: 'win32' }));
        expect(await api.installDeb({ debPath: DEB })).toMatchObject({ started: false, reason: 'not-linux', attempts: [] });
    });

    it('debPath 不是绝对路径或不是 .deb：invalid-deb-path', async () => {
        use(kylinSystem());
        expect(await api.openInstaller({ debPath: 'a.deb' })).toMatchObject({ reason: 'invalid-deb-path' });
        expect(await api.openInstaller({ debPath: '/tmp/a.exe' })).toMatchObject({ reason: 'invalid-deb-path' });
        expect(await api.openInstaller({ debPath: '/tmp/missing.deb' })).toMatchObject({ reason: 'invalid-deb-path' });
    });

    it('读不出包信息：invalid-deb，不交出安装', async () => {
        use(kylinSystem({ runResults: { 'dpkg-deb -f': { code: 2, stdout: '', stderr: 'not a debian format archive' } } }));
        const result = await api.installDeb({ debPath: DEB });
        expect(result).toMatchObject({ started: false, reason: 'invalid-deb' });
        expect(fake.calls.launch).toHaveLength(0);
    });

    it('包名或版本与期望值不一致：package-mismatch', async () => {
        use(kylinSystem());
        expect(await api.installDeb({ debPath: DEB, packageName: 'other' })).toMatchObject({ reason: 'package-mismatch' });
        expect(await api.installDeb({ debPath: DEB, version: '9.9.9' })).toMatchObject({ reason: 'package-mismatch' });
        expect(fake.calls.launch).toHaveLength(0);
    });

    it('timeout 默认 5000，可配置', async () => {
        use(kylinSystem());
        await api.openInstaller({ debPath: DEB });
        await api.openInstaller({ debPath: DEB, timeout: 12000 });
        expect(fake.calls.launch.map(call => call.options.timeout)).toEqual([5000, 12000]);
    });
});

describe('openInstaller', () => {
    beforeEach(() => use(kylinSystem()));

    it('用默认打开方式（在名单里）：程序与参数来自 .desktop 的 Exec', async () => {
        const result = await api.openInstaller({ debPath: DEB });
        expect(result).toEqual({ started: true, method: 'installer', program: '/usr/bin/kylin-installer', packageName: 'questionaire', version: '2.8.0' });
        expect(fake.calls.launch[0]).toMatchObject({ file: '/usr/bin/kylin-installer', args: [DEB] });
    });

    it('默认打开方式不在名单里（归档管理器）：不用，改按名单找', async () => {
        use(createFakeSystem({
            files: { [DEB]: 'deb', '/usr/share/applications/engrampa.desktop': ARCHIVE_DESKTOP, '/usr/share/applications/deepin-deb-installer.desktop': DEEPIN_DESKTOP },
            executables: ['/usr/bin/dpkg-deb', '/usr/bin/xdg-mime', '/usr/bin/engrampa', '/usr/bin/deepin-deb-installer'],
            runResults: { ...debInfo(), 'xdg-mime query default': { stdout: 'engrampa.desktop\n' } },
        }));
        const result = await api.openInstaller({ debPath: DEB });
        expect(result).toMatchObject({ started: true, program: '/usr/bin/deepin-deb-installer' });
        expect(fake.calls.launch[0].args).toEqual([DEB]);
    });

    it('龙芯的 app-installer.desktop 默认停用：即使是默认打开方式也跳过', async () => {
        use(createFakeSystem({
            files: { [DEB]: 'deb', '/usr/share/applications/app-installer.desktop': LOONG_DESKTOP },
            executables: ['/usr/bin/dpkg-deb', '/usr/bin/xdg-mime', '/opt/apps/appinstaller/apps/AppInstall'],
            runResults: { ...debInfo(), 'xdg-mime query default': { stdout: 'app-installer.desktop\n' } },
        }));
        expect(await api.openInstaller({ debPath: DEB })).toEqual({ started: false, reason: 'no-installer' });
        const enabled = await api.openInstaller({ debPath: DEB, installers: [{ id: 'app-installer.desktop', disabled: false }] });
        expect(enabled).toMatchObject({ started: true, program: '/opt/apps/appinstaller/apps/AppInstall' });
    });

    it('优先用户目录里的菜单入口（XDG 顺序）', async () => {
        use(kylinSystem({
            files: { '/home/user/.local/share/applications/kylin-installer.desktop': '[Desktop Entry]\nExec=/opt/my/installer --x %u\n' },
            executables: ['/opt/my/installer'],
        }));
        const result = await api.openInstaller({ debPath: DEB });
        expect(result.program).toBe('/opt/my/installer');
        expect(fake.calls.launch[0].args).toEqual(['--x', DEB]);
    });

    it('TryExec 不存在或程序不可用：跳过该入口', async () => {
        use(createFakeSystem({
            files: { [DEB]: 'deb', '/usr/share/applications/kylin-installer.desktop': '[Desktop Entry]\nTryExec=nope\nExec=/usr/bin/kylin-installer %u\n' },
            executables: ['/usr/bin/dpkg-deb', '/usr/bin/kylin-installer'],
            runResults: debInfo(),
        }));
        expect(await api.openInstaller({ debPath: DEB })).toMatchObject({ reason: 'no-installer' });
    });

    it('启动失败：launch-failed', async () => {
        use(kylinSystem({ launchResults: [{ ok: false, code: 1 }] }));
        expect(await api.openInstaller({ debPath: DEB })).toMatchObject({ started: false, reason: 'launch-failed' });
    });
});

describe('installInTerminal', () => {
    it('x-terminal-emulator 指向 mate-terminal.wrapper：-T 标题 -e bash 脚本 参数…（pkexec）', async () => {
        use(kylinSystem());
        const result = await api.installInTerminal({ debPath: DEB });
        expect(result).toMatchObject({ started: true, method: 'terminal', program: '/usr/bin/x-terminal-emulator' });
        const [call] = fake.calls.launch;
        expect(call.args.slice(0, 4)).toEqual(['-T', '安装更新', '-e', 'bash']);
        expect(call.args.slice(4)).toEqual(['/tmp/bc-deb-installer-1/install-terminal.sh', '/tmp/bc-deb-installer-1/params.sh']);
        expect(fake.store[call.args[4]]).toContain('pkexec /bin/bash -c');
        const params = fake.store['/tmp/bc-deb-installer-1/params.sh'];
        expect(params).toContain("deb='/tmp/bc-deb-installer-1/package.deb'");
        expect(params).toContain("pkg='questionaire'");
        expect(params).toContain("ver='2.8.0'");
        expect(params).toContain(`logfile='${result.logFile}'`);
        expect(params).toContain("elevate='pkexec'");
        expect(params).toContain("msg_failed='安装失败，请根据以上信息分析原因。'");
        expect(fake.calls.symlink).toEqual([[DEB, '/tmp/bc-deb-installer-1/package.deb']]);
    });

    it('命令行里不出现包名与调用方给的路径（安装前脚本 pkill -f <包名> 不会结束安装脚本）', async () => {
        use(kylinSystem({ files: { '/home/user/.config/questionaire/installer.deb': 'deb' } }));
        await api.installInTerminal({ debPath: '/home/user/.config/questionaire/installer.deb', logFile: '/home/user/.config/questionaire/install.log' });
        const commandLine = fake.calls.launch[0].args.join(' ');
        expect(commandLine).not.toContain('questionaire');
        expect(commandLine).not.toContain('/home/user');
    });

    it('指向 deepin 的 default-terminal：只用 -e，不带标题', async () => {
        use(kylinSystem({ links: { '/usr/bin/x-terminal-emulator': '/usr/lib/deepin-daemon/default-terminal' } }));
        await api.installInTerminal({ debPath: DEB });
        expect(fake.calls.launch[0].args.slice(0, 2)).toEqual(['-e', 'bash']);
    });

    it('带标题失败：去掉标题重试', async () => {
        use(kylinSystem({ launchResults: [{ ok: false, code: 1 }, { ok: true, code: 0 }] }));
        const result = await api.installInTerminal({ debPath: DEB });
        expect(result.started).toBe(true);
        expect(fake.calls.launch[1].args.slice(0, 2)).toEqual(['-e', 'bash']);
    });

    it('第一个终端启动失败：试下一个；全部失败：launch-failed', async () => {
        use(kylinSystem({ executables: ['/usr/bin/xterm'], launchResults: [{ ok: false, code: 1 }, { ok: false, code: 1 }, { ok: true }] }));
        expect(await api.installInTerminal({ debPath: DEB })).toMatchObject({ started: true, program: '/usr/bin/xterm' });
        use(kylinSystem({ launchResults: [{ ok: false, code: 1 }, { ok: false, code: 1 }] }));
        expect(await api.installInTerminal({ debPath: DEB })).toMatchObject({ started: false, reason: 'launch-failed' });
    });

    it('没有终端：no-terminal', async () => {
        use(createFakeSystem({ files: { [DEB]: 'deb' }, executables: ['/usr/bin/dpkg-deb', '/usr/bin/pkexec'], runResults: debInfo() }));
        expect(await api.installInTerminal({ debPath: DEB })).toMatchObject({ reason: 'no-terminal' });
    });

    it('没有 pkexec：默认退回 sudo；allowSudo:false 时 no-pkexec', async () => {
        const noPkexec = () => createFakeSystem({
            files: { [DEB]: 'deb' },
            executables: ['/usr/bin/dpkg-deb', '/usr/bin/sudo', '/usr/bin/xterm'],
            runResults: debInfo(),
        });
        use(noPkexec());
        await api.installInTerminal({ debPath: DEB });
        expect(fake.store['/tmp/bc-deb-installer-1/params.sh']).toContain("elevate='sudo'");
        use(noPkexec());
        expect(await api.installInTerminal({ debPath: DEB, allowSudo: false })).toMatchObject({ reason: 'no-pkexec' });
    });

    it('title、messages、terminals 可覆盖', async () => {
        use(kylinSystem({ executables: ['/usr/bin/myterm'] }));
        await api.installInTerminal({
            debPath: DEB,
            title: '更新',
            messages: { failed: '失败了' },
            terminals: [{ name: 'x-terminal-emulator', args: { title: ['--t', '{title}'], exec: ['--run'] } }],
        });
        const [call] = fake.calls.launch;
        expect(call.args.slice(0, 4)).toEqual(['--t', '更新', '--run', 'bash']);
        const params = fake.store['/tmp/bc-deb-installer-1/params.sh'];
        expect(params).toContain("msg_failed='失败了'");
        expect(params).toContain("msg_success='安装完成，3 秒后关闭'");
    });
});

describe('installSilently', () => {
    it('后台执行 bash 脚本；参数（含 relaunch）写在参数文件里，命令行里只有脚本与参数文件', async () => {
        use(kylinSystem());
        const result = await api.installSilently({
            debPath: DEB,
            relaunch: { command: '/usr/bin/questionaire', args: ['--from-update', 'x'] },
        });
        expect(result).toMatchObject({ started: true, method: 'silent', program: 'pkexec' });
        const [call] = fake.calls.launch;
        expect(call.file).toBe('bash');
        expect(call.args).toEqual(['/tmp/bc-deb-installer-1/install-silent.sh', '/tmp/bc-deb-installer-1/params.sh']);
        const params = fake.store['/tmp/bc-deb-installer-1/params.sh'];
        expect(params).toContain("deb='/tmp/bc-deb-installer-1/package.deb'");
        expect(params).toContain("pkg='questionaire'");
        expect(params).toContain(`resultfile='${result.resultFile}'`);
        expect(params).toContain("relaunch_command='/usr/bin/questionaire'");
        expect(params).toContain("relaunch_args=('--from-update' 'x')");
    });

    it('命令行里不出现包名与调用方给的路径（2026-11 实测：带包名时安装成功但结果文件没写、客户端没有重新启动）', async () => {
        use(kylinSystem({ files: { '/home/user/.config/questionaire/installer.deb': 'deb' } }));
        await api.installSilently({
            debPath: '/home/user/.config/questionaire/installer.deb',
            resultFile: '/home/user/.config/questionaire/UserData/Packages/.install-result.json',
            relaunch: { command: '/usr/bin/questionaire' },
        });
        const commandLine = fake.calls.launch[0].args.join(' ');
        expect(commandLine).not.toContain('questionaire');
        expect(commandLine).not.toContain('/home/user');
    });

    it('建不了安装包链接：使用原路径并记警告', async () => {
        use(kylinSystem({ symlinkError: 'EPERM' }));
        const result = await api.installSilently({ debPath: DEB });
        expect(result.started).toBe(true);
        expect(fake.store['/tmp/bc-deb-installer-1/params.sh']).toContain(`deb='${DEB}'`);
    });

    it('没有 pkexec：no-pkexec', async () => {
        use(createFakeSystem({ files: { [DEB]: 'deb' }, executables: ['/usr/bin/dpkg-deb', '/usr/bin/sudo'], runResults: debInfo() }));
        expect(await api.installSilently({ debPath: DEB })).toMatchObject({ reason: 'no-pkexec' });
    });

    it('logFile、resultFile 可指定', async () => {
        use(kylinSystem());
        const result = await api.installSilently({ debPath: DEB, logFile: '/var/tmp/a.log', resultFile: '/var/tmp/r.json' });
        expect(result).toMatchObject({ logFile: '/var/tmp/a.log', resultFile: '/var/tmp/r.json' });
    });
});

describe('流程', () => {
    it('installDeb：有安装器就用安装器，attempts 为空', async () => {
        use(kylinSystem());
        expect(await api.installDeb({ debPath: DEB })).toMatchObject({ started: true, method: 'installer', attempts: [] });
    });

    it('installDeb：没有安装器 → 终端', async () => {
        use(kylinSystem({ runResults: { 'xdg-mime query default': { stdout: '' } }, files: { '/usr/share/applications/kylin-installer.desktop': '' } }));
        fake.store['/usr/share/applications/kylin-installer.desktop'] = '[Desktop Entry]\nName=x\n';
        const result = await api.installDeb({ debPath: DEB });
        expect(result).toMatchObject({ started: true, method: 'terminal', attempts: [{ method: 'installer', reason: 'no-installer' }] });
    });

    it('installDeb：安装器启动失败 → 终端启动失败 → 静默', async () => {
        use(kylinSystem({ launchResults: [{ ok: false, code: 1 }, { ok: false, code: 1 }, { ok: false, code: 1 }, { ok: true }] }));
        const result = await api.installDeb({ debPath: DEB });
        expect(result).toMatchObject({ started: true, method: 'silent' });
        expect(result.attempts.map(a => [a.method, a.reason])).toEqual([['installer', 'launch-failed'], ['terminal', 'launch-failed']]);
    });

    it('installDeb：三层都不行，attempts 列出每一层', async () => {
        use(createFakeSystem({ files: { [DEB]: 'deb' }, executables: ['/usr/bin/dpkg-deb'], runResults: debInfo() }));
        const result = await api.installDeb({ debPath: DEB });
        expect(result).toMatchObject({ started: false, reason: 'no-pkexec' });
        expect(result.attempts.map(a => a.reason)).toEqual(['no-installer', 'no-pkexec', 'no-pkexec']);
    });

    it('installDebFromTerminal：不试安装器', async () => {
        use(kylinSystem());
        const result = await api.installDebFromTerminal({ debPath: DEB });
        expect(result).toMatchObject({ started: true, method: 'terminal', attempts: [] });
        expect(fake.calls.launch[0].file).toBe('/usr/bin/x-terminal-emulator');
    });

    it('交出成功后不再试下一层', async () => {
        use(kylinSystem());
        await api.installDeb({ debPath: DEB });
        expect(fake.calls.launch).toHaveLength(1);
    });
});
