#include "providers.h"
#include <huxerui/http.h>
#include <glib.h>
#include <algorithm>
#include <filesystem>
#include <fstream>
#include <set>

namespace ami {
namespace {
using Json = nlohmann::json;

bool clean(std::string_view s, size_t max) {
  return !s.empty() && s.size() <= max && s.find_first_not_of(' ') != s.npos &&
    std::ranges::none_of(s, [](unsigned char c) { return c < 32 || c == 127; });
}

std::string normalize(std::string url) {
  if (!clean(url, 2048) || url.find_first_of(" \\?#") != url.npos)
    throw InvalidProvider("请填写不含查询参数和片段的 API 根地址。");
  auto uri = std::unique_ptr<GUri, decltype(&g_uri_unref)>(
      g_uri_parse(url.c_str(), G_URI_FLAGS_NONE, nullptr), g_uri_unref);
  if (!uri || !g_uri_get_host(uri.get()) || !*g_uri_get_host(uri.get()) || g_uri_get_userinfo(uri.get()))
    throw InvalidProvider("API 根地址无效，请检查主机名并移除登录信息。");
  std::string_view host = g_uri_get_host(uri.get());
  if (!url.starts_with("https://") && !(url.starts_with("http://") &&
      (host == "127.0.0.1" || host == "localhost" || host == "::1")))
    throw InvalidProvider("请使用 HTTPS。服务器本机模型可使用回环 HTTP 地址。");
  auto path = url.find('/', url.find("://") + 3);
  if (path == url.npos) return url;
  while (url.ends_with('/')) url.pop_back();
  if (url.ends_with(":streamGenerateContent") || url.ends_with(":generateContent")) {
    auto models = url.rfind("/models/");
    if (models != url.npos && models >= path) url.resize(models);
  }
  for (std::string_view suffix : {"/chat/completions", "/responses", "/messages", "/interactions", "/models"}) {
    if (url.ends_with(suffix) && url.size() - suffix.size() >= path) {
      url.resize(url.size() - suffix.size());
      break;
    }
  }
  return url;
}

void check_key(const Config& cfg, const std::string& key) {
  if (key.empty()) return;
  if (!clean(key, 4096) || key.contains(' ') ||
      key == cfg.token || key == cfg.viewer || key == cfg.admin)
    throw InvalidProvider("请使用独立的供应商 API 密钥，不可含空白字符。");
}
} // namespace

Providers::Providers(const Config& config) : cfg_(config) {
  if (cfg_.demo) return;
  if (cfg_.db != ":memory:") path_ = cfg_.db + ".providers.json";
  if (!path_.empty() && std::filesystem::exists(path_)) {
    try {
      auto doc = Json::parse(std::ifstream(path_));
      active_ = doc.at("active").get<std::string>();
      for (const auto& item : doc.at("providers")) {
        Provider p{item.at("id"), item.at("name"), item.at("baseUrl"), item.at("model"), item.at("apiKey")};
        p.protocol = item.value("protocol", "chat-completions");
        p.models = item.value("models", std::vector{p.model});
        check_key(cfg_, p.api_key);
        entries_.push_back(std::move(p));
      }
    } catch (...) { throw std::runtime_error("Cannot load private provider settings. Check the provider file and tokens."); }
    return;
  }
  // Before the first Web edit, keep following v0.1.0 environment settings.
  const char *model = std::getenv("AMI_MODEL"), *url = std::getenv("AMI_MODEL_BASE_URL");
  if (model && *model && url && *url) {
    auto key = std::getenv("AMI_MODEL_API_KEY");
    Provider legacy{"legacy", "原有配置", url, model, key ? key : ""};
    legacy.models = {model};
    while (legacy.base_url.ends_with('/')) legacy.base_url.pop_back();
    check_key(cfg_, legacy.api_key);
    validate_model(legacy);
    active_ = legacy.id;
    entries_.push_back(std::move(legacy));
  }
}

const Provider& Providers::current() const {
  static const Provider empty{};
  auto it = std::ranges::find(entries_, active_, &Provider::id);
  return it == entries_.end() ? empty : *it;
}

std::optional<Provider> Providers::select(const std::string& id, const std::string& model) const {
  auto it = std::ranges::find(entries_, id, &Provider::id);
  if (it == entries_.end() || std::ranges::find(it->models, model) == it->models.end()) return {};
  auto p = *it;
  p.model = model;
  return p;
}

Json Providers::summary(bool details) const {
  Json list = Json::array();
  for (auto& p : entries_) {
    Json row{{"id", p.id}, {"name", p.name}, {"model", p.model}, {"models", p.models}, {"protocol", p.protocol}};
    if (details) {
      row["baseUrl"] = p.base_url;
      row["hasKey"] = !p.api_key.empty();
    }
    list.push_back(std::move(row));
  }
  return {{"providers", list}, {"active", active_}};
}

Provider Providers::draft(const Json& data, bool listing) const {
  auto field = [&](const char* name) {
    if (!data.contains(name)) return std::string{};
    if (!data.at(name).is_string()) throw InvalidProvider("配置格式有误。");
    return data.at(name).get<std::string>();
  };
  Provider p{field("id"), field("name"), normalize(field("baseUrl")), field("model"), field("apiKey")};
  if (data.contains("protocol")) p.protocol = field("protocol");
  if (data.contains("clearKey") && !data.at("clearKey").is_boolean()) throw InvalidProvider("配置格式有误。");
  if (!p.id.empty()) {
    auto saved = std::ranges::find(entries_, p.id, &Provider::id);
    if (saved == entries_.end()) throw InvalidProvider("供应商已删除，请重新打开设置。");
    if (!data.contains("protocol")) p.protocol = saved->protocol;
    if (p.api_key.empty() && !data.value("clearKey", false) && !saved->api_key.empty()) {
      if (p.base_url != saved->base_url)
        throw InvalidProvider("地址已更改，请重新输入密钥或勾选清除密钥。");
      p.api_key = saved->api_key;
    }
  }
  check_key(cfg_, p.api_key);
  if (p.protocol != "chat-completions" && p.protocol != "responses" && p.protocol != "messages" &&
      p.protocol != "generate-content" && p.protocol != "interactions")
    throw InvalidProvider("请选择支持的 API 协议。");
  if (!listing) {
    auto add = [&](std::string id) {
      if ((p.protocol == "generate-content" || p.protocol == "interactions") && id.starts_with("models/"))
        id.erase(0, 7);
      if (!clean(id, 256)) throw InvalidProvider("请填写模型 ID。");
      if (std::ranges::find(p.models, id) != p.models.end()) return;
      if (p.models.size() >= 128) throw InvalidProvider("每个供应商最多保存 128 个模型。");
      p.model = id;
      try { validate_model(p); }
      catch (...) { throw InvalidProvider("请检查 API 地址、协议和模型 ID。"); }
      p.models.push_back(std::move(id));
    };
    add(p.model);
    if (data.contains("models")) {
      if (!data.at("models").is_array()) throw InvalidProvider("模型列表格式有误。");
      for (auto& id : data.at("models")) {
        if (!id.is_string()) throw InvalidProvider("模型 ID 格式有误。");
        add(id.get<std::string>());
      }
    }
    p.model = p.models.front();
  }
  return p;
}

void Providers::save(Provider p) {
  if (!clean(p.name, 128)) throw InvalidProvider("请填写供应商名称，最长 128 字节。");
  auto entries = entries_;
  if (p.id.empty()) {
    if (entries.size() >= 32) throw InvalidProvider("最多保存 32 个供应商。");
    std::unique_ptr<char, decltype(&g_free)> id(g_uuid_string_random(), g_free);
    p.id = id.get();
    entries.push_back(p);
  } else {
    auto saved = std::ranges::find(entries, p.id, &Provider::id);
    if (saved == entries.end()) throw InvalidProvider("供应商不存在，请重新打开设置。");
    *saved = p;
  }
  commit(std::move(entries), p.id);
}

void Providers::remove(const std::string& id) {
  auto entries = entries_;
  if (!std::erase_if(entries, [&](auto& p) { return p.id == id; }))
    throw InvalidProvider("供应商不存在，请重新打开设置。");
  commit(std::move(entries), active_ == id ? "" : active_);
}

void Providers::commit(std::vector<Provider> providers, std::string active) {
  if (!path_.empty()) {
    Json list = Json::array();
    for (auto& p : providers)
      list.push_back({{"id", p.id}, {"name", p.name}, {"model", p.model},
                      {"protocol", p.protocol}, {"models", p.models},
                      {"baseUrl", p.base_url}, {"apiKey", p.api_key}});
    auto text = Json{{"active", active}, {"providers", list}}.dump();
    auto flags = GFileSetContentsFlags(G_FILE_SET_CONTENTS_CONSISTENT | G_FILE_SET_CONTENTS_DURABLE);
    if (!g_file_set_contents_full(path_.c_str(), text.data(), text.size(), flags, 0600, nullptr))
      throw InvalidProvider("保存失败，请检查服务器数据目录权限和磁盘空间。");
  }
  entries_ = std::move(providers);
  active_ = std::move(active);
}

huxerui::Task<Json> discover(const Provider& p) {
  huxerui::HttpClient client;
  huxerui::HttpRequest req{.url = p.base_url + "/models", .timeout = std::chrono::seconds(8),
    .max_response_bytes = 4 * 1024 * 1024, .redirect_policy = huxerui::HttpRedirectPolicy::Manual};
  req.headers.push_back({"Accept", "application/json"});
  const bool gemini = p.protocol == "generate-content" || p.protocol == "interactions";
  if (p.protocol == "messages") {
    req.headers.push_back({"anthropic-version", "2023-06-01"});
    if (!p.api_key.empty()) req.headers.push_back({"x-api-key", p.api_key});
  } else if (!p.api_key.empty()) {
    if (gemini) req.headers.push_back({"x-goog-api-key", p.api_key});
    else req.headers.push_back({"Authorization", "Bearer " + p.api_key});
  }
  auto sent = co_await client.SendAsync(std::move(req));
  if (!sent.Succeeded()) throw InvalidProvider("无法连接供应商，请检查地址和网络。");
  auto response = std::move(sent).Value();
  if (response.StatusCode() == 401 || response.StatusCode() == 403)
    throw InvalidProvider("访问被拒绝，请检查密钥和权限。");
  std::set<std::string> ids;
  if (response.StatusCode() == 200) {
    auto body = co_await response.ReadStringAsync();
    if (body.Succeeded()) {
      auto doc = Json::parse(body.Value(), nullptr, false);
      auto items = doc.find("data");
      if (items == doc.end()) items = doc.find("models");
      if (doc.is_array() || (items != doc.end() && items->is_array())) {
        for (const auto& item : doc.is_array() ? doc : *items) {
          auto field = item.is_string() ? &item : item.contains("id") ? &item.at("id") :
                       item.contains("name") ? &item.at("name") : nullptr;
          if (!field || !field->is_string()) continue;
          auto id = field->get<std::string>();
          if (gemini && id.starts_with("models/")) id.erase(0, 7);
          if (clean(id, 256) && (p.api_key.empty() || !id.contains(p.api_key))) ids.insert(id);
          if (ids.size() >= 2000) break;
        }
      }
    }
  }
  if (ids.empty()) throw InvalidProvider("未获取到模型列表，可直接填写模型 ID。");
  co_return Json{{"models", ids}};
}
} // namespace ami
