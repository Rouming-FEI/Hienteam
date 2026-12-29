# 让 Hienteam 连接浏览器

[返回使用说明](../README.md) · [配置示例](../config.example.toml)

这是让 Agent 操作 Chrome 的可选能力，与访问 Hienteam 页面的浏览器无关。连接后能读取页面、使用登录态并操作标签页。建议使用单独的浏览器资料目录，只连接可信服务，不要公开 DevTools 端口。

## 本机或 WSL

1. 在目标 Chrome 打开 `chrome://inspect/#remote-debugging`，启用远程调试，按浏览器提示确认连接。下面的自动发现方式需要浏览器提供 `DevToolsActivePort`。
2. 在服务读取的 `config.toml` 中增加一个空的 `[browser]`。服务会配置随项目安装的 `chrome-devtools` CLI 自动连接。首次连接若弹出授权提示，需要在浏览器端确认。
3. WSL 会尝试发现 Windows 用户的 Chrome 数据目录。多用户或自定义路径时显式指定目录，且必须能从 WSL 访问 Chrome 的调试端口：

```toml
[browser]
user_data_dir = "/mnt/c/Users/用户名/AppData/Local/Google/Chrome/User Data"
```

目录应包含 `DevToolsActivePort`，不是其中的 `Default` 子目录。若已自行管理 cd4a 配置，省略整个 `[browser]` 段，不要留下空节。

## 服务在远端 Linux，Chrome 在本机

在有 Chrome 和 SSH 客户端的机器运行 [browser-bridge.mjs](../scripts/browser-bridge.mjs)。该脚本独立运行，不需要把服务端配置或账号复制到本机。将 `devbox` 换成可登录的 SSH 主机名。

### 方式一：Unix socket

优先使用此方式。远端 SSH 服务须允许 Unix socket 转发。路径用引号包起来，避免本机 shell 提前展开 `~`；使用专门给此桥接进程的路径，脚本会清理该路径上残留的 socket。

```sh
node scripts/browser-bridge.mjs --ssh devbox --remote-socket '~/.cache/agent-team/cdp.sock'
```

在远端服务的配置中使用同一路径。SSH 用户和服务用户应相同，或确保路径和权限与服务账号匹配。

```toml
[browser]
socket = "~/.cache/agent-team/cdp.sock"
```

保持桥接进程运行。服务为本次代理生成独立的 Bearer 凭据，通过回环地址将 CLI 请求转到 socket。这里不要再配置 `token`。

### 方式二：带令牌的回环 TCP

仅在无法转发 Unix socket 时使用：

```sh
node scripts/browser-bridge.mjs --ssh devbox --remote-port 19222
```

把终端打印的 `[browser]` 段复制到远端私有配置。`ws_endpoint` 应为 `ws://127.0.0.1:19222/cdp`，`token` 必须是该进程实际使用的值。未设置 `AGENT_TEAM_BROWSER_TOKEN` 时每次启动会生成新值，重启后同步更新。终端输出含密钥，不要贴入日志或聊天。

## 配置与排查

- `user_data_dir`、`socket`、`ws_endpoint` 三选一；`token` 只配合 `ws_endpoint`。已有独立端点时也可填写 `ws://` 或 `wss://` 地址。
- `background_new_pages` 和 `redact_network_headers` 默认均为 `true`。前者让新页面在后台打开，后者隐藏网络请求头中的敏感信息；这不限制 Agent 读取页面内容。
- 服务把配置写到服务用户的 `~/.config/cd4a/config.json`。若 `XDG_CONFIG_HOME` 为绝对路径，则使用其下的 `cd4a/config.json`。配置变化时会停止旧 CLI 守护进程。移除 `[browser]` 会关闭服务管理的代理，不会恢复之前的配置文件。
- 连不上时依次检查浏览器授权、`DevToolsActivePort` 是否属于目标用户、SSH 进程是否存活、远端服务账号能否访问 socket，最后看服务的 `[browser]` 日志。切换连接方式时删除上一种方式的字段。
- 停用远程控制时退出桥接进程并在 Chrome 关闭远程调试。手动管理过配置的用户应自行恢复原文件。
