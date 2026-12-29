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
    .db = env("AMI_DB", demo ? "demo.sqlite" : "ami.sqlite"),
    .model = env("AMI_MODEL"), .base_url = env("AMI_MODEL_BASE_URL"),
    .api_key = env("AMI_MODEL_API_KEY"),
    .instructions = env("AMI_INSTRUCTIONS", "You are Ami. Answer the assigned task in the user's language."),
    .demo = demo};
  if (!config.web_origin.empty()) config.web_origin = origin(config.web_origin);
  if (config.token.empty() || config.token.find_first_of(" \t\r\n") != std::string::npos ||
      config.viewer.find_first_of(" \t\r\n") != std::string::npos || config.token == config.viewer)
    throw std::runtime_error("Set AMI_TOKEN and optionally a distinct AMI_VIEW_TOKEN (no whitespace)");
  if (!demo && (config.model.empty() || config.base_url.empty()))
    throw std::runtime_error("Set AMI_MODEL and AMI_MODEL_BASE_URL or use --demo");
  if (!demo && !config.api_key.empty() && (config.api_key == config.token || config.api_key == config.viewer))
    throw std::runtime_error("Use separate credentials for Ami and the model provider");
  return config;
}
} // namespace

int main(int argc, char** argv) {
  const bool demo = argc == 2 && std::string_view(argv[1]) == "--demo";
  if (argc > 1 && !demo) {
    std::cout << "Usage: ami [--demo]\nSet AMI_TOKEN, AMI_MODEL, AMI_MODEL_BASE_URL and optionally AMI_MODEL_API_KEY.\n";
    return std::string_view(argv[1]) == "--help" ? 0 : 2;
  }
  try {
    umask(0077);
    auto config = settings(demo);
    huxerui::Application app{[]() -> huxerui::View { return {}; }};
    ami::Host host(app);
    ami::validate_model(config);
    return ami::serve(config);
  } catch (const std::exception& e) {
    std::cerr << "Ami: " << e.what() << '\n';
    return 1;
  }
}
