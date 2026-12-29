#include "ami.h"
#include <glib.h>
#include <sqlite3.h>
#include <stdexcept>

namespace ami {
namespace {
void check(int rc) {
  if (rc != SQLITE_OK) throw std::runtime_error(sqlite3_errstr(rc));
}

class Query {
public:
  Query(sqlite3* db, const char* sql, std::initializer_list<std::string_view> args = {}) {
    sqlite3_stmt* stmt = nullptr;
    check(sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr));
    stmt_.reset(stmt);
    int index = 1;
    for (auto arg : args)
      check(sqlite3_bind_text(stmt, index++, arg.data(), arg.size(), SQLITE_TRANSIENT));
  }

  bool next() {
    int rc = sqlite3_step(stmt_.get());
    if (rc == SQLITE_ROW) return true;
    if (rc != SQLITE_DONE) check(rc);
    return false;
  }

  Record read() {
    auto field = [&](int col) {
      auto text = reinterpret_cast<const char*>(sqlite3_column_text(stmt_.get(), col));
      return std::string(text, sqlite3_column_bytes(stmt_.get(), col));
    };
    return {field(0), field(1), field(2), field(3), field(4), field(5)};
  }
private:
  std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> stmt_{nullptr, sqlite3_finalize};
};
} // namespace

Store::Store(const std::string& path) {
  sqlite3* db = nullptr;
  int rc = sqlite3_open_v2(path.c_str(), &db,
      SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_NOFOLLOW, nullptr);
  db_.reset(db, sqlite3_close);
  check(rc);
  // One owner per database. Only recover interrupted runs after acquiring the lock.
  check(sqlite3_exec(db, R"sql(
    PRAGMA locking_mode=EXCLUSIVE;
    BEGIN EXCLUSIVE;
    CREATE TABLE IF NOT EXISTS tasks(
      id TEXT UNIQUE NOT NULL, message TEXT UNIQUE NOT NULL, prompt TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'WORKING', output TEXT NOT NULL DEFAULT '',
      created TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
      updated TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
    UPDATE tasks SET state='FAILED', output='服务重启，任务已中断。',
      updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE state='WORKING';
    COMMIT;
  )sql", nullptr, nullptr, nullptr));
}

Record Store::insert(const std::string& message, const std::string& prompt) {
  std::unique_ptr<char, decltype(&g_free)> id(g_uuid_string_random(), g_free);
  Query(db_.get(), "INSERT INTO tasks(id,message,prompt) VALUES(?,?,?)",
        {id.get(), message, prompt}).next();
  return find(id.get()).value();
}

void Store::finish(const Record& record) {
  Query(db_.get(), "UPDATE tasks SET state=?,output=?,updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') "
                   "WHERE id=?", {record.state, record.output, record.id}).next();
}

std::optional<Record> Store::find(const std::string& key, bool by_message) {
  Query query(db_.get(), by_message
    ? "SELECT id,prompt,state,output,created,updated FROM tasks WHERE message=?"
    : "SELECT id,prompt,state,output,created,updated FROM tasks WHERE id=?", {key});
  if (!query.next()) return {};
  return query.read();
}

std::vector<Record> Store::recent() {
  Query query(db_.get(), "SELECT id,substr(prompt,1,96),state,'',created,updated FROM tasks "
                         "ORDER BY rowid DESC LIMIT 100");
  std::vector<Record> rows;
  while (query.next()) rows.push_back(query.read());
  return rows;
}
} // namespace ami
