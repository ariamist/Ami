# 在 Ubuntu、Fedora 和 Rocky Linux 上运行 Ami

CI 覆盖 Ubuntu 24.04 / 26.04、Fedora 44 / 45、Rocky Linux 9 / 10。需要 x86_64、systemd 和 Podman 4 或更新版本。应用、运行库和网页都已打包进镜像，部署时无需 HuxerUI SDK 或编译器。Ami 仅监听宿主机回环地址。镜像进程以 UID 65532 运行，使用宿主机网络以便访问本机模型，容器的数据库目录使用独立 Podman 卷。

## 一键安装或升级

在 Ubuntu、Fedora 或 Rocky Linux x86_64 服务器的终端执行以下命令。需要 curl、sudo 或 root 权限，以及能访问 GitHub Releases 的网络环境。如果已经是 root，可将 `sudo bash` 改为 `bash`。

```bash
curl -fsSL https://github.com/ariamist/Ami/releases/latest/download/install.sh | sudo bash
```

安装器下载与脚本同一版本的镜像包，用脚本内置的 SHA-256 校验后解包，在 Ubuntu 上通过 apt-get 安装缺少的依赖，在 Fedora 和 Rocky Linux 上通过 dnf 安装。安装无需填写模型信息。安装器自动生成管理、客户端和只读令牌，启动服务、设置开机自启，并检查本机 A2A 名片版本。该检查不消耗模型额度。

```bash
sudo systemctl status ami-podman --no-pager
sudo grep -E '^AMI_(ADMIN_|VIEW_)?TOKEN=' /etc/ami/podman.env
```

升级时重复执行一键安装命令。安装器保留原配置和数据卷，从 v0.1.0 升级时会自动补充独立的管理令牌。旧版已有的 `/etc/ami/rocky.env` 保留在原处，安装器会创建指向该文件的 `/etc/ami/podman.env` 符号链接。重启服务会中断执行中的任务，建议先等待任务完成。启动检查失败时会尝试恢复之前的 systemd 单元。要安装指定版本，将 URL 中的 `latest/download` 替换成 `download/v0.1.4` 等具体标签路径。

## 离线安装

从[发布页](https://github.com/ariamist/Ami/releases)下载同一版本的 `ami-linux-x86_64.tar.gz` 和 `SHA256SUMS`，上传至服务器。确保已安装 Podman 4+、openssl、curl、tar 和 gzip。

```bash
grep '  ami-linux-x86_64.tar.gz$' SHA256SUMS | sha256sum -c -
tar -xzf ami-linux-x86_64.tar.gz
cd ami-linux-x86_64
sudo bash install.sh
```

## 在网页上配置模型

在自己的电脑上运行下列命令并保持连接。确保本地没有其他服务占用 8765。无需在服务器防火墙开放 8765。

```bash
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:8765:127.0.0.1:8765 user@server
```

1. 在浏览器打开 http://127.0.0.1:8765，输入服务器上 `sudo grep '^AMI_ADMIN_TOKEN=' /etc/ami/podman.env` 输出中等号后的值。尚未配置模型时会自动打开「模型供应商」。
2. 选择供应商预设，或点「自定义」填写 API 根地址。按服务选择流式协议 OpenAI Chat Completions、OpenAI Responses、Claude Messages、Gemini GenerateContent 或 Gemini Interactions。远程模型使用 HTTPS，服务器本机 Ollama 可使用 `http://127.0.0.1:11434/v1`。
3. 填入供应商 API 密钥，免鉴权服务可留空。点「获取模型」选择默认模型，再选可追加其他模型。也可手动填写默认模型 ID 和其他可选模型 ID，每行一个。「测试连接」会发送一条短消息，可能产生少量费用，测试不会出现在历史里。
4. 点「保存并启用」。新会话和普通 Ariamist 任务使用服务器默认模型。正在执行的任务沿用原配置。以后在左下角「模型供应商」管理配置，删除默认供应商后需要手动启用另一个。
5. 输入框下方的模型名只用于选择模型，支持分组、平铺和搜索。发送后会话记住该模型。切换供应商后继续对话会把近期问答发给新供应商。旧版配置升级后沿用 Chat Completions。

旧版的 `AMI_MODEL_BASE_URL`、`AMI_MODEL` 和 `AMI_MODEL_API_KEY` 在网页首次保存或删除前继续生效。之后以网页配置为准，删除的供应商不会在重启时自动恢复。旧环境文件中的密钥不会自动清除，确认迁移后可自行移除这些旧变量。

## 连接 Ariamist

在 Ariamist 的「设置 → Ami」添加 http://127.0.0.1:8765 和 AMI_TOKEN 的值，无需 Bearer 前缀。浏览器打开同一地址，使用只读令牌或服务令牌。发送一条短任务验证模型调用。关闭隧道只会断开访问，任务仍在服务器执行。

如需一直用域名访问，给服务器配置 DNS 和 HTTPS 反向代理，参考同目录 Caddyfile。将所有路径转发到 127.0.0.1:8765，保持名片公开可读及 Authorization、A2A-Version 请求头可用。把 AMI_PUBLIC_URL 改为 https://你的域名 后重启，客户端改用该地址。仅当需要独立跨域的 Ariamist Web 客户端时再添加 AMI_WEB_ORIGIN，值为客户端的精确源地址。

## 服务配置与维护

`/etc/ami/podman.env` 首次创建时权限为 0600。修改端口、访问令牌或域名时，每行填写一个 KEY=value，随后运行 `sudo systemctl restart ami-podman`。网页修改模型无需重启。

| 变量 | 用途 |
| --- | --- |
| AMI_ADMIN_TOKEN | 仅管理员使用，可配置供应商、委派和查看任务 |
| AMI_TOKEN | 给 Ariamist 或可委派任务的网页使用 |
| AMI_VIEW_TOKEN | 网页只读查看 |
| AMI_PUBLIC_URL | 默认 http://127.0.0.1:8765，使用域名时改为实际 HTTPS 源地址 |


```bash
sudo journalctl -u ami-podman -n 60 --no-pager
sudo systemctl restart ami-podman
sudo podman volume inspect ami-agent-data
sudo systemctl disable --now ami-podman
```

运行记录保存在卷内 `/data/tasks.sqlite`。网页保存的供应商和明文密钥单独保存在 `/data/tasks.sqlite.providers.json`，权限 0600。备份时先停止服务并保护好备份。三类令牌都能读取同一实例的任务记录。不要把配置文件或密钥贴进聊天、日志或版本库。

## 从源码打包

在干净的 Ubuntu 24.04 x86_64 环境中安装[构建依赖](../../README.md#构建和验证)、Podman、binutils、glib-networking、ca-certificates，并设置好 HUXERUI_HOME。以下命令在项目根目录执行。使用本地依赖时，请设置 AGENTKIT_SRC、JSON_SRC 指向对应源码目录。

```bash
tag=v0.1.4
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DAMI_VERSION="${tag#v}"
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure
deploy/linux/package.sh "$tag" build
```

`dist/` 下会生成离线包、SHA256SUMS 和与标签绑定的在线安装器。在线安装器需要对应标签的 Release 已经发布。构建机的系统库和 CA 证书会进入镜像，请在干净的环境中打包。
