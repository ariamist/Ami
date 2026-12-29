# Ami

[项目网站](https://ariamist.github.io/Ami/) · [工作台预览](https://ariamist.github.io/Ami/#workspace) · [快速部署](https://ariamist.github.io/Ami/#install)

Ami 是运行在 Linux 上的 C++23 文本 Agent。用 [Ariamist](https://github.com/ariamist/ariamist) 的「Ami」面板委派任务，也可以单独打开浏览器配置模型、委派和查看任务。关闭客户端或网页不会终止执行。服务使用 [HuxerUI](https://github.com/HuxerUI/HuxerUI) 无窗口运行时和 [Lib-AgentKit](https://github.com/HuxerUI/Lib-AgentKit)，网页资源编入同一个可执行文件。

```text
Ariamist ──── A2A 1.0 JSON-RPC ──┐
                                ├── Ami ── AgentKit ── OpenAI / Claude / Gemini 等模型
浏览器 ── 聊天工作台与只读查看 ────────┘    └── SQLite
```

## 本机试用

安装[构建依赖](#构建和验证)及 OpenSSL 命令行后，在终端运行以下命令。

```bash
git clone https://github.com/ariamist/Ami.git
cd Ami
./demo.sh
```

首次运行会按需构建。演示使用离线回显模型，不消耗模型额度。脚本在 `build/demo/` 下生成两份独立的随机令牌，重启复用。不要把令牌文件发给其他人。

1. 在 Ariamist 的「设置 → Ami」或「Ami → 管理连接」添加 `http://127.0.0.1:8765`，连接并核对名片。令牌填写 `build/demo/client.token` 的内容，省略 `Bearer` 前缀。
2. 在左侧「Ami」委派一项任务，等候回显。也可以提交后立即取消。
3. 浏览器打开同一地址，输入 `build/demo/viewer.token` 中的只读令牌。网页每 3 秒刷新最近 100 个会话，支持按最新状态筛选和按标题、会话 ID 或最新任务 ID 搜索。令牌保存在页面内存中，刷新页面后需重新填写。
4. 用 Ctrl+C 停止服务。需要换端口时运行 `AMI_PORT=9876 ./demo.sh`，连接时使用对应端口。

## 网页工作台

网页沿用 Ariamist 的浅色、深色与跟随系统主题。左侧是最近会话，中央按顺序展示每轮原文和回复。点击标题栏的详情图标可以复制最新一轮的任务 ID。窄屏点击左上角的侧栏图标打开会话列表。

- 用服务令牌登录时，可以在底部输入框委派任务。Enter 发送，Shift+Enter 换行。同一会话可连续追问，等本轮完成或点「取消任务」后即可发送下一条消息。点击「新建会话」可独立开始新话题。
- 从 v0.1.2 或更早版本升级时，每项任务会保留为单独的会话，可点击后继续。每次追问会向当前模型发送本会话最近成功的最多 16 轮完整问答（合计最多 256 KiB），跳过失败和取消的轮次。切换供应商后继续会话也会把这些内容发给新供应商。长会话可点击「加载更早的消息」查看更早记录。
- 用只读令牌登录时，只展示任务记录和结果。服务端也会拒绝该令牌的 RPC 请求。
- Ctrl+K 搜索任务，Ctrl+B 开合侧栏，Esc 关闭弹层。macOS 使用 ⌘。外观偏好存储在本机，令牌不会写入浏览器存储。

## 构建和验证

已验证 Fedora Linux、GCC 16、CMake 4.3、HuxerUI SDK 0.9.7。需要 CMake 3.25+、Ninja、Git、pkg-config、C++23 编译器、SQLite3、libsoup 3.2+ 以及 HuxerUI SDK 的 Linux 开发依赖（包括 GTK 4.14+、epoxy、Pango、Fontconfig）。运行时需要相应动态库，无需桌面会话、X11 服务器、Wayland 或 Xvfb。可用 `ldd build/ami` 检查。设置 `HUXERUI_HOME` 指向含 `lib/cmake/HuxerUI` 的 SDK 根目录。

```bash
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_TESTING=ON
cmake --build build -j 4
ctest --test-dir build --output-on-failure
```

默认从 GitHub 获取与参考项目相同提交的 Lib-AgentKit（不应用 Ariamist 的界面补丁），只编译 AgentKitRuntime。离线时可以指定 `-DFETCHCONTENT_SOURCE_DIR_AGENTKIT=/绝对路径/Lib-AgentKit` 和 `-DFETCHCONTENT_SOURCE_DIR_NLOHMANN_JSON=/绝对路径/json`（3.12）。SDK 的 Linux HTTP 工厂符号由 [host.h](src/host.h) 单独声明，升级 SDK 时需复测这个平台接口。

测试使用 Python 3 标准库和本机模拟 SSE 模型，不读取真实模型凭据。可另加以下选项，直接编译相邻 Ariamist 的发现与请求代码，联调真实客户端逻辑。运行服务不需要 Ariamist 源码。

```bash
cmake -S . -B build -DBUILD_TESTING=ON -DAMI_ARIAMIST_SOURCE="$(realpath ../ariamist)"
cmake --build build -j 4
ctest --test-dir build --output-on-failure
```

可选的浏览器测试使用 Node.js 和 Playwright，在本机启动临时内存服务，验证登录、发送、取消、明暗主题、窄屏导航和只读模式。运行 `node tests/web.cjs build/ami`，可用 `CHROME_BIN` 指定 Chrome 可执行文件。

## 接入模型

正式运行设置 `AMI_TOKEN` 后即可启动 `./build/ami`。建议另设独立的 `AMI_ADMIN_TOKEN`。服务不自动读取当前目录的 .env 文件，详见[配置示例](deploy/ami.env.example)。演示模式固定使用回显模型。

用管理令牌登录后，在左下角「模型供应商」中添加或编辑服务。首次未配置时会自动打开。选择预设或「自定义」，选择 API 协议，填写根地址和密钥。远程地址使用 HTTPS，本机可用回环 HTTP。以下协议均需支持 SSE 流式文本回复。

| API 协议 | 根地址示例 | 自动追加的请求路径 |
| --- | --- | --- |
| OpenAI Chat Completions | `https://api.openai.com/v1` | `/chat/completions` |
| OpenAI Responses | `https://api.openai.com/v1` | `/responses` |
| Claude Messages | `https://api.anthropic.com/v1` | `/messages` |
| Gemini GenerateContent | `https://generativelanguage.googleapis.com/v1beta` | `/models/{模型 ID}:streamGenerateContent?alt=sse` |
| Gemini Interactions | `https://generativelanguage.googleapis.com/v1beta` | `/interactions` |

- 点击「获取模型」，首次选择填入空白的默认模型，后续选择追加到「其他可选模型 ID」。也可直接填写，每行一个。每个供应商最多保存 128 个模型。「测试连接」会向默认模型发送一条可能计费的短消息。
- 「保存并启用」设置服务器默认模型，用于新会话和未指定模型的 A2A 请求。旧版供应商沿用 Chat Completions 和原有模型。
- 点击输入框下方的模型名，按供应商分组或平铺搜索已保存的模型。管理令牌和服务令牌均可选择。发送后会话会记住本轮模型，切换不会更改服务器默认值。模型已移除时需重新选择。跨供应商追问会分享近期问答。
- 可选的 A2A `SendMessage` 扩展 `params.metadata["ami.model"]` 接受 `{"providerId":"供应商 ID","model":"模型 ID"}`。仅允许 `GET /api/conversations` 中 `catalog` 列出的组合。只读令牌无法获取该列表。

网页设置单独保存到 `<AMI_DB>.providers.json`，文件权限为 0600，含明文 API 密钥，请保护数据目录和备份。浏览器不会取回已保存的密钥。网页首次保存或删除前，旧版环境变量继续生效。

| 变量 | 说明 |
| --- | --- |
| AMI_TOKEN | 必填。Ariamist 的 Bearer 令牌，也可在网页委派和取消任务。可用 `openssl rand -hex 32` 生成 |
| AMI_ADMIN_TOKEN | 管理网页模型配置，也可委派任务。使用一键安装器时自动生成。手动部署未设置时，AMI_TOKEN 同时具有管理权限 |
| AMI_VIEW_TOKEN | 可选。另生成的网页只读令牌，无权调用 RPC |
| AMI_MODEL_BASE_URL | 兼容旧版，可选。模型 API 根路径，例如 `https://api.openai.com/v1`，AgentKit 追加 `/chat/completions`。模型须支持 SSE 流式输出 |
| AMI_MODEL | 兼容旧版，可选。上游服务提供的模型名 |
| AMI_MODEL_API_KEY | 兼容旧版，可选。模型要求鉴权时填写，仅供服务器向模型发送请求使用。请与访问令牌分开 |
| AMI_INSTRUCTIONS | 可选。服务器端系统提示词 |
| AMI_PORT | 本机监听端口，默认 8765。只绑定 127.0.0.1 |
| AMI_PUBLIC_URL | 客户端访问的源地址，默认本机 HTTP。远程部署填写 HTTPS 域名，可带端口，不带路径 |
| AMI_WEB_ORIGIN | 可选。仅在跨域使用 Ariamist Web 客户端时填写其精确源地址。内置监视器及桌面客户端无需设置 |
| AMI_DB | SQLite 文件路径，正式模式默认当前目录下的 ami.sqlite。每个文件只允许一个服务实例 |

## Ubuntu、Fedora 和 Rocky Linux 一键部署

三种发行版使用同一个 x86_64 安装包。Ubuntu 使用 apt-get，Fedora 和 Rocky Linux 使用 dnf。服务使用 Podman 和 systemd，默认通过 SSH 隧道访问。安装无需填写模型信息，升级保留已有配置和历史。

```bash
curl -fsSL https://github.com/ariamist/Ami/releases/latest/download/install.sh | sudo bash
sudo grep '^AMI_ADMIN_TOKEN=' /etc/ami/podman.env
```

在本地电脑运行 `ssh -N -L 127.0.0.1:8765:127.0.0.1:8765 user@server`，替换用户名与服务器地址。打开 http://127.0.0.1:8765 并用管理令牌[配置模型](#接入模型)。Ariamist 连接同一地址，使用 `AMI_TOKEN`。

[下载 Release](https://github.com/ariamist/Ami/releases) · [查看安装脚本模板](deploy/linux/bootstrap.sh.in) · [连接、离线安装及维护](deploy/linux/README.md)

## 发布新版本

[GitHub Actions](.github/workflows/release.yml) 在 main 推送、Pull Request、手动运行或推送标签时构建一次通用镜像。在 Ubuntu 24.04 运行器上原生运行集成测试、systemd 首装和升级，随后在六个独立发行版容器中启动 systemd，安装 Podman 并验证同一个包。矩阵覆盖 Ubuntu 24.04 / 26.04、Fedora 44 / 45、Rocky Linux 9 / 10。容器共享运行器内核，Podman 使用独立测试卷和各发行版默认的存储驱动。

仅推送标签且全部测试通过后自动发布 GitHub Release，包含 `ami-linux-x86_64.tar.gz`、`install.sh` 和 `SHA256SUMS`。发布后会在 Ubuntu、Fedora 和 Rocky Linux 的新环境中执行公开安装脚本，检查版本和初始配置。

```bash
git tag -a v0.1.5 -m "Ami v0.1.5"
git push origin v0.1.5
```

请使用 `vX.Y.Z` 格式。含连字符的标签（如 `v0.2.0-rc.1`）发布为预发布版，稳定版一键安装命令不会选中它。标签去掉开头的 v 后用作容器镜像和 Agent Card 版本。

## Linux 常驻部署

在服务器上构建，或把兼容该 Linux 系统的可执行文件安装到 `/usr/local/bin/ami`。以下为初次安装示例，升级时保留既有的令牌和配置文件。

```bash
sudo install -m 0755 build/ami /usr/local/bin/ami
sudo install -d -m 0700 /etc/ami
sudo install -m 0600 deploy/ami.env.example /etc/ami/ami.env
sudoedit /etc/ami/ami.env
sudo install -m 0644 deploy/ami.service /etc/systemd/system/ami.service
sudo systemctl daemon-reload
sudo systemctl enable --now ami
sudo systemctl status ami
```

配置中填写不同的随机令牌和对外 HTTPS 源地址，启动后登录网页设置模型。用 [Caddy 配置示例](deploy/Caddyfile) 将同一域名的全部路径反代到本机端口，将示例域名替换为实际域名。确保域名解析、证书和反代可用，并保留 Authorization、A2A-Version 请求头。名片地址必须能匿名 GET，不要在反代层对该路径要求登录或跳转。检查 `curl -fsS https://ami.example.com/.well-known/agent-card.json` 返回的接口与访问地址同源。然后在 Ariamist 和浏览器中使用该 HTTPS 地址。

也可以只通过 SSH 隧道连接。保留默认 AMI_PUBLIC_URL，从客户端运行 `ssh -N -L 8765:127.0.0.1:8765 user@server`，再访问本机 8765 端口。这样无需公开 HTTP 入口。

## 协议和数据边界

- 对齐 [A2A 1.0](https://a2a-protocol.org/latest/specification/) 的文本任务子集。匿名 GET `/.well-known/agent-card.json`，Bearer 鉴权 POST `/rpc`，请求头包含 `A2A-Version: 1.0`、`Content-Type: application/json`。请求体最多 64 KiB，需提供 Content-Length。
- `SendMessage` 返回 `result.task`。Ariamist 传 `configuration.returnImmediately=true` 后立即获得任务 ID，省略时等待终态。首次发送省略 `message.contextId`，后续每轮使用新的 `messageId` 并填入首次返回的 `task.contextId`。每轮有独立的任务 ID。同一会话和文本重试时复用原始请求中的 `messageId`，避免重复计费。`GetTask` 和 `CancelTask` 接收 `{"id":"…"}`，返回 `result` 中的任务。已完成文本在 `artifacts[].parts[].text`。取消由 AgentKit 确认，上游模型服务可能仍会计算或计费。
- 网页通过 GET `/api/conversations` 和 `/api/conversations/{contextId}` 读取会话。可用 `?before={taskId}` 向前翻页。原有 `/api/tasks` 和 `/api/tasks/{id}` 保留逐任务查询。服务是单租户，持有任一令牌都能查看该实例的全部任务。需要用户隔离时分别运行实例、分开令牌与数据库。
- 每轮使用独立 AgentKit 运行时，从 SQLite 恢复有序的用户和助手消息。不同会话最多 4 项并发，同一会话每次执行一轮。回复上限 150 KiB。尚无文件传输、推送、远程命令或文件读写权限。客户端只提交委派文本，模型凭据留在服务端。
- SQLite 持久化原文、最终输出和状态，未加密且不会自动删除历史。限制数据目录访问并按需备份或清理。正常停机请求取消运行中任务，异常退出后下次启动将中断任务标为失败，不自动重放。

## 许可证

Ami 采用 [MIT 许可证](LICENSE)。第三方依赖遵循各自的许可证。
