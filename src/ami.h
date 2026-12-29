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
  std::string origin, web_origin, token, viewer, db;
  std::string model, base_url, api_key, instructions;
  bool demo;
};

struct Record {
  std::string id, prompt, state, output, created, updated;
  bool active() const { return state == "WORKING"; }
};

class Store {
public:
  explicit Store(const std::string& path);
  Record insert(const std::string& message, const std::string& prompt);
  void finish(const Record& record);
  std::optional<Record> find(const std::string& key, bool by_message = false);
  std::vector<Record> recent();
private:
  std::shared_ptr<sqlite3> db_;
};

struct Job {
  Record record;
  bool cancel = false;
  std::vector<std::function<void(const Record&)>> waiting;
};

void validate_model(const Config& config);
huxerui::Task<void> run(const Config& config, Job& job);
int serve(const Config& config);
} // namespace ami
