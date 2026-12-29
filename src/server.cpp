#include "ami.h"
#include "web.h"
#include "providers.h"
#include <glib-unix.h>
#include <libsoup/soup.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <iostream>
#include <unordered_map>

namespace ami {
namespace {
using Json = nlohmann::json;
using Message = SoupServerMessage;
constexpr size_t max_body = 65536;

void header(Message* msg, const char* name, const char* value) {
  soup_message_headers_replace(soup_server_message_get_response_headers(msg), name, value);
}

std::string_view get(Message* msg, const char* name) {
  auto value = soup_message_headers_get_one(soup_server_message_get_request_headers(msg), name);
  return value ? value : "";
}

void send(Message* msg, int code, std::string_view body = {}, const char* type = "application/json") {
  soup_server_message_set_status(msg, code, nullptr);
  if (!body.empty())
    soup_server_message_set_response(msg, type, SOUP_MEMORY_COPY, body.data(), body.size());
}

void error(Message* msg, const Json& id, int code, const char* reason) {
  send(msg, 200, Json{{"jsonrpc","2.0"}, {"id",id},
       {"error", {{"code",code}, {"message",reason}}}}.dump());
}

Json card(const Config& cfg) {
  Json doc{
    {"name", cfg.demo ? "Ami · Echo" : "Ami"}, {"version",AMI_VERSION},
    {"description",cfg.demo ? "Offline echo demo" : "Linux text agent powered by AgentKit"},
    {"supportedInterfaces", Json::array({{{"protocolBinding","JSONRPC"},
      {"protocolVersion","1.0"}, {"url",cfg.origin + "/rpc"}}})},
    {"capabilities",Json::object()}, {"defaultInputModes",{"text/plain"}},
    {"defaultOutputModes",{"text/plain"}},
    {"skills",Json::array({{{"id","text"}, {"name","Text"}, {"description","Process text tasks with optional conversation context"},
                           {"tags",{"text"}}}})}};
  doc["securitySchemes"]["bearer"]["httpAuthSecurityScheme"]["scheme"] = "Bearer";
  doc["securityRequirements"][0]["schemes"]["bearer"]["list"] = Json::array();
  return doc;
}

Json view(const Record& record) {
  return {{"id",record.id}, {"contextId",record.context}, {"prompt",record.prompt}, {"state",record.state},
          {"output",record.output}, {"created",record.created}, {"updated",record.updated}};
}

void reply(Message* msg, const Json& id, const Record& record, bool submitted) {
  Json task{{"id",record.id}, {"contextId",record.context},
            {"status",{{"state","TASK_STATE_" + record.state}, {"timestamp",record.updated}}}};
  if (record.state == "COMPLETED") {
    task["artifacts"][0] = {{"artifactId",record.id}, {"parts",{{{"text",record.output}}}}};
  } else if (!record.output.empty()) {
    task["status"]["message"] = {{"role","ROLE_AGENT"}, {"messageId",record.id},
                                 {"parts",{{{"text",record.output}}}}};
  }
  send(msg, 200, Json{{"jsonrpc","2.0"}, {"id",id},
        {"result", submitted ? Json{{"task",task}} : task}}.dump());
}

// Pause the individual HTTP exchange only. The run outlives any client connection.
void wait_for_result(Message* msg, const Json& id, Job& job, bool submitted) {
  if (job.waiting.size() >= 8) return error(msg, id, -32000, "Too many waiters");
  g_object_ref(msg);
  auto ref = std::shared_ptr<Message>(msg, g_object_unref);
  job.waiting.emplace_back([ref, id, submitted](const Record& record) {
    if (!submitted && record.state != "CANCELED")
      error(ref.get(), id, -32002, "Task not cancelable");
    else reply(ref.get(), id, record, submitted);
    soup_server_message_unpause(ref.get());
  });
  soup_server_message_pause(msg);
}

std::string field(const Json& doc, const char* key) {
  auto item = doc.find(key);
  return item != doc.end() && item->is_string() ? item->get<std::string>() : "";
}

bool authorized(std::string_view value, const std::string& key) {
  if (key.empty() || !value.starts_with("Bearer ") || value.size() != key.size() + 7) return false;
  unsigned diff = 0;
  for (size_t i = 0; i < key.size(); ++i) diff |= value[i + 7] ^ key[i];
  return diff == 0;
}

struct Server {
  const Config& cfg;
  Store db;
  Providers providers;
  GMainLoop* loop;
  unsigned probes = 0;
  std::unordered_map<std::string, std::shared_ptr<Job>> jobs;
  bool stopping = false;
  int exit_code = 0;

  void shutdown() {
    stopping = true;
    for (auto& [id, job] : jobs) job->cancel = true;
    if (jobs.empty() && !probes) g_main_loop_quit(loop);
  }

  huxerui::Task<void> work(std::shared_ptr<Job> job, Provider snapshot) {
    auto& record = job->record;
    try {
      co_await run(cfg, snapshot, *job);
    } catch (...) {
      record.state = "FAILED";
      record.output = "任务执行失败，请检查模型配置或稍后重试。";
      std::cerr << "Ami: AgentKit run failed (" << record.id << ")\n";
    }
    try {
      db.finish(record);
      record = db.find(record.id).value();
      for (auto& callback : job->waiting) callback(record);
    } catch (...) {
      std::cerr << "Ami: could not commit or deliver task result\n";
      exit_code = 1;
      shutdown();
    }
    jobs.erase(record.id);
    if (stopping && jobs.empty() && !probes) g_main_loop_quit(loop);
  }

  void submit(Message* msg, const Json& id, const Json& params) {
    if (!params.contains("message")) return error(msg, id, -32602, "Missing message");
    const auto& message = params.at("message");
    const auto key = field(message, "messageId");
    if (key.empty() || key.size() > 256 || field(message, "role") != "ROLE_USER" ||
        !message.contains("parts") || !message.at("parts").is_array())
      return error(msg, id, -32602, "Invalid user message");
    if (message.contains("taskId"))
      return error(msg, id, -32004, "Use contextId to start the next turn");
    const auto context = field(message, "contextId");
    if (message.contains("contextId") && (context.empty() || context.size() > 256 || context.contains('\0')))
      return error(msg, id, -32602, "Invalid contextId");
    bool immediate = false;
    if (params.contains("configuration")) {
      auto& options = params.at("configuration");
      if (!options.is_object() || (options.contains("returnImmediately") &&
          !options.at("returnImmediately").is_boolean()))
        return error(msg, id, -32602, "Invalid configuration");
      if (options.contains("taskPushNotificationConfig"))
        return error(msg, id, -32003, "Push notifications not supported");
      if (options.contains("acceptedOutputModes")) {
        const auto& modes = options.at("acceptedOutputModes");
        if (!modes.is_array() || !std::ranges::all_of(modes, [](auto& m) { return m.is_string(); }))
          return error(msg, id, -32602, "Invalid output modes");
        if (!modes.empty() && std::ranges::none_of(modes, [](auto& m) {
              return m == "text/plain" || m == "text/*" || m == "*/*";
            })) return error(msg, id, -32005, "Text output only");
      }
      immediate = options.value("returnImmediately", false);
    }
    std::string prompt;
    for (auto& part : message.at("parts")) {
      if (!part.contains("text") || !part.at("text").is_string() || part.contains("raw") ||
          part.contains("url") || part.contains("data") || part.contains("file") ||
          (part.contains("mediaType") && field(part, "mediaType") != "text/plain"))
        return error(msg, id, -32005, "Text parts only");
      if (!prompt.empty()) prompt += '\n';
      prompt += field(part, "text");
    }
    if (prompt.find_first_not_of(" \t\r\n") == std::string::npos || prompt.contains('\0'))
      return error(msg, id, -32602, "Invalid text");

    // A caller may select a configured model, never supply an endpoint or credentials.
    const auto metadata = params.find("metadata");
    const bool explicit_model = metadata != params.end() && metadata->contains("ami.model");
    std::string provider_id, model_id;
    if (explicit_model) {
      auto& choice = metadata->at("ami.model");
      provider_id = field(choice, "providerId");
      model_id = field(choice, "model");
      if (provider_id.empty() || model_id.empty()) return error(msg, id, -32602, "Invalid model selection");
    }
    auto existing = db.find(key, true);
    if (existing && (existing->prompt != prompt ||
        (explicit_model && (existing->provider != provider_id || existing->model != model_id)) ||
        (context.empty() ? existing->context != existing->id : existing->context != context)))
      return error(msg, id, -32602, "messageId already used for another request");
    if (!existing) {
      if (!cfg.demo && providers.current().id.empty())
        return error(msg, id, -32010, "请先登录 Ami 网页，在模型供应商中保存并启用模型。");
      auto snapshot = explicit_model ? providers.select(provider_id, model_id) : std::optional(providers.current());
      if (!snapshot) return error(msg, id, -32012, "Model no longer available");
      if (jobs.size() >= 4) return error(msg, id, -32000, "Server busy");
      auto job = std::make_shared<Job>();
      if (!context.empty()) {
        const auto root = db.find(context);
        if (!root || root->context != context)
          return error(msg, id, -32001, "Conversation not found");
        for (auto& [task_id, running] : jobs)
          if (running->record.context == context)
            return error(msg, id, -32011, "A turn is already running in this conversation");
        job->history = db.history(context, {}, true).turns;
      }
      job->record = db.insert(key, prompt, context, *snapshot);
      existing = job->record;
      jobs.emplace(existing->id, job);
      huxerui::UseApplicationTaskScope().Launch(work(job, std::move(*snapshot)));
    }
    if (!immediate && existing->active())
      return wait_for_result(msg, id, *jobs.at(existing->id), true);
    reply(msg, id, *existing, true);
  }

  Json parse(Message* msg) {
    auto* body = soup_server_message_get_request_body(msg);
    if (!body->length) return Json::value_t::discarded;
    bool deep = false;
    auto doc = Json::parse(body->data, body->data + body->length,
      [&](int depth, Json::parse_event_t, Json&) { if (depth > 32) deep = true; return !deep; }, false);
    if (deep) return Json::value_t::discarded;
    return doc;
  }

  huxerui::Task<void> probe(std::shared_ptr<Message> msg, Provider provider, bool listing) {
    Json result;
    try {
      if (listing) {
        result = co_await discover(provider);
      } else {
        Job job;
        job.record.prompt = "Reply only with OK.";
        co_await run(cfg, provider, job, true);
        if (job.record.state == "COMPLETED") result["success"] = true;
        else result["error"] = job.record.output.empty() ? "测试失败，请检查配置。" : job.record.output;
      }
    } catch (const InvalidProvider& e) { result["error"] = e.what(); }
    catch (...) { result["error"] = "连接失败，请检查供应商、网络和模型设置。"; }
    send(msg.get(), result.contains("error") ? 422 : 200, result.dump());
    soup_server_message_unpause(msg.get());
    --probes;
    if (stopping && jobs.empty() && !probes) g_main_loop_quit(loop);
  }

  void configure(Message* msg) {
    auto data = parse(msg);
    auto action = field(data, "action");
    try {
      if (action == "models" || action == "test") {
        if (probes >= 2) throw InvalidProvider("已有测试在进行，请稍后重试。");
        auto p = providers.draft(data, action == "models");
        g_object_ref(msg);
        auto ref = std::shared_ptr<Message>(msg, g_object_unref);
        soup_server_message_pause(msg);
        ++probes;
        huxerui::UseApplicationTaskScope().Launch(probe(ref, std::move(p), action == "models"));
        return;
      }
      if (action == "save") providers.save(providers.draft(data, false));
      else if (action == "delete") providers.remove(field(data, "id"));
      else throw InvalidProvider("无效的供应商操作。");
      send(msg, 200, providers.summary().dump());
    } catch (const InvalidProvider& e) {
      send(msg, 400, Json{{"error", e.what()}}.dump());
    }
  }

  void rpc(Message* msg) {
    auto doc = parse(msg);
    if (doc.is_discarded()) return error(msg, nullptr, -32700, "Invalid JSON");
    if (!doc.contains("id") || (!doc["id"].is_string() && !doc["id"].is_number_integer()) ||
        field(doc,"jsonrpc") != "2.0" || field(doc,"method").empty())
      return error(msg, nullptr, -32600, "Invalid request");
    const auto& id = doc.at("id");
    if (get(msg, "A2A-Version") != "1.0") return error(msg, id, -32009, "Use A2A-Version 1.0");
    const auto method = field(doc, "method");
    if (method != "SendMessage" && method != "GetTask" && method != "CancelTask")
      return error(msg, id, -32601, "Unknown method");
    if (!doc.contains("params") || !doc.at("params").is_object())
      return error(msg, id, -32602, "Missing params");
    const auto& params = doc.at("params");
    if (method == "SendMessage") return submit(msg, id, params);
    auto key = field(params, "id");
    if (key.empty()) return error(msg, id, -32602, "Missing task ID");
    auto record = db.find(key);
    if (!record) return error(msg, id, -32001, "Task not found");
    if (method == "CancelTask") {
      if (!record->active()) return error(msg, id, -32002, "Task not cancelable");
      auto& job = *jobs.at(key);
      job.cancel = true;
      return wait_for_result(msg, id, job, false);
    }
    reply(msg, id, *record, false);
  }

  void route(Message* msg, std::string_view path, GHashTable* query) {
    header(msg, "Cache-Control", "no-store");
    header(msg, "X-Content-Type-Options", "nosniff");
    header(msg, "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (stopping) return send(msg, 503);
    const std::string_view method = soup_server_message_get_method(msg);
    const auto origin = get(msg, "Origin");
    const bool discovery = path == "/.well-known/agent-card.json";
    if (!origin.empty() && (path == "/rpc" || discovery) && origin == cfg.web_origin) {
      header(msg, "Access-Control-Allow-Origin", cfg.web_origin.c_str());
      header(msg, "Vary", "Origin");
      header(msg, "Access-Control-Allow-Methods", "GET, POST, OPTIONS");
      header(msg, "Access-Control-Allow-Headers", "Authorization, Content-Type, A2A-Version");
      if (method == "OPTIONS") return send(msg, 204);
    } else if (!origin.empty() && origin != cfg.origin) return send(msg, 403);
    if (method == "GET") {
      if (discovery) return send(msg, 200, card(cfg).dump());
      if (path == "/") return send(msg, 200, web::html, "text/html; charset=utf-8");
      if (path == "/app.js") return send(msg, 200, web::js, "text/javascript; charset=utf-8");
      if (path == "/app.css") return send(msg, 200, web::css, "text/css; charset=utf-8");
    }
    constexpr std::string_view conversations = "/api/conversations/";
    const bool grouped = path == "/api/conversations";
    const bool reading = method == "GET" && (path == "/api/tasks" || path.starts_with("/api/tasks/") ||
                                              grouped || path.starts_with(conversations));
    const bool settings = path == "/api/providers" && (method == "GET" || method == "POST");
    if (!reading && !settings && !(method == "POST" && path == "/rpc")) return send(msg, 404);
    auto auth = get(msg, "Authorization");
    const bool admin = authorized(auth, cfg.admin.empty() ? cfg.token : cfg.admin);
    const bool can_submit = admin || authorized(auth, cfg.token);
    if (!can_submit && !(reading && authorized(auth, cfg.viewer))) {
      header(msg, "WWW-Authenticate", "Bearer");
      return send(msg, 401);
    }
    if (settings && (!admin || cfg.demo)) return send(msg, 403);
    if (settings && method == "GET") return send(msg, 200, providers.summary().dump());
    if (!reading) {
      const char* type = soup_message_headers_get_content_type(soup_server_message_get_request_headers(msg), nullptr);
      if (!type || g_ascii_strcasecmp(type, "application/json") != 0) return send(msg, 415);
      if (settings) return configure(msg);
      return rpc(msg);
    }
    if (path.starts_with(conversations)) {
      const auto* before = query ? static_cast<const char*>(g_hash_table_lookup(query, "before")) : nullptr;
      auto page = db.history(std::string(path.substr(conversations.size())), before ? before : "", false);
      if (page.turns.empty()) return send(msg, 404);
      Json turns = Json::array();
      for (auto& turn : page.turns) turns.push_back(view(turn));
      return send(msg, 200, Json{{"turns",std::move(turns)}, {"more",page.more}}.dump());
    }
    if (path == "/api/tasks" || grouped) {
      Json tasks = Json::array();
      for (auto& record : db.recent(grouped)) {
        auto item = view(record);
        if (grouped && can_submit && !record.provider.empty())
          item["choice"] = {{"providerId",record.provider}, {"model",record.model}};
        tasks.push_back(std::move(item));
      }
      Json result{{"demo", cfg.demo}, {"canSubmit",can_submit},
        {"canConfigure", admin && !cfg.demo}, {"configured", cfg.demo || !providers.current().id.empty()},
        {"model", can_submit ? providers.current().model : ""}, {grouped ? "conversations" : "tasks",std::move(tasks)}};
      if (grouped && can_submit && !cfg.demo) result["catalog"] = providers.summary(false);
      return send(msg, 200, result.dump());
    }
    auto record = db.find(std::string(path.substr(11)));
    if (!record) return send(msg, 404);
    send(msg, 200, view(*record).dump());
  }
};
} // namespace

int serve(const Config& config) {
  auto loop = std::unique_ptr<GMainLoop, decltype(&g_main_loop_unref)>(
      g_main_loop_new(nullptr, false), g_main_loop_unref);
  Server server{config, Store(config.db), Providers(config), loop.get()};
  auto http = std::unique_ptr<SoupServer, decltype(&g_object_unref)>(
      soup_server_new(nullptr, nullptr), g_object_unref);
  soup_server_add_early_handler(http.get(), nullptr, [](SoupServer*, Message* msg, const char*, GHashTable*, void*) {
    auto* headers = soup_server_message_get_request_headers(msg);
    if (soup_message_headers_get_encoding(headers) == SOUP_ENCODING_CHUNKED ||
        soup_message_headers_get_content_length(headers) > static_cast<goffset>(max_body)) {
      header(msg, "Connection", "close");
      send(msg, 413);
    }
  }, nullptr, nullptr);
  soup_server_add_handler(http.get(), nullptr, [](SoupServer*, Message* msg, const char* path, GHashTable* query, void* data) {
    try { static_cast<Server*>(data)->route(msg, path, query); }
    catch (...) { send(msg, 500); }
  }, &server, nullptr);
  if (!soup_server_listen_local(http.get(), config.port, SOUP_SERVER_LISTEN_IPV4_ONLY, nullptr))
    throw std::runtime_error("Cannot listen on loopback port " + std::to_string(config.port));
  auto stop = [](void* data) -> gboolean {
    static_cast<Server*>(data)->shutdown();
    return G_SOURCE_CONTINUE;
  };
  auto term = g_unix_signal_add(SIGTERM, stop, &server);
  auto interrupt = g_unix_signal_add(SIGINT, stop, &server);
  std::cout << "Ami " << (config.demo ? "(echo) " : "") << config.origin
            << " listening on 127.0.0.1:" << config.port << std::endl;
  g_main_loop_run(loop.get());
  g_source_remove(term);
  g_source_remove(interrupt);
  soup_server_disconnect(http.get());
  return server.exit_code;
}
} // namespace ami
