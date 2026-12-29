"""Black-box tests. All HTTP traffic stays on loopback and keys are ephemeral."""
import contextlib
import http.server
import json
import os
import pathlib
import secrets
import socket
import sqlite3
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


def submit(text, key=None, wait=False, code=None, context=None, choice=None):
    params = {"message": {"messageId": key or str(uuid.uuid4()), "role": "ROLE_USER",
                          "parts": [{"text": text}]}}
    if choice is not None:
        params["metadata"] = {"ami.model": choice}
    if context is not None:
        params["message"]["contextId"] = context
    if not wait:
        params["configuration"] = {"returnImmediately": True}
    result = rpc("SendMessage", params, code)
    if not code:
        return result["task"]


def state(task, expected):
    assert task["status"]["state"] == "TASK_STATE_" + expected, task


class Model(http.server.BaseHTTPRequestHandler):
    calls = []
    histories = []
    started = threading.Event()
    release = threading.Event()

    def log_message(self, *args):
        pass

    def native(self):
        _, protocol, route = self.path.split("/", 2)
        google = protocol in ("interactions", "generate-content")
        if google:
            assert self.headers["x-goog-api-key"] == model_key
        elif protocol == "messages":
            assert self.headers["x-api-key"] == model_key
            assert self.headers["anthropic-version"] == "2023-06-01"
        else:
            assert protocol == "responses" and self.headers["Authorization"] == "Bearer " + model_key
        if self.command == "GET":
            assert route == "models"
            data = {"models":[{"name":"models/extra"}]} if google else {"data":[{"id":"extra"}]}
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(json.dumps(data).encode())
            return
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        name = "extra" if "follow-up" in json.dumps(body) else "primary"
        if name == "extra":
            assert "first turn" in str(body) and "模型回答" in str(body)
        if protocol != "generate-content":
            assert route == protocol and body["model"] == name and body["stream"]
        assert not body.get("tools")
        if protocol == "responses":
            message = dict(type="message", id="msg_1", role="assistant", status="completed",
                           content=[dict(type="output_text", text="ok")])
            events = [dict(type="response.output_item.added", output_index=0, item=dict(message, content=[])),
                      dict(type="response.output_text.delta", item_id="msg_1", output_index=0,
                           content_index=0, delta="ok"),
                      dict(type="response.completed", response=dict(status="completed", output=[message]))]
        elif protocol == "messages":
            events = [dict(type="message_start", message=dict(role="assistant", content=[])),
                      dict(type="content_block_start", index=0, content_block=dict(type="text", text="")),
                      dict(type="content_block_delta", index=0, delta=dict(type="text_delta", text="ok")),
                      dict(type="content_block_stop", index=0),
                      dict(type="message_delta", delta=dict(stop_reason="end_turn")), dict(type="message_stop")]
        elif protocol == "interactions":
            events = [dict(event_type="interaction.created", interaction=dict(id="test", status="in_progress")),
                      dict(event_type="step.start", index=0, step=dict(type="model_output")),
                      dict(event_type="step.delta", index=0, delta=dict(type="text", text="ok")),
                      dict(event_type="step.stop", index=0),
                      dict(event_type="interaction.completed", interaction=dict(id="test", status="completed"))]
        else:
            assert route == f"models/{name}:streamGenerateContent?alt=sse"
            events = [dict(candidates=[dict(index=0, content=dict(role="model", parts=[dict(text="ok")]),
                                            finishReason="STOP")])]
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for event in events:
            kind = event.get("type", event.get("event_type"))
            if kind:
                self.wfile.write(f"event: {kind}\n".encode())
            self.wfile.write(("data: " + json.dumps(event) + "\n\n").encode())

    def do_GET(self):
        if not self.path.startswith("/v1/"):
            return self.native()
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
        if not self.path.startswith("/v1/"):
            return self.native()
        assert self.path == "/v1/chat/completions"
        assert self.headers["Authorization"] == "Bearer " + model_key
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        assert body["model"] == "test-model" and body["stream"]
        assert not body.get("tools")
        prompt = body["messages"][-1]["content"]
        self.calls.append(prompt)
        self.histories.append([(item["role"], item["content"]) for item in body["messages"]
                               if item["role"] in ("assistant", "user")])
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
            submit("concurrent", context=slow["contextId"], code=-32011)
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
            context = response["contextId"]
            assert context == response["id"]
            submit("bad", context="", code=-32602)
            submit("bad", context="unknown", code=-32001)
            follow = submit("继续", "same-turn", True, context=context)
            assert follow["contextId"] == context and follow["id"] != context
            state(follow, "COMPLETED")
            assert Model.histories[-1] == [("user","模型测试"), ("assistant","模型回答"), ("user","继续")], Model.histories[-1]
            assert submit("继续", "same-turn", True, context=context) == follow
            submit("继续", "same-turn", context=slow["contextId"], code=-32602)
            submit("继续", "same-turn", code=-32602)
            assert Model.calls.count("继续") == 1
            assert rpc("GetTask", {"id": follow["id"]})["contextId"] == context
            state(submit("fail", wait=True, context=context), "FAILED")
            state(submit("新会话", wait=True), "COMPLETED")
            assert Model.histories[-1] == [("user","新会话")]
            state(submit("取消后", wait=True, context=slow["contextId"]), "COMPLETED")
            assert Model.histories[-1] == [("user","取消后")]
        with server(db, model):
            last = submit("重启继续", wait=True, context=context)
            state(last, "COMPLETED")
            assert Model.histories[-1] == [("user","模型测试"), ("assistant","模型回答"),
                                           ("user","继续"), ("assistant","模型回答"), ("user","重启继续")]
            exchange("/api/conversations", auth=None, status=401)
            rows = json.loads(exchange("/api/conversations", auth=viewer)[0])["conversations"]
            assert rows[0]["prompt"] == "模型测试" and rows[0]["id"] == last["id"]
            assert sum(r["contextId"] == context for r in rows) == 1
            path = "/api/conversations/" + context
            turns = json.loads(exchange(path, auth=viewer)[0])["turns"]
            assert [t["prompt"] for t in turns] == ["模型测试","继续","fail","重启继续"]
            assert json.loads(exchange(path + "?before=" + follow["id"])[0])["turns"] == turns[:1]
        old_db = pathlib.Path(folder) / "legacy.sqlite"
        with sqlite3.connect(old_db) as old:
            old.execute("CREATE TABLE tasks(id TEXT UNIQUE, message TEXT UNIQUE, prompt TEXT, "
                        "state TEXT DEFAULT 'WORKING', output TEXT DEFAULT '', created TEXT DEFAULT '', updated TEXT DEFAULT '')")
            old.execute("INSERT INTO tasks VALUES('first','msg','旧记录','COMPLETED','旧回答','','')")
        with server(old_db, model):
            state(submit("旧会话追问", wait=True, context="first"), "COMPLETED")
            assert Model.histories[-1] == [("user","旧记录"), ("assistant","旧回答"), ("user","旧会话追问")]
        with sqlite3.connect(old_db) as old:
            old.executemany("INSERT INTO tasks(id,message,prompt,state,output,context) VALUES(?,?,?,'COMPLETED','answer','first')",
                            [(str(i), str(i), str(i)) for i in range(35)])
        with server(old_db, model):
            page = json.loads(exchange("/api/conversations/first")[0])
            assert page["more"] and len(page["turns"]) == 30 and page["turns"][0]["id"] == "5"
            state(submit("长会话", wait=True, context="first"), "COMPLETED")
            assert len(Model.histories[-1]) == 33 and Model.histories[-1][0] == ("user", "19")
        with server(pathlib.Path(folder) / "upgrade.sqlite", model, managed=True):
            legacy = json.loads(exchange("/api/providers", auth=admin)[0])
            old = legacy["providers"][0]
            assert old["hasKey"] and "apiKey" not in old
            exchange("/api/providers", json.dumps(dict(old, action="save")).encode(), admin)
        # v0.1.3 stored a single model and had no protocol field.
        settings_file = pathlib.Path(folder) / "upgrade.sqlite.providers.json"
        stored = json.loads(settings_file.read_text())
        del stored["providers"][0]["models"], stored["providers"][0]["protocol"]
        settings_file.write_text(json.dumps(stored))
        with server(pathlib.Path(folder) / "upgrade.sqlite", managed=True):
            restored = json.loads(exchange("/api/conversations")[0])["catalog"]["providers"][0]
            assert restored["protocol"] == "chat-completions" and restored["models"] == ["test-model"]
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
            assert saved["providers"] == [dict(id=first, name="本机", baseUrl=base, model="test-model",
                                               protocol="chat-completions", models=["test-model"], hasKey=True)]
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
        db = pathlib.Path(folder) / "protocols.sqlite"
        with server(db, managed=True):
            configure("save", 400, **config, protocol="unsupported")
            configure("save", 400, **config, models=[""])
            initial = configure("save", **config)["active"]
            first = submit("first turn", wait=True)
            context = first["contextId"]
            for protocol in ("responses", "messages", "generate-content", "interactions"):
                route = "models/primary:streamGenerateContent" if protocol == "generate-content" else protocol
                url = base.removesuffix("/v1") + "/" + protocol
                fields = dict(name=protocol, model="primary", apiKey=model_key, baseUrl=url + "/" + route,
                              protocol=protocol, models=["extra", "primary"])
                assert configure("models", **fields)["models"] == ["extra"]
                assert configure("test", **fields)["success"], protocol
                saved = configure("save", **fields)
                assert saved["providers"][-1]["baseUrl"] == url
                choice = dict(providerId=saved["active"], model="extra")
                configure("save", id=initial, **config)
                submit("invalid", choice=dict(choice, model="unknown"), code=-32012)
                task = submit("follow-up", context=context, choice=choice, wait=True)
                state(task, "COMPLETED")
                assert task["contextId"] == context and configure()["active"] == initial
                assert "ok" in str(task["artifacts"])
            state(submit("server default", wait=True), "COMPLETED")
        with server(db, managed=True):
            result = json.loads(exchange("/api/conversations")[0])
            assert result["conversations"][1]["choice"] == choice
            assert result["catalog"]["providers"][-1]["models"] == ["primary", "extra"]
            assert "baseUrl" not in str(result) and model_key not in str(result)
            viewer_data = json.loads(exchange("/api/conversations", auth=viewer)[0])
            assert "catalog" not in viewer_data and "choice" not in viewer_data["conversations"][1]
            configure("delete", id=choice["providerId"])
            submit("removed", choice=choice, code=-32012)
        model.shutdown()
