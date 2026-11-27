/**
 * 第一层：系统的软件包安装器。
 *
 * 只用「已知安装器名单」里的程序：系统给 deb 设的默认打开方式可能是归档管理器，不在名单里就不用。
 * 程序路径一律从系统的菜单入口（.desktop）读出，不写死。名单与系统无关，机器上有哪个就用哪个。
 */
// 只在 Linux 上运行，统一按 POSIX 路径处理（也让测试在其他系统上结果一致）
const path = require('path').posix;

const DEB_MIME = 'application/vnd.debian.binary-package';

/**
 * 已知安装器（菜单入口名）。调用方可通过 installers 参数按 id 覆盖或追加。
 *
 * 依据（2026-11 实测与公开资料）：
 * - kylin-installer：麒麟 V10 SP1、openKylin 1.0.1，Exec=/usr/bin/kylin-installer %u（https://gitee.com/openkylin/kylin-installer）
 * - deepin-deb-installer：统信 UOS 20 Pro，Exec=deepin-deb-installer %F（https://github.com/linuxdeepin/deepin-deb-installer）
 * - gdebi：Debian / Ubuntu 常见的 deb 安装器（未实测）
 */
const DEFAULT_INSTALLERS = [
    { id: 'kylin-installer.desktop' },
    { id: 'deepin-deb-installer.desktop' },
    {
        id: 'app-installer.desktop',
        disabled: true,
        // 龙芯 Loongnix 20 的「软件包安装器」：Exec=/opt/apps/appinstaller/apps/AppInstall %U。
        // 能装上，但测试机上的版本一打开就以 pkexec 执行 `apt autoremove --purge -y <deb>`，可能连带卸载
        // 系统中无依赖的自动安装包；官方源（DaoXiangHu-stable）只有 2021 年的 appinstaller 1.0.0-1.lnd.1，
        // 其中只含 `pkexec apt install`、菜单入口为「软件包安装器.desktop」，与测试机不一致，来源不明，
        // 也无公开资料。暂不使用：龙芯走终端安装。要启用时，调用方传 { id: 'app-installer.desktop', disabled: false }
        reason: '龙芯软件包安装器打开时执行 apt autoremove --purge，来源与行为未确认，暂不使用',
    },
    { id: 'gdebi.desktop' },
];

/**
 * 按 id 合并默认名单与调用方传入的项：同 id 覆盖字段，新 id 追加在末尾。
 *
 * @param {Array<{ id: string, disabled?: boolean, reason?: string }>} overrides
 * @returns {Array<{ id: string, disabled?: boolean, reason?: string }>}
 */
function mergeInstallers(overrides) {
    const list = DEFAULT_INSTALLERS.map(item => ({ ...item }));
    for (const item of overrides) {
        if (!item || typeof item.id !== 'string') {
            continue;
        }
        const existing = list.find(entry => entry.id === item.id);
        if (existing) {
            Object.assign(existing, item);
        } else {
            list.push({ ...item });
        }
    }
    return list;
}

/** XDG 规范的应用目录顺序 */
function applicationDirs(env) {
    const home = env.HOME || '';
    const dataHome = env.XDG_DATA_HOME || path.join(home, '.local/share');
    const dataDirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':').filter(Boolean);
    return [dataHome, ...dataDirs].map(dir => path.join(dir, 'applications'));
}

/**
 * 读 .desktop 的 [Desktop Entry] 段中的键值。
 *
 * @param {string} content
 * @returns {Record<string, string>}
 */
function parseDesktopEntry(content) {
    const entry = {};
    let inEntry = false;
    for (const rawLine of content.split('\n')) {
        const line = rawLine.trim();
        if (line.startsWith('[')) {
            inEntry = line === '[Desktop Entry]';
            continue;
        }
        if (!inEntry || !line || line.startsWith('#')) {
            continue;
        }
        const index = line.indexOf('=');
        if (index > 0) {
            const key = line.slice(0, index).trim();
            if (!(key in entry)) {
                entry[key] = line.slice(index + 1).trim();
            }
        }
    }
    return entry;
}

/**
 * 把 Exec 拆成参数数组：支持双引号包裹与反斜杠转义（Desktop Entry 规范的 Exec 引号规则）。
 *
 * @param {string} exec
 * @returns {string[]}
 */
function splitExec(exec) {
    const args = [];
    let current = '';
    let quoted = false;
    let hasToken = false;
    for (let i = 0; i < exec.length; i += 1) {
        const ch = exec[i];
        if (quoted) {
            if (ch === '\\' && i + 1 < exec.length) {
                current += exec[i + 1];
                i += 1;
            } else if (ch === '"') {
                quoted = false;
            } else {
                current += ch;
            }
        } else if (ch === '"') {
            quoted = true;
            hasToken = true;
        } else if (ch === ' ' || ch === '\t') {
            if (hasToken) {
                args.push(current);
                current = '';
                hasToken = false;
            }
        } else {
            current += ch;
            hasToken = true;
        }
    }
    if (hasToken) {
        args.push(current);
    }
    return args;
}

/**
 * 由 Exec 得到要执行的程序与参数：文件类占位符（%f %F %u %U）换成 deb 路径，其他占位符去掉。
 *
 * @param {string} exec
 * @param {string} debPath
 * @returns {{ program: string, args: string[] }|null}
 */
function buildCommand(exec, debPath) {
    const tokens = splitExec(exec);
    if (!tokens.length) {
        return null;
    }
    const [program, ...rest] = tokens;
    const args = [];
    let fileInserted = false;
    for (const token of rest) {
        if (['%f', '%F', '%u', '%U'].includes(token)) {
            if (!fileInserted) {
                args.push(debPath);
                fileInserted = true;
            }
        } else if (/^%[a-zA-Z]$/.test(token)) {
            // %i %c %k 等：本场景不需要
        } else {
            args.push(token.replace(/%%/g, '%'));
        }
    }
    if (!fileInserted) {
        args.push(debPath);
    }
    return { program, args };
}

/**
 * 在应用目录中找菜单入口并解析出可执行程序。
 *
 * @returns {{ id: string, file: string, program: string, exec: string }|null}
 */
function resolveDesktopId(id, sys, logger) {
    const env = sys.env();
    for (const dir of applicationDirs(env)) {
        const file = path.join(dir, id);
        if (!sys.exists(file)) {
            continue;
        }
        let entry;
        try {
            entry = parseDesktopEntry(sys.readFile(file));
        } catch (err) {
            logger.warn('[deb-installer] 读取菜单入口失败', file, err.message);
            continue;
        }
        if (!entry.Exec) {
            logger.warn('[deb-installer] 菜单入口没有 Exec', file);
            continue;
        }
        if (entry.TryExec && !sys.which(entry.TryExec, env)) {
            logger.info('[deb-installer] 菜单入口的 TryExec 不存在', file, entry.TryExec);
            continue;
        }
        const tokens = splitExec(entry.Exec);
        const program = tokens.length ? sys.which(tokens[0], env) : null;
        if (!program) {
            logger.info('[deb-installer] 菜单入口里的程序不可用', file, entry.Exec);
            continue;
        }
        return { id, file, program, exec: entry.Exec };
    }
    return null;
}

/**
 * 找安装器：系统默认打开方式（须在名单里且未停用）→ 按名单顺序找第一个可用的。
 *
 * @returns {Promise<{ id: string, file: string, program: string, exec: string }|null>}
 */
async function findInstaller(opts, sys) {
    const { logger } = opts;
    const list = mergeInstallers(opts.installers);
    const enabled = list.filter(item => !item.disabled);
    const xdgMime = sys.which('xdg-mime');
    if (xdgMime) {
        const { stdout } = await sys.run(xdgMime, ['query', 'default', DEB_MIME]);
        const defaultId = stdout.trim();
        if (defaultId) {
            const known = list.find(item => item.id === defaultId);
            if (!known) {
                logger.info('[deb-installer] deb 的默认打开方式不在已知安装器名单里，不使用', defaultId);
            } else if (known.disabled) {
                logger.info('[deb-installer] deb 的默认打开方式已停用，跳过', defaultId, known.reason || '');
            } else {
                const found = resolveDesktopId(defaultId, sys, logger);
                if (found) {
                    return found;
                }
            }
        }
    }
    for (const item of enabled) {
        const found = resolveDesktopId(item.id, sys, logger);
        if (found) {
            return found;
        }
    }
    return null;
}

/**
 * 打开系统安装器（不检查平台与安装包，由调用方先行校验）。
 *
 * @returns {Promise<{ started: boolean, program?: string, reason?: string, detail?: string }>}
 */
async function launchInstaller(opts, sys) {
    const { logger } = opts;
    const found = await findInstaller(opts, sys);
    if (!found) {
        logger.info('[deb-installer] 没有找到可用的安装器');
        return { started: false, reason: 'no-installer' };
    }
    const command = buildCommand(found.exec, opts.debPath);
    const program = found.program;
    logger.info('[deb-installer] 打开安装器', program, command.args);
    const result = await sys.launchDetached(program, command.args, { timeout: opts.timeout });
    if (!result.ok) {
        logger.warn('[deb-installer] 安装器启动失败', program, result);
        return { started: false, reason: 'launch-failed', detail: result.error || `返回码 ${result.code}`, program };
    }
    logger.info('[deb-installer] 已打开安装器', program, `${result.elapsed}ms`);
    return { started: true, program };
}

module.exports = {
    DEFAULT_INSTALLERS,
    mergeInstallers,
    parseDesktopEntry,
    splitExec,
    buildCommand,
    applicationDirs,
    findInstaller,
    launchInstaller,
};
