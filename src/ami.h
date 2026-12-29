#pragma once
#include <huxerui/task.h>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

struct sqlite3;
namespace ami {
struct Config {
  int port;
  std::string origin, web_origin, token, viewer, admin, db;
  std::string instructions;
  bool demo;
};

struct Provider {
  std::string id, name, base_url, model, api_key;
  std::string protocol = "chat-completions";
  std::vector<std::string> models;
};

struct Record {
  std::string id, prompt, state, output, created, updated, context, provider, model;
  bool active() const { return state == "WORKING"; }
};

struct History {
  std::vector<Record> turns;
  bool more = false;
};

class Store {
public:
  explicit Store(const std::string& path);
  Record insert(const std::string& message, const std::string& prompt, const std::string& context,
                const Provider& provider);
  void finish(const Record& record);
  std::optional<Record> find(const std::string& key, bool by_message = false);
  std::vector<Record> recent(bool grouped);
  History history(const std::string& context, const std::string& before, bool for_model);
private:
  std::shared_ptr<sqlite3> db_;
};

struct Job {
  Record record;
  std::vector<Record> history;
  bool cancel = false;
  std::vector<std::function<void(const Record&)>> waiting;
};

void validate_model(const Provider& provider);
huxerui::Task<void> run(const Config& config, const Provider& provider, Job& job, bool testing = false);
int serve(const Config& config);
} // namespace ami
