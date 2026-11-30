/**
 * 安装脚本。内容固定：包路径、包名、版本、日志路径、提示文案等都写在参数文件里，脚本由 `bash <脚本文件> <参数文件>` 执行。
 *
 * 内容固定的原因：麒麟安全中心按脚本内容记住「允许执行」，内容不变则每台机器只问一次（2026-11 麒麟 V10 实测）。
 * 不直接执行脚本文件，也避免以 - 开头的参数被终端当成它自己的选项。
 *
 * 参数写在文件里、不放在命令行：deb 的安装前脚本可能按命令行结束进程（如 `pkill -f <包名>`），
 * 命令行里带包名或含包名的路径时，安装脚本自己会在 dpkg 执行期间被结束（2026-11 统信 UOS、麒麟 V10 实测：
 * 静默安装装上了，但结果文件没写、客户端没有重新启动）。因此安装期间运行的进程，命令行里只有工作目录下的固定文件名：
 * 脚本、参数文件、指向安装包的链接（package.deb）；终端里写日志用 `tee -a /dev/fd/3`。
 *
 * 需要 root 的部分合成一次 pkexec：pkexec 默认不记住授权，分两次会弹两次密码框。
 * pkexec 返回 126（用户关闭认证框）或 127（未获得授权）时视为未授权；
 * 麒麟、openKylin 上取消与关闭都返回 127，统信、龙芯都返回 126（2026-11 实测），提示合成一句。
 * 成败一律按 dpkg-query 核对版本：损坏的包 dpkg 失败、补依赖成功时 pkexec 返回 0（四台实测）。
 */

/**
 * 在终端窗口里执行。参数文件提供：deb pkg ver logfile elevate(pkexec|sudo) 与提示文案 msg_*。
 */
const TERMINAL_SCRIPT = `#!/bin/bash
source "$1"
trap '' HUP
exec 3>>"$logfile" || exec 3>/dev/null
installed() { [ "$(dpkg-query -W -f='\${Version} \${Status}' "$pkg" 2>/dev/null)" = "$ver install ok installed" ]; }
if [ "$elevate" = "pkexec" ]; then
    echo "$msg_start"
    pkexec /bin/bash -c 'dpkg -i "$1" || apt-get install -f -y' bash "$deb" 2>&1 | tee -a /dev/fd/3
    code=\${PIPESTATUS[0]}
    echo "pkexec exit code: $code" >&3
    if [ "$code" -eq 126 ] || [ "$code" -eq 127 ]; then
        echo
        echo "$msg_unauthorized"
        read -r -p "$msg_press_enter" _
        exit 2
    fi
else
    echo "$msg_start_sudo"
    sudo dpkg -i "$deb" 2>&1 | tee -a /dev/fd/3
    if ! installed; then
        sudo apt-get install -f -y 2>&1 | tee -a /dev/fd/3
    fi
fi
if installed; then
    echo "$msg_success"
    sleep 3
    exit 0
fi
echo
echo "$msg_failed"
read -r -p "$msg_press_enter" _
exit 1
`;

/**
 * 后台执行（不开窗口）。参数文件提供：deb pkg ver logfile resultfile，以及可选的 relaunch_command / relaunch_args（数组）。
 * 结束后把结果写成 JSON；设置了 relaunch_command 时以当前用户身份启动它。
 */
const SILENT_SCRIPT = `#!/bin/bash
source "$1"
trap '' HUP
json_escape() { printf '%s' "$1" | sed -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g'; }
pkexec /bin/bash -c 'dpkg -i "$1" || apt-get install -f -y' bash "$deb" >> "$logfile" 2>&1
code=$?
echo "pkexec exit code: $code" >> "$logfile"
state="$(dpkg-query -W -f='\${Version} \${Status}' "$pkg" 2>/dev/null)"
if [ "$code" -eq 126 ] || [ "$code" -eq 127 ]; then
    status=unauthorized
elif [ "$state" = "$ver install ok installed" ]; then
    status=success
else
    status=failed
fi
printf '{"status":"%s","code":%s,"packageName":"%s","version":"%s","logFile":"%s","finishedAt":"%s"}\\n' \\
    "$status" "$code" "$(json_escape "$pkg")" "$(json_escape "$ver")" "$(json_escape "$logfile")" "$(date '+%Y-%m-%dT%H:%M:%S%z')" > "$resultfile"
if [ -n "$relaunch_command" ]; then
    setsid "$relaunch_command" "\${relaunch_args[@]}" < /dev/null > /dev/null 2>&1 &
fi
exit 0
`;

/**
 * 按 bash 单引号规则转义：单引号内除 ' 外都按字面处理，' 写成 '\''。
 *
 * @param {string} value
 * @returns {string}
 */
function shellQuote(value) {
    return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * 生成参数文件内容（供脚本 source）。字符串写成 `名字='值'`，数组写成 `名字=('值' …)`。
 *
 * @param {Record<string, string|string[]|undefined>} values
 * @returns {string}
 */
function paramsFile(values) {
    const lines = [];
    for (const [name, value] of Object.entries(values)) {
        if (Array.isArray(value)) {
            lines.push(`${name}=(${value.map(shellQuote).join(' ')})`);
        } else if (value !== undefined && value !== null) {
            lines.push(`${name}=${shellQuote(value)}`);
        }
    }
    return `${lines.join('\n')}\n`;
}

/**
 * 提示文案对应的参数名。
 *
 * @param {Record<string, string>} messages
 * @returns {Record<string, string>}
 */
function messageParams(messages) {
    return {
        msg_start: messages.start,
        msg_start_sudo: messages.startSudo,
        msg_success: messages.success,
        msg_failed: messages.failed,
        msg_unauthorized: messages.unauthorized,
        msg_press_enter: messages.pressEnter,
    };
}

module.exports = { TERMINAL_SCRIPT, SILENT_SCRIPT, shellQuote, paramsFile, messageParams };
