/**
 * 测试用的系统实现：用内存中的文件、PATH 与预设的命令结果代替真实系统。
 */
const path = require('path').posix;

function createFakeSystem({
    platform = 'linux',
    files = {},
    executables = [],
    links = {},
    env = {},
    runResults = {},
    launchResults = [],
    symlinkError = null,
} = {}) {
    const calls = { run: [], launch: [], write: [], symlink: [] };
    const store = { ...files };
    const execSet = new Set(executables);
    const launchQueue = launchResults.slice();
    let workDirCount = 0;
    const fullEnv = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: '/home/user', ...env };
    return {
        calls,
        store,
        platform: () => platform,
        env: () => fullEnv,
        exists: file => file in store || execSet.has(file),
        readFile: file => {
            if (!(file in store)) {
                throw new Error(`ENOENT ${file}`);
            }
            return store[file];
        },
        writeFile: (file, content) => {
            store[file] = content;
            calls.write.push(file);
        },
        symlink: (target, file) => {
            if (symlinkError) {
                throw new Error(symlinkError);
            }
            store[file] = `-> ${target}`;
            calls.symlink.push([target, file]);
        },
        makeWorkDir: prefix => {
            workDirCount += 1;
            return `/tmp/${prefix}${workDirCount}`;
        },
        which: (name, envArg = fullEnv) => {
            if (!name) {
                return null;
            }
            if (path.isAbsolute(name)) {
                return execSet.has(name) ? name : null;
            }
            for (const dir of (envArg.PATH || '').split(':')) {
                const candidate = path.join(dir, name);
                if (execSet.has(candidate)) {
                    return candidate;
                }
            }
            return null;
        },
        realpath: file => links[file] || file,
        run: async (file, args) => {
            calls.run.push([file, ...args]);
            const key = [path.basename(file), ...args].join(' ');
            for (const [pattern, result] of Object.entries(runResults)) {
                if (key.startsWith(pattern)) {
                    return { code: 0, stdout: '', stderr: '', ...result };
                }
            }
            return { code: 0, stdout: '', stderr: '' };
        },
        launchDetached: async (file, args, options) => {
            calls.launch.push({ file, args, options });
            const next = launchQueue.length ? launchQueue.shift() : { ok: true, code: null };
            return { elapsed: 1, ...next };
        },
    };
}

const DEB = '/tmp/download/installer-1.deb';

/** 能读出包信息的 dpkg-deb 结果 */
function debInfo(packageName = 'questionaire', version = '2.8.0') {
    return { 'dpkg-deb -f': { stdout: `Package: ${packageName}\nVersion: ${version}\n` } };
}

module.exports = { createFakeSystem, DEB, debInfo };
