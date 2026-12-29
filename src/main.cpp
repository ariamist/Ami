#include "ami.h"
#include "host.h"
#include <sys/stat.h>
#include <charconv>
#include <iostream>
#include <regex>

namespace {
std::string env(const char* name, std::string fallback = {}) {
  const char* value = std::getenv(name);
  return value && *value ? value : fallback;
}

std::string origin(std::string value) {
  if (value.ends_with('/')) value.pop_back();
  static const std::regex allowed(
    R"(^(https://[a-zA-Z0-9.-]+|http://(localhost|127\.0\.0\.1))(:[0-9]{1,5})?$)");
  if (!std::regex_match(value, allowed))
    throw std::runtime_error("Expected an HTTPS origin or loopback HTTP origin without a path");
  return value;
}

ami::Config settings(bool demo) {
  auto port = env("AMI_PORT", "8765");
  int number = 0;
  auto [ptr, ec] = std::from_chars(port.data(), port.data() + port.size(), number);
  if (ec != std::errc{} || ptr != port.data() + port.size() || number < 1 || number > 65535)
    throw std::runtime_error("Invalid AMI_PORT");
  ami::Config config{
    .port = number, .origin = origin(env("AMI_PUBLIC_URL", "http://127.0.0.1:" + port)),
    .web_origin = env("AMI_WEB_ORIGIN"), .token = env("AMI_TOKEN"), .viewer = env("AMI_VIEW_TOKEN"),
    .admin = env("AMI_ADMIN_TOKEN"), .db = env("AMI_DB", demo ? "demo.sqlite" : "ami.sqlite"),
    .instructions = env("AMI_INSTRUCTIONS", "You are Ami. Answer the assigned task in the user's language."),
    .demo = demo};
  if (!config.web_origin.empty()) config.web_origin = origin(config.web_origin);
  if (config.token.empty() || config.token.find_first_of(" \t\r\n") != std::string::npos ||
      config.viewer.find_first_of(" \t\r\n") != std::string::npos || config.token == config.viewer)
    throw std::runtime_error("Set AMI_TOKEN and optionally a distinct AMI_VIEW_TOKEN (no whitespace)");
  if (!config.admin.empty() && (config.admin == config.token || config.admin == config.viewer ||
      config.admin.find_first_of(" \t\r\n") != std::string::npos))
    throw std::runtime_error("Set AMI_ADMIN_TOKEN to a separate token without whitespace");
  return config;
}
} // namespace

int main(int argc, char** argv) {
  const bool demo = argc == 2 && std::string_view(argv[1]) == "--demo";
  if (argc > 1 && !demo) {
    std::cout << "Usage: ami [--demo]\nSet AMI_TOKEN and configure model providers in the Web UI.\n";
    return std::string_view(argv[1]) == "--help" ? 0 : 2;
  }
  try {
    umask(0077);
    auto config = settings(demo);
    huxerui::Application app{[]() -> huxerui::View { return {}; }};
    ami::Host host(app);
    return ami::serve(config);
  } catch (const std::exception& e) {
    std::cerr << "Ami: " << e.what() << '\n';
    return 1;
  }
}
