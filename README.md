# @base-client/deb-installer

在 Linux（Debian 系）桌面上安装 deb：系统的软件包安装器 → 可见的终端窗口 → 静默安装（pkexec）。

适用于 Electron 等桌面客户端的大版本更新：客户端下载好新版本的 deb 后调用本包，把安装交给系统，然后自行退出。
运行时只依赖 Node 内置模块，支持 Node 16.17 及以上（Electron 22 起）。

```bash
npm i @base-client/deb-installer
```

验证情况：待测试机验证（计划覆盖 openKylin 1.0.1 x64、麒麟 V10 SP1 arm64、Loongnix 20 loongarch64）。

## 函数

| 类型 | 函数 | 做什么 |
|---|---|---|
| 独立 | `openInstaller(options)` | 打开系统的软件包安装器 |
| 独立 | `installInTerminal(options)` | 在可见的终端窗口里安装：一次 `pkexec`（没有时按 `allowSudo` 退回终端里的 `sudo`） |
| 独立 | `installSilently(options)` | 静默安装：不开窗口，只弹系统的图形密码框，后台安装 |
| 流程 | `installDeb(options)` | 安装器 → 终端 → 静默 |
| 流程 | `installDebFromTerminal(options)` | 终端 → 静默 |

- 都是异步函数，**不抛异常**：参数错误、找不到程序等都以 `started: false` 加 `reason` 返回。
- 独立函数只做自己那一层，不兜底。
- 流程函数只在**没能交出安装**（`no-installer`、`no-terminal`、`no-pkexec`、`launch-failed`）时进入下一层；
  一旦交出（安装器、终端已打开，或静默安装的后台脚本已启动）就结束，之后用户取消、安装失败都由那一层自己提示，不再回头试下一层。
- 都**不退出调用方**。拿到 `started: true` 后由调用方退出（先写完日志）。安装器、终端、后台脚本都以脱离方式启动，调用方退出不影响它们。

```js
const { installDeb } = require('@base-client/deb-installer');

const result = await installDeb({
    debPath: '/tmp/installer-xxxx.deb',
    packageName: 'questionaire',
    version: '2.8.0',
    logger,
    relaunch: { command: '/usr/bin/questionaire' },
});
if (result.started) {
    await quitApp();
} else {
    showManualInstallTip(result.reason);
}
```

## 参数

### 共用

| 参数 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `debPath` | `string` | 必填 | 安装包的绝对路径，以 `.deb` 结尾 |
| `packageName` | `string` | — | 期望的包名。传了就必须与 deb 中的一致，否则返回 `package-mismatch` |
| `version` | `string` | — | 期望的版本，同上 |
| `timeout` | `number` | `5000` | 启动判断的等待时间（毫秒），见下文「启动判断」 |
| `logger` | `{ info, warn, error }` | 不记录 | 每一步交给调用方记录 |

包名、版本一律用 `dpkg-deb -f` 从 deb 中读出，用于安装后的核对；读不出时返回 `invalid-deb`。

### 各层

| 参数 | 类型 | 默认值 | 用于 | 说明 |
|---|---|---|---|---|
| `installers` | `Array<{ id, disabled?, reason? }>` | 内置名单 | 安装器 | 按 `id`（菜单入口名）与内置名单合并：同名覆盖，新名追加 |
| `terminals` | `Array<{ name, args?: { title?, exec? } }>` | 内置顺序与写法 | 终端 | 同名覆盖写法（优先于按真实程序选写法），新名追加到查找顺序末尾；`title` 中的 `{title}` 换成标题 |
| `title` | `string` | `'安装更新'` | 终端 | 终端标题；终端不支持标题时自动去掉 |
| `allowSudo` | `boolean` | `true` | 终端 | 没有 `pkexec` 时是否退回终端里的 `sudo` |
| `logFile` | `string` | 临时目录下自动生成 | 终端、静默 | 安装输出写到这里（终端方式同时显示在窗口里） |
| `messages` | `object` | 见下 | 终端 | 提示文案，按键覆盖 |
| `resultFile` | `string` | 临时目录下自动生成 | 静默 | 安装结果（JSON）写到这里 |
| `relaunch` | `{ command, args? }` | 不重新启动 | 静默 | 安装结束后以当前用户身份执行（通常是重新启动客户端，由客户端读取结果文件提示用户） |

流程函数接收它所含各层参数的并集，原样透传给每一层。

`messages` 的键与默认值：

| 键 | 默认值 |
|---|---|
| `start` | `正在安装更新，请在弹出的密码框中输入密码` |
| `startSudo` | `正在安装更新，请输入当前用户的密码（输入时不显示）` |
| `success` | `安装完成，3 秒后关闭` |
| `failed` | `安装失败，请根据以上信息分析原因。` |
| `unauthorized` | `未获得授权，未安装（已取消或密码错误）` |
| `pressEnter` | `按回车关闭窗口` |

## 返回值

```js
// 已交出安装
{ started: true, method: 'installer' | 'terminal' | 'silent', program, packageName, version,
  logFile?, resultFile?, attempts? }

// 没能交出
{ started: false,
  reason: 'not-linux' | 'invalid-deb-path' | 'invalid-deb' | 'package-mismatch'
        | 'no-installer' | 'no-terminal' | 'no-pkexec' | 'launch-failed',
  detail?, attempts? }
```

`attempts` 只有流程函数才有：交出成功时是前面各层没成的原因；全部失败时是每一层的原因。

静默安装的结果文件：

```json
{ "status": "success | unauthorized | failed", "code": 0, "packageName": "…", "version": "…", "logFile": "…", "finishedAt": "…" }
```

## 各层的做法

### 安装器

1. 系统给 deb 设的默认打开方式（`xdg-mime query default application/vnd.debian.binary-package`）在已知名单里且未停用，就用它；
2. 否则按名单顺序，在 XDG 应用目录（`$XDG_DATA_HOME/applications`、`$XDG_DATA_DIRS/*/applications`）中找第一个可用的菜单入口；
3. 程序与参数来自菜单入口的 `Exec`（`%f %F %u %U` 换成 deb 路径）；有 `TryExec` 时先检查。

内置名单：

| 菜单入口 | 系统 | 状态 |
|---|---|---|
| `kylin-installer.desktop` | 麒麟 V10、openKylin | 启用 |
| `deepin-deb-installer.desktop` | 统信 UOS、deepin | 启用 |
| `app-installer.desktop` | 龙芯 Loongnix | **停用**：测试机上的版本一打开就以 pkexec 执行 `apt autoremove --purge -y <deb>`，来源与行为未确认 |
| `gdebi.desktop` | Debian、Ubuntu | 启用（未实测） |

只用名单里的程序：默认打开方式可能是归档管理器，不在名单里就不用。

### 终端

查找顺序：`x-terminal-emulator` → `deepin-terminal` → `mate-terminal` → `gnome-terminal` → `konsole` → `xfce4-terminal` → `xterm`。
参数写法按**实际指向的程序**决定（例如统信的 `x-terminal-emulator` 指向 deepin 终端，只支持 `-e`）；带标题的写法启动失败时去掉标题重试；
一个终端启动失败就试下一个。

终端里执行 `bash <安装脚本> <参数文件>`：需要 root 的部分合成一次 `pkexec /bin/bash -c 'dpkg -i "$1" || apt-get install -f -y'`，
只弹一次密码框；按 `dpkg-query` 核对装上的版本判断成败；成功显示提示后 3 秒关闭，失败、未授权时等回车才关；忽略关闭窗口的信号。

### 静默

与调用方脱离的后台脚本执行同样的 `pkexec` 安装与核对，结果写入 `resultFile`，设置了 `relaunch` 时随后以当前用户身份执行它。
由后台脚本完成，是因为 deb 的安装前脚本可能结束调用方（如 `pkill -f <包名>`），调用方原地等待会被中断。没有 `pkexec` 时返回 `no-pkexec`。

### 命令行里不带包名与路径（终端、静默）

deb 的安装前脚本可能按命令行结束进程（如 `pkill -f <包名>`）。安装期间运行的安装脚本、`pkexec`、`dpkg`，命令行里如果出现包名或含包名的路径
（`debPath`、`logFile`、`resultFile`、`relaunch` 都可能含），会在安装过程中被结束。因此终端与静默两种方式：

- 包名、版本、路径、提示文案、`relaunch` 写在工作目录（`/tmp/bc-deb-installer-XXXX/`）的参数文件里，命令行只有 `bash <脚本> <参数文件>`；
- 交给 `dpkg` 的是工作目录里指向安装包的链接 `package.deb`；终端里写日志用 `tee -a /dev/fd/3`。

0.1.0 把这些放在命令行里：静默安装时安装能完成，但后台脚本被结束，结果文件没写、客户端没有重新启动（2026-11 统信 UOS、麒麟 V10 实测）。

系统安装器方式的命令行里是 `debPath` 本身（安装器要用它显示包信息），调用方给的路径不要含包名。

## 启动判断

启动安装器、终端、后台脚本后，在 `timeout` 内观察：以非 0 退出或启动报错算**启动失败**；仍在运行或以 0 退出算**已交出**
（有的终端把窗口交给已在运行的终端服务后立刻以 0 返回）。

- 程序一直运行（如安装器）时要等满 `timeout` 才返回；程序很快退出时不用等满。
- 机器较慢时可调大（建议 3000～10000）。若程序在 `timeout` 之后才失败，调用方已退出，用户重新打开客户端会再次尝试。

## 已知情况

- `pkexec` 的「取消」与「关闭认证框」：麒麟、openKylin 返回 127，统信、龙芯返回 126，本包统一视为未授权。
- 损坏的包 `dpkg -i` 失败、补依赖成功时，`pkexec` 返回 0，所以成败一律按 `dpkg-query` 核对。
- 麒麟安全中心：终端方式首次执行安装脚本时提示「发现未认证应用执行」（脚本内容固定，允许后不再问）；安装未经认证的包时，各方式都会提示「发现未知来源应用安装」。
- 统信非开发者模式下，未签名的包可能被系统拦截（`deepin-elf-verify`），与安装方式无关。
- 本包不验证安装包的签名，只校验路径、后缀与（可选的）包名、版本；不做无密码的安装。

## 验证情况（2026-11）

| 系统 | 安装器 | 终端 | 终端 + pkexec |
|---|---|---|---|
| 麒麟 V10 SP1（arm64） | `kylin-installer` 通过 | `x-terminal-emulator`（mate-terminal.wrapper）通过 | 通过 |
| openKylin 1.0.1（x64） | `kylin-installer` 通过 | 同上 | 通过 |
| 统信 UOS 20 Pro（arm64） | `deepin-deb-installer` 通过 | `x-terminal-emulator`（deepin default-terminal）通过 | 通过 |
| 龙芯 Loongnix 20 | 停用 | `x-terminal-emulator`（mate-terminal.wrapper）通过 | 通过 |

静默安装：0.1.0 在统信 UOS 20 Pro、麒麟 V10 SP1（arm64）上，取消（未授权）时结果与重新启动正常；成功时安装完成，但结果文件没写、没有重新启动（见上文「命令行里不带包名与路径」，0.1.1 修复，待测试机验证）。
