#pragma once
#include <huxerui/app.h>
#include <glib.h>

// HuxerUI 0.9.7 exports its Linux HTTP factory but omits the declaration
// from the installed SDK. Keep this single platform ABI dependency here.
namespace huxerui::detail {
std::shared_ptr<HttpTransport> CreateLinuxHttpTransport();
}

namespace ami {
class Host final : public huxerui::Runtime {
public:
  explicit Host(const huxerui::Application& app) : Runtime(post) {
    InitializeApplication(app, std::nullopt);
  }
  ~Host() override { Retire(); }
private:
  static void post(std::function<void()> fn) {
    // Dispatch must always be queued, even on the owning thread.
    using Callback = std::function<void()>;
    g_idle_add_full(G_PRIORITY_DEFAULT, [](void* data) -> gboolean {
      (*static_cast<Callback*>(data))();
      return G_SOURCE_REMOVE;
    }, new Callback(std::move(fn)), [](void* data) { delete static_cast<Callback*>(data); });
  }
  std::shared_ptr<huxerui::detail::HttpTransport> CreateHttpTransport() override {
    return huxerui::detail::CreateLinuxHttpTransport();
  }
  void OnRuntimeStopped() override {}
};

} // namespace ami
