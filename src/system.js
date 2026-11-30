/**
 * 与系统交互的底层操作：查找可执行程序、执行命令取输出、以脱离方式启动程序。
 *
 * 全部集中在这里，测试时整体替换（见 tests/helpers.js），其余模块不直接调用 child_process / fs。
 */
const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

/**
 * 在 PATH 中查找可执行程序；传入绝对路径时只检查它是否可执行。
 *
 * @param {string} name 程序名或绝对路径
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string|null} 可执行文件的路径；找不到时为 null
 */
function which(name, env = process.env) {
    if (!name) {
        return null;
    }
    if (path.isAbsolute(name)) {
        return isExecutable(name) ? name : null;
    }
    const dirs = (env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const dir of dirs) {
        const candidate = path.join(dir, name);
        if (isExecutable(candidate)) {
            return candidate;
        }
    }
    return null;
}

function isExecutable(file) {
    try {
        fs.accessSync(file, fs.constants.X_OK);
        return fs.statSync(file).isFile();
    } catch {
        return false;
    }
}

/**
 * 解析符号链接后的真实路径；失败时原样返回。
 *
 * @param {string} file
 * @returns {string}
 */
function realpath(file) {
    try {
        return fs.realpathSync(file);
    } catch {
        return file;
    }
}

/**
 * 执行命令并取标准输出（不经过 shell）。
 *
 * @param {string} file
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>} 程序不存在时 code 为 -1
 */
function run(file, args) {
    return new Promise(resolve => {
        execFile(file, args, { encoding: 'utf8' }, (err, stdout, stderr) => {
            let code = 0;
            if (err) {
                code = typeof err.code === 'number' ? err.code : -1;
            }
            resolve({ code, stdout: stdout || '', stderr: stderr || '' });
        });
    });
}

/**
 * 以脱离方式启动程序（新会话、不接输出），在 timeout 内观察它是否以非 0 退出。
 *
 * - timeout 内以非 0 退出、或启动报错（如程序不存在）：算启动失败
 * - timeout 后仍在运行、或以 0 退出（有的程序把窗口交给已在运行的服务后立刻返回）：算已启动
 *
 * 判定后对子进程 unref，调用方退出不会影响它。
 *
 * @param {string} file
 * @param {string[]} args
 * @param {{ timeout: number, env?: NodeJS.ProcessEnv }} options
 * @returns {Promise<{ ok: boolean, code?: number|null, error?: string, elapsed: number }>}
 */
function launchDetached(file, args, { timeout, env }) {
    return new Promise(resolve => {
        const started = Date.now();
        let settled = false;
        let child;
        const finish = result => {
            if (settled) {
                return;
            }
            settled = true;
            clearTimeout(timer);
            if (child) {
                child.unref();
            }
            resolve({ ...result, elapsed: Date.now() - started });
        };
        const timer = setTimeout(() => finish({ ok: true, code: null }), timeout);
        try {
            child = spawn(file, args, {
                detached: true,
                stdio: 'ignore',
                env: env || process.env,
            });
        } catch (err) {
            finish({ ok: false, error: err.message });
            return;
        }
        child.on('error', err => finish({ ok: false, error: err.message }));
        child.on('exit', code => finish({ ok: code === 0, code }));
    });
}

/**
 * 在系统临时目录下建一个本包专用的工作目录。
 *
 * @param {string} prefix
 * @returns {string}
 */
function makeWorkDir(prefix) {
    return fs.mkdtempSync(path.join(require('os').tmpdir(), prefix));
}

module.exports = {
    which,
    realpath,
    run,
    launchDetached,
    makeWorkDir,
    readFile: file => fs.readFileSync(file, 'utf8'),
    writeFile: (file, content) => fs.writeFileSync(file, content),
    symlink: (target, file) => fs.symlinkSync(target, file),
    exists: file => fs.existsSync(file),
    platform: () => process.platform,
    env: () => process.env,
};
