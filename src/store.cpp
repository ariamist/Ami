#include "ami.h"
#include <glib.h>
#include <algorithm>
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
    return {field(0), field(1), field(2), field(3), field(4), field(5), field(6), field(7), field(8)};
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
  )sql", nullptr, nullptr, nullptr));
  // Existing one-shot tasks become the first turn of separate conversations.
  if (!Query(db, "SELECT 1 FROM pragma_table_info('tasks') WHERE name='context'").next())
    check(sqlite3_exec(db, "ALTER TABLE tasks ADD COLUMN context TEXT", nullptr, nullptr, nullptr));
  if (!Query(db, "SELECT 1 FROM pragma_table_info('tasks') WHERE name='provider'").next())
    check(sqlite3_exec(db, "ALTER TABLE tasks ADD COLUMN provider TEXT NOT NULL DEFAULT '';"
                          "ALTER TABLE tasks ADD COLUMN model TEXT NOT NULL DEFAULT '';", nullptr, nullptr, nullptr));
  check(sqlite3_exec(db, R"sql(
    UPDATE tasks SET context=id WHERE context IS NULL;
    CREATE INDEX IF NOT EXISTS tasks_by_context ON tasks(context);
    UPDATE tasks SET state='FAILED', output='服务重启，任务已中断。',
      updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE state='WORKING';
    COMMIT;
  )sql", nullptr, nullptr, nullptr));
}

Record Store::insert(const std::string& message, const std::string& prompt, const std::string& context,
                     const Provider& provider) {
  std::unique_ptr<char, decltype(&g_free)> id(g_uuid_string_random(), g_free);
  Query(db_.get(), "INSERT INTO tasks(id,message,prompt,context,provider,model) VALUES(?,?,?,?,?,?)",
        {id.get(), message, prompt, context.empty() ? std::string_view(id.get()) : std::string_view(context),
         provider.id, provider.model}).next();
  return find(id.get()).value();
}

void Store::finish(const Record& record) {
  Query(db_.get(), "UPDATE tasks SET state=?,output=?,updated=strftime('%Y-%m-%dT%H:%M:%fZ','now') "
                   "WHERE id=?", {record.state, record.output, record.id}).next();
}

std::optional<Record> Store::find(const std::string& key, bool by_message) {
  Query query(db_.get(), by_message
    ? "SELECT id,prompt,state,output,created,updated,context,provider,model FROM tasks WHERE message=?"
    : "SELECT id,prompt,state,output,created,updated,context,provider,model FROM tasks WHERE id=?", {key});
  if (!query.next()) return {};
  return query.read();
}

std::vector<Record> Store::recent(bool grouped) {
  // The first message names a conversation. Its latest turn supplies status and ordering.
  Query query(db_.get(), grouped ? R"sql(
    SELECT t.id,substr(root.prompt,1,96),t.state,'',t.created,t.updated,t.context,t.provider,t.model
    FROM (SELECT max(rowid) AS last FROM tasks GROUP BY context ORDER BY last DESC LIMIT 100) AS c
    JOIN tasks t ON t.rowid=c.last JOIN tasks root ON root.id=t.context
    ORDER BY t.rowid DESC
  )sql" : "SELECT id,substr(prompt,1,96),state,'',created,updated,context,provider,model FROM tasks "
          "ORDER BY rowid DESC LIMIT 100");
  std::vector<Record> rows;
  while (query.next()) rows.push_back(query.read());
  return rows;
}

History Store::history(const std::string& context, const std::string& before, bool for_model) {
  // Page by an immutable task ID. Concurrent appends cannot shift an older page.
  Query query(db_.get(), R"sql(
    SELECT id,prompt,state,output,created,updated,context,provider,model FROM tasks
    WHERE context=?1 AND (?2='' OR rowid < (SELECT rowid FROM tasks WHERE id=?2 AND context=?1))
      AND (?3='all' OR state='COMPLETED')
    ORDER BY rowid DESC
  )sql", {context, before, for_model ? "completed" : "all"});
  History page;
  size_t remaining = for_model ? 256 * 1024 : 1024 * 1024;
  while (query.next()) {
    auto turn = query.read();
    const auto bytes = turn.prompt.size() + turn.output.size();
    if (page.turns.size() >= (for_model ? 16u : 30u) || bytes > remaining) {
      page.more = true;
      break;
    }
    remaining -= bytes;
    page.turns.push_back(std::move(turn));
  }
  std::ranges::reverse(page.turns);
  return page;
}
} // namespace ami
