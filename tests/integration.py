"""Black-box tests. All HTTP traffic stays on loopback and keys are ephemeral."""
import contextlib
import http.server
import json
import os
import pathlib
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid

token, viewer, model_key, admin = (secrets.token_hex(24) for _ in range(4))
env = {k: v for k, v in os.environ.items() if not k.startswith("AMI_")
       and k not in {"DISPLAY", "WAYLAND_DISPLAY"}}
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))


@contextlib.contextmanager
def server(db, model=None, public=None, managed=False):
    global origin
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    origin = f"http://127.0.0.1:{port}"
    settings = dict(env, AMI_PORT=str(port), AMI_DB=str(db), AMI_TOKEN=token,
                    AMI_VIEW_TOKEN=viewer, AMI_WEB_ORIGIN="https://client.example")
    if public:
        settings["AMI_PUBLIC_URL"] = public
    args = [sys.argv[1]]
    if managed:
        settings["AMI_ADMIN_TOKEN"] = admin
    if model:
        settings.update(AMI_MODEL_BASE_URL=f"http://127.0.0.1:{model.server_port}/v1",
                        AMI_MODEL="test-model", AMI_MODEL_API_KEY=model_key)
    elif not managed:
        args.append("--demo")
    with subprocess.Popen(args, env=settings, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        try:
            assert b"listening" in proc.stdout.readline()
            yield proc
        finally:
            if proc.poll() is None:
                proc.terminate()
            try:
                out, err = proc.communicate(timeout=6)
            except subprocess.TimeoutExpired:
                proc.kill()
                raise
            assert proc.returncode in (0, -9), err
            for key in (token, viewer, model_key, admin):
                assert key.encode() not in out + err


def exchange(path, data=None, auth=token, status=200, headers=None, method=None):
    h = {"Content-Type": "application/json", "A2A-Version": "1.0", **(headers or {})}
    if auth:
        h["Authorization"] = "Bearer " + auth
    request = urllib.request.Request(origin + path, data, h, method=method)
    try:
        response = opener.open(request, timeout=10)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        body = response.read()
        assert response.status == status, (response.status, body[:200])
        return body, response.headers


def rpc(method, params, code=None, **options):
    req = dict(jsonrpc="2.0", id=str(uuid.uuid4()), method=method, params=params)
    doc = json.loads(exchange("/rpc", json.dumps(req).encode(), **options)[0])
    assert doc["id"] == req["id"] and doc["jsonrpc"] == "2.0", doc
    if code:
        assert doc["error"]["code"] == code, doc
    else:
        assert "result" in doc, doc
        return doc["result"]


def submit(text, key=None, wait=False, code=None):
    params = {"message": {"messageId": key or str(uuid.uuid4()), "role": "ROLE_USER",
                          "parts": [{"text": text}]}}
    if not wait:
        params["configuration"] = {"returnImmediately": True}
    result = rpc("SendMessage", params, code)
    if not code:
        return result["task"]


def state(task, expected):
    assert task["status"]["state"] == "TASK_STATE_" + expected, task


class Model(http.server.BaseHTTPRequestHandler):
    calls = []
    started = threading.Event()
    release = threading.Event()

    def log_message(self, *args):
        pass

    def do_GET(self):
        assert self.path == "/v1/models"
        if self.headers["Authorization"] != "Bearer " + model_key:
            return self.send_error(403, model_key)
        body = json.dumps({"data": [{"id": "test-model"}, {"id": "test-model"},
                                    {"id": model_key}, {"id": "another"}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        assert self.path == "/v1/chat/completions"
        assert self.headers["Authorization"] == "Bearer " + model_key
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert body["model"] == "test-model" and body["stream"]
        assert not body.get("tools")
        prompt = body["messages"][-1]["content"]
        self.calls.append(prompt)
        if prompt == "slow":
            self.started.set()
            self.release.wait(timeout=6)
            return
        if prompt == "fail":
            return self.send_error(401, model_key)
        chunks = [{"choices": [{"index": 0, "delta": {"content": part}, "finish_reason": None}]}
                  for part in ("模型", "回答")]
        chunks.append({"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})
        data = "".join("data: " + json.dumps(chunk) + "\n\n" for chunk in chunks)
        payload = (data + "data: [DONE]\n\n").encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


with tempfile.TemporaryDirectory() as folder:
    db = pathlib.Path(folder) / "tasks.sqlite"
    card = "/.well-known/agent-card.json"
    with server(db) as proc:
        if len(sys.argv) == 3:
            subprocess.run([sys.argv[2], origin], env=dict(env, AMI_TOKEN=token),
                           timeout=12, check=True)
        info = json.loads(exchange(card, auth=None)[0])
        for resource in ("/", "/app.js", "/app.css"):
            assert exchange(resource, auth=None)[0]
        interface = info["supportedInterfaces"][0]
        assert interface == dict(protocolBinding="JSONRPC", protocolVersion="1.0", url=origin + "/rpc")
        exchange("/api/tasks", auth=None, status=401)
        assert not json.loads(exchange("/api/tasks", auth=viewer)[0])["canSubmit"]
        assert json.loads(exchange("/api/tasks")[0])["canSubmit"]
        exchange("/rpc", b"{}", auth=viewer, status=401)
        exchange("/rpc", b"x"*65537, status=413)
        exchange("/rpc", b"{}", headers={"Origin": "https://other.example"}, status=403)
        _, headers = exchange("/rpc", method="OPTIONS", auth=None,
                          headers={"Origin": "https://client.example"}, status=204)
        assert headers["Access-Control-Allow-Origin"] == "https://client.example"
        assert json.loads(exchange("/rpc", b"invalid")[0])["error"]["code"] == -32700
        rpc("Unknown", {}, -32601)
        rpc("GetTask", {"id": "missing"}, -32001)
        rpc("GetTask", {}, -32009, headers={"A2A-Version": "0.3"})
        submit("  ", code=-32602)
        rpc("SendMessage", {"message": {"messageId": "bad-output", "role": "ROLE_USER",
             "parts": [{"text": "hello"}]}, "configuration": {"acceptedOutputModes": ["image/png"]}}, -32005)
        task = submit("独立任务", "unique")
        state(task, "WORKING")
        assert submit("独立任务", "unique")["id"] == task["id"]
        submit("不同内容", "unique", code=-32602)
        second = submit("取消")
        state(rpc("CancelTask", {"id": second["id"]}), "CANCELED")
        state(rpc("GetTask", {"id": second["id"]}), "CANCELED")
        result = submit("独立任务", "unique", wait=True)
        state(result, "COMPLETED")
        assert result["artifacts"][0]["parts"][0]["text"] == "Echo: 独立任务"
        assert json.loads(exchange("/api/tasks/"+task["id"], auth=viewer)[0])["output"] == "Echo: 独立任务"
        rpc("CancelTask", {"id": task["id"]}, -32002)
        interrupted = submit("interrupted")
        proc.kill()
        proc.wait()
    with server(db, public="https://ami.example"):
        assert json.loads(exchange(card)[0])["supportedInterfaces"][0]["url"] == "https://ami.example/rpc"
        state(rpc("GetTask", {"id": interrupted["id"]}), "FAILED")
        state(rpc("GetTask", {"id": task["id"]}), "COMPLETED")
        active = [submit(f"task-{i}") for i in range(4)]
        submit("busy", code=-32000)
        for item in active:
            state(rpc("CancelTask", {"id": item["id"]}), "CANCELED")
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Model) as model:
        threading.Thread(target=model.serve_forever, daemon=True).start()
        with server(db, model):
            slow = submit("slow")
            assert Model.started.wait(3)
            state(rpc("GetTask", {"id": slow["id"]}), "WORKING")
            state(rpc("CancelTask", {"id": slow["id"]}), "CANCELED")
            Model.release.set()
            response = submit("模型测试", wait=True)
            state(response, "COMPLETED")
            assert response["artifacts"][0]["parts"][0]["text"] == "模型回答"
            failed = submit("fail", wait=True)
            state(failed, "FAILED")
            assert model_key not in json.dumps(failed)
            assert Model.calls == ["slow", "模型测试", "fail"], Model.calls
            assert json.loads(exchange("/api/providers")[0])["active"] == "legacy"
            assert not pathlib.Path(str(db) + ".providers.json").exists()
        with server(pathlib.Path(folder) / "upgrade.sqlite", model, managed=True):
            legacy = json.loads(exchange("/api/providers", auth=admin)[0])
            old = legacy["providers"][0]
            assert old["hasKey"] and "apiKey" not in old
            exchange("/api/providers", json.dumps(dict(old, action="save")).encode(), admin)
        with server(pathlib.Path(folder) / "upgrade.sqlite", managed=True):
            state(submit("升级后", wait=True), "COMPLETED")

        def configure(action=None, status=200, **fields):
            payload = json.dumps(dict(action=action, **fields)).encode() if action else None
            body = exchange("/api/providers", payload, admin, status)[0]
            assert model_key.encode() not in body and admin.encode() not in body
            return json.loads(body)

        base = f"http://127.0.0.1:{model.server_port}/v1"
        config = dict(name="本机", baseUrl=base + "/chat/completions/", apiKey=model_key, model="test-model")
        with server(db, managed=True):
            assert not json.loads(exchange("/api/tasks")[0])["configured"]
            submit("needs-setup", code=-32010)
            assert not configure()["providers"]
            exchange("/api/providers", auth=token, status=403)
            exchange("/api/providers", b'{}', auth=viewer, status=401)
            exchange("/api/providers", auth=admin, headers={"Origin":"https://client.example"}, status=403)
            for bad_url in ("http://outside.example", "https://name@host", "https://host/?secret"):
                configure("models", 400, baseUrl=bad_url)
            for bad_key in (token, viewer, admin, "injected\nheader"):
                configure("models", 400, baseUrl=base, apiKey=bad_key)
            configure("models", 422, baseUrl=base, apiKey="bad")
            assert configure("models", **config)["models"] == ["another", "test-model"]
            assert configure("test", **config)["success"]
            saved = configure("save", **config)
            first = saved["active"]
            assert saved["providers"] == [dict(id=first, name="本机", baseUrl=base, model="test-model", hasKey=True)]
            assert not any(t["prompt"] in ("needs-setup", "Reply only with OK.")
                           for t in json.loads(exchange("/api/tasks")[0])["tasks"])
            for action in ("save", "test", "models"):
                configure(action, 400, id=first, name="new", baseUrl=base+"/other", model="test-model")
            original = dict(name="本机", baseUrl=base, id=first, model="test-model")
            assert configure("test", **original)["success"]
            next_key = str(uuid.uuid4())
            submit("变更前", key=next_key)
            second = configure("save", name="第二个", baseUrl=base, model="other")["active"]
            state(submit("变更前", key=next_key, wait=True), "COMPLETED")
            assert second != first
            assert configure("save", **original)["active"] == first
            assert configure("delete", id=second)["active"] == first
            assert json.loads(exchange("/api/tasks", auth=admin)[0])["canConfigure"]
            assert not json.loads(exchange("/api/tasks", auth=token)[0])["canConfigure"]
        assert pathlib.Path(str(db) + ".providers.json").stat().st_mode & 0o777 == 0o600
        with server(db, managed=True):
            assert configure()["active"] == first
            state(submit("重启后", wait=True), "COMPLETED")
            assert not configure("save", clearKey=True, **original)["providers"][0]["hasKey"]
            assert not configure("delete", id=first)["active"]
            submit("unconfigured", code=-32010)
        with server(db, model, managed=True):
            assert not configure()["providers"]  # don't resurrect deleted environment credentials
        model.shutdown()
