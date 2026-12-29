#pragma once
#include "ami.h"
#include <nlohmann/json.hpp>
#include <stdexcept>

namespace ami {
// Only validation errors with fixed messages may be sent to the browser.
struct InvalidProvider : std::runtime_error {
  using std::runtime_error::runtime_error;
};

class Providers {
public:
  explicit Providers(const Config& config);
  const Provider& current() const;
  nlohmann::json summary(bool details = true) const;
  std::optional<Provider> select(const std::string& id, const std::string& model) const;
  Provider draft(const nlohmann::json& data, bool listing) const;
  void save(Provider provider);
  void remove(const std::string& id);
private:
  void commit(std::vector<Provider> providers, std::string active);
  const Config& cfg_;
  std::string path_, active_;
  std::vector<Provider> entries_;
};

huxerui::Task<nlohmann::json> discover(const Provider& provider);
} // namespace ami
