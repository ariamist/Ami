#include "host.h"
#include "config/cloud.h"
#include <iostream>

using namespace ariamist;
using namespace std::chrono_literals;

huxerui::Task<void> verify(std::string origin, std::string token, GMainLoop* loop, int& code) {
  try {
    auto agent = co_await DiscoverAgent(origin);
    if (agent.endpoint != origin + "/rpc") throw std::runtime_error("discovery");
    auto task = co_await RequestAgent(agent, token, CloudAction::Send, "来自 Ariamist 的任务");
    if (task.status != CloudStatus::Working) throw std::runtime_error("submit");
    for (int i = 0; i < 40 && task.status == CloudStatus::Working; ++i) {
      co_await huxerui::Delay(100ms);
      task = co_await RequestAgent(agent, token, CloudAction::Poll, task.id);
    }
    if (task.status != CloudStatus::Completed || task.text != "Echo: 来自 Ariamist 的任务")
      throw std::runtime_error("poll");
    task = co_await RequestAgent(agent, token, CloudAction::Send, "取消");
    task = co_await RequestAgent(agent, token, CloudAction::Cancel, task.id);
    if (task.status != CloudStatus::Canceled) throw std::runtime_error("cancel");
    code = 0;
  } catch (const std::exception& e) {
    std::cerr << "Ariamist integration failed: " << e.what() << '\n';
  }
  g_main_loop_quit(loop);
}

int main(int argc, char** argv) {
  if (argc != 2 || !std::getenv("AMI_TOKEN")) return 2;
  huxerui::Application app{[]() -> huxerui::View { return {}; }};
  ami::Host host(app);
  auto* loop = g_main_loop_new(nullptr, false);
  int code = 1;
  huxerui::UseApplicationTaskScope().Launch(verify(argv[1], std::getenv("AMI_TOKEN"), loop, code));
  g_main_loop_run(loop);
  g_main_loop_unref(loop);
  return code;
}
