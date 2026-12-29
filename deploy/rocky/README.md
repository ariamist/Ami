# Ami 在 Rocky Linux 上运行

适用于 x86_64 主机，使用 systemd 和 Podman 4 或更新版本。应用、运行库和网页都已打包进镜像，部署时无需 HuxerUI SDK 或编译器。Ami 仅监听宿主机回环地址。镜像进程以 UID 65532 运行，使用宿主机网络以便访问本机模型，容器的数据库目录使用独立 Podman 卷。

## 一键安装或升级

在 Rocky Linux x86_64 服务器的终端执行以下命令。需要 curl、sudo 或 root 权限，以及能访问 GitHub Releases 的网络环境。如果已经是 root，可将 `sudo bash` 改为 `bash`。

```bash
curl -fsSL https://github.com/ariamist/Ami/releases/latest/download/install.sh | sudo bash
```

安装器下载与脚本同一版本的镜像包，用脚本内置的 SHA-256 校验后解包，按需调用 dnf 安装依赖。首次安装按提示填写模型 API 地址、模型名和密钥，输入密钥时不回显。安装后自动生成独立的客户端和只读令牌，启动服务、设置开机自启，并检查本机 A2A 名片版本。该检查不消耗模型额度。

```bash
sudo systemctl status ami-podman --no-pager
sudo grep -E '^AMI_(VIEW_)?TOKEN=' /etc/ami/rocky.env
```

升级时重复执行一键安装命令。安装器会保留原配置和数据卷，重启服务会中断执行中的任务，建议先等待任务完成。启动检查失败时会尝试恢复之前的 systemd 单元。要安装指定版本，将 URL 中的 `latest/download` 替换成 `download/v0.1.0` 等具体标签路径。

## 离线安装

从[发布页](https://github.com/ariamist/Ami/releases)下载同一版本的 `ami-rocky-x86_64.tar.gz` 和 `SHA256SUMS`，上传至服务器。确保已安装 Podman 4+、openssl、curl、tar 和 gzip。

```bash
grep '  ami-rocky-x86_64.tar.gz$' SHA256SUMS | sha256sum -c -
tar -xzf ami-rocky-x86_64.tar.gz
cd ami-rocky-x86_64
sudo bash install.sh
```

## 配置

`/etc/ami/rocky.env` 首次创建时权限为 0600。Podman 环境文件每行一个 KEY=value，值不要加引号，不要使用 export 或变量替换。无终端部署时可以通过环境变量向离线安装脚本传入 AMI_MODEL_BASE_URL、AMI_MODEL 和可选的 AMI_MODEL_API_KEY。配置文件已存在时，安装器不会读取新凭据。要修改已有配置，执行 `sudo vi /etc/ami/rocky.env`，然后执行 `sudo systemctl restart ami-podman`。

| 变量 | 填写内容 |
| --- | --- |
| AMI_MODEL_BASE_URL | OpenAI 兼容接口根地址，包含供应商所需路径，例如 https://api.openai.com/v1。程序会追加 /chat/completions |
| AMI_MODEL | 供应商提供、支持流式 Chat Completions 的模型 ID |
| AMI_MODEL_API_KEY | 模型密钥。本机免鉴权模型可留空 |
| AMI_TOKEN | 已自动生成，复制等号后的值给 Ariamist 或可委派任务的网页 |
| AMI_VIEW_TOKEN | 已自动生成，仅供网页只读查看 |
| AMI_PUBLIC_URL | 默认 http://127.0.0.1:8765，适合以下 SSH 隧道。使用域名时改为实际 HTTPS 源地址 |

```bash
curl -fsS http://127.0.0.1:8765/.well-known/agent-card.json
```

## 远程连接

在自己的电脑上运行下列命令并保持连接。确保本地没有其他服务占用 8765。无需在 Rocky 防火墙开放 8765。

```bash
ssh -o ExitOnForwardFailure=yes -N -L 127.0.0.1:8765:127.0.0.1:8765 user@server
```

在 Ariamist 的「设置 → Ami」添加 http://127.0.0.1:8765 和 AMI_TOKEN 的值，无需 Bearer 前缀。浏览器打开同一地址，使用只读令牌或服务令牌。发送一条短任务验证模型调用。关闭隧道只会断开访问，任务仍在服务器执行。

如需一直用域名访问，给服务器配置 DNS 和 HTTPS 反向代理，参考同目录 Caddyfile。将所有路径转发到 127.0.0.1:8765，保持名片公开可读及 Authorization、A2A-Version 请求头可用。把 AMI_PUBLIC_URL 改为 https://你的域名 后重启，客户端改用该地址。仅当需要独立跨域的 Ariamist Web 客户端时再添加 AMI_WEB_ORIGIN，值为客户端的精确源地址。

## 维护

```bash
sudo journalctl -u ami-podman -n 60 --no-pager
sudo systemctl restart ami-podman
sudo podman volume inspect ami-agent-data
sudo systemctl disable --now ami-podman
```

运行记录（包括原文和回复）保存在卷内 /data/tasks.sqlite，备份时先停止服务。两类令牌都能读取同一实例的任务记录。不要把配置文件或密钥贴进聊天、日志或版本库。

## 从源码打包

在干净的 Ubuntu 24.04 x86_64 环境中安装[构建依赖](../../README.md#构建和验证)、Podman、binutils、glib-networking、ca-certificates，并设置好 HUXERUI_HOME。以下命令在项目根目录执行。使用本地依赖时，请设置 AGENTKIT_SRC、JSON_SRC 指向对应源码目录。

```bash
tag=v0.1.0
cmake -S . -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DAMI_VERSION="${tag#v}"
cmake --build build --parallel 4
ctest --test-dir build --output-on-failure
deploy/rocky/package.sh "$tag" build
```

`dist/` 下会生成离线包、SHA256SUMS 和与标签绑定的在线安装器。在线安装器需要对应标签的 Release 已经发布。构建机的系统库和 CA 证书会进入镜像，请在干净的环境中打包。
