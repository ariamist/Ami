# Ami 在 Rocky Linux 上运行

适用于 x86_64 主机，使用 systemd 和 Podman 4 或更新版本。应用、运行库和网页都已打包进镜像，部署时无需 HuxerUI SDK 或编译器。Ami 仅监听宿主机回环地址。镜像进程以 UID 65532 运行，使用宿主机网络以便访问本机模型，容器的数据库目录使用独立 Podman 卷。

## 首次安装

在服务器上执行以下命令。若提示架构为 aarch64，请停止安装，此包仅支持 x86_64。

```bash
uname -m
sudo dnf install -y podman openssl
tar -xzf ami-rocky-x86_64.tar.gz
cd ami-rocky-x86_64
sudo bash install.sh
sudo vi /etc/ami/rocky.env
```

安装脚本校验并导入镜像，安装 ami-podman.service，首次安装创建权限为 0600 的配置文件并生成两个独立令牌。脚本不会主动启动模型请求。Podman 环境文件每行一个 KEY=value，值不要加引号，不要使用 export 或变量替换。

| 变量 | 填写内容 |
| --- | --- |
| AMI_MODEL_BASE_URL | OpenAI 兼容接口根地址，包含供应商所需路径，例如 https://api.openai.com/v1。程序会追加 /chat/completions |
| AMI_MODEL | 供应商提供、支持流式 Chat Completions 的模型 ID |
| AMI_MODEL_API_KEY | 模型密钥。本机免鉴权模型可留空 |
| AMI_TOKEN | 已自动生成，复制等号后的值给 Ariamist 或可委派任务的网页 |
| AMI_VIEW_TOKEN | 已自动生成，仅供网页只读查看 |
| AMI_PUBLIC_URL | 默认 http://127.0.0.1:8765，适合以下 SSH 隧道。使用域名时改为实际 HTTPS 源地址 |

```bash
sudo systemctl enable --now ami-podman
sudo systemctl status ami-podman --no-pager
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

升级时重新解压并执行 install.sh，保留原配置和卷，再重启服务。运行记录（包括原文和回复）保存在卷内 /data/tasks.sqlite，备份时先停止服务。两类令牌都能读取同一实例的任务记录。不要把配置文件或密钥贴进聊天、日志或版本库。

## 从源码打包

源码仓库不包含预构建镜像。在干净的 Ubuntu 24.04 x86_64 构建环境中完成[源码构建](../../README.md#构建和验证)，安装 Podman、binutils、glib-networking 和 ca-certificates，并设置好 HUXERUI_HOME。以下命令在项目根目录执行。使用本地依赖时，将 AGENTKIT_SRC、JSON_SRC 改为对应源码目录。

```bash
set -e
export AGENTKIT_SRC="$PWD/build/_deps/agentkit-src"
export JSON_SRC="$PWD/build/_deps/nlohmann_json-src"
work=$(mktemp -d)
mkdir -p "$work/ami-rocky-x86_64" dist
deploy/rocky/stage.sh build/ami "$work/runtime"
podman build -t localhost/ami-agent:0.1.0 -f deploy/rocky/Containerfile "$work/runtime"
bundle="$work/ami-rocky-x86_64"
podman save --format docker-archive -o "$bundle/ami.tar" localhost/ami-agent:0.1.0
cp deploy/rocky/{install.sh,ami-podman.service,README.md} deploy/Caddyfile LICENSE "$bundle/"
(cd "$bundle" && sha256sum ami.tar ami-podman.service Caddyfile README.md LICENSE > SHA256SUMS)
tar -C "$work" -czf dist/ami-rocky-x86_64.tar.gz ami-rocky-x86_64
```

将生成的压缩包复制到目标主机，按上面的首次安装步骤操作。构建环境的系统库和证书会一起进入镜像，更新运行库时需要重新构建。
