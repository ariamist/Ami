#include "ami.h"
#include <huxerui/agentkit/runtime.h>
#include <huxerui/agentkit/providers.h>
#include <stdexcept>

namespace ami {
namespace {
using namespace std::chrono_literals;
namespace kit = huxerui::agentkit;
using huxerui::Delay;
using huxerui::Task;

template<class T>
T take(kit::AgentResult<T> result) {
  if (!result.Succeeded()) throw std::runtime_error("AgentKit operation failed");
  return std::move(result).Value();
}

// The offline provider follows the same AgentKit session and cancellation path.
class EchoStream final : public kit::ModelTurnStream {
public:
  explicit EchoStream(std::string text) : text_(std::move(text)) {}
  kit::Async<std::optional<kit::ModelEvent>> ReadAsync() override {
    using Reply = kit::AgentResult<std::optional<kit::ModelEvent>>;
    if (step_++ == 0) {
      for (int i = 0; i < 24; ++i) {
        co_await Delay(50ms);
        if (step_ != 1) co_return Reply::Success(std::nullopt);
      }
      co_return Reply::Success(kit::ModelEvent{kit::ModelTextDelta{.utf8 = "Echo: " + text_}});
    }
    if (step_ == 2)
      co_return Reply::Success(kit::ModelEvent{kit::ModelFinished{.reason = kit::ModelFinishReason::Completed}});
    co_return Reply::Success(std::nullopt);
  }
  kit::Async<kit::ModelStopOutcome> StopAsync() override {
    step_ = 2;
    co_return kit::AgentResult<kit::ModelStopOutcome>::Success(kit::ModelStopOutcome::LocalStopped);
  }
private:
  std::string text_;
  int step_ = 0;
};

class Echo final : public kit::ModelProvider {
public:
  kit::ModelCapabilities Capabilities() const override { return {.text_stream = true}; }
  kit::Async<std::unique_ptr<kit::ModelTurnStream>> StartTurnAsync(kit::ModelTurnRequest turn) override {
    std::string prompt;
    for (auto& item : turn.items) {
      auto* part = std::get_if<kit::ModelContent>(&item);
      if (part && part->role == kit::ModelContent::Role::User)
        prompt = std::get<std::string>(part->body);
    }
    co_return kit::AgentResult<std::unique_ptr<kit::ModelTurnStream>>::Success(
        std::make_unique<EchoStream>(std::move(prompt)));
  }
};

// Rebuild conversation context from persisted, completed turns. AgentKit still
// owns the current run, including streaming, cancellation and error handling.
class WithHistory final : public kit::ModelProvider {
public:
  WithHistory(std::shared_ptr<kit::ModelProvider> inner, std::vector<Record> history)
      : inner_(std::move(inner)) {
    using Content = kit::ModelContent;
    for (auto& turn : history) {
      prefix_.emplace_back(Content{Content::Role::User, std::move(turn.prompt)});
      prefix_.emplace_back(Content{Content::Role::Assistant, std::move(turn.output)});
    }
  }

  kit::ModelCapabilities Capabilities() const override { return inner_->Capabilities(); }
  kit::Async<std::unique_ptr<kit::ModelTurnStream>> StartTurnAsync(kit::ModelTurnRequest turn) override {
    turn.items.insert(turn.items.begin(), prefix_.begin(), prefix_.end());
    return inner_->StartTurnAsync(std::move(turn));
  }
private:
  std::shared_ptr<kit::ModelProvider> inner_;
  std::vector<kit::ModelItem> prefix_;
};

kit::ModelRegistration model(const Provider& provider, bool demo, bool testing) {
  kit::ModelProviderRef ref{{"ami.model"}, 1};
  if (demo)
    return {.ref = ref, .endpoint = {.provider = "local", .model = "echo", .protocol = "echo"},
            .provider = std::make_shared<Echo>()};
  std::function<kit::Async<std::string>()> token;
  if (!provider.api_key.empty()) {
    token = [&provider]() -> kit::Async<std::string> {
      co_return kit::AgentResult<std::string>::Success(provider.api_key);
    };
  }
  auto options = [&]<class T>(T value) {
    value.ref = ref;
    value.model = provider.model;
    value.base_url = provider.base_url;
    value.tool_calls = value.multi_tool_calls = false;
    if (testing) value.timeout = 12s;
    if constexpr (requires { value.bearer_token; }) value.bearer_token = token;
    else value.api_key = token;
    return value;
  };
  if (provider.protocol == "responses")
    return take(kit::MakeResponsesModel(options(kit::ResponsesOptions{})));
  if (provider.protocol == "messages")
    return take(kit::MakeMessagesModel(options(kit::MessagesOptions{})));
  if (provider.protocol == "generate-content")
    return take(kit::MakeGeminiGenerateContentModel(options(kit::GeminiGenerateContentOptions{})));
  if (provider.protocol == "interactions")
    return take(kit::MakeGeminiInteractionsModel(options(kit::GeminiInteractionsOptions{})));
  if (provider.protocol == "chat-completions")
    return take(kit::MakeChatCompletionsModel(options(kit::ChatCompletionsOptions{
        .dialect = kit::ChatCompletionsDialect::Compatible})));
  throw std::runtime_error("Unknown protocol");
}

kit::Async<kit::PolicyDecision> policy(kit::PolicyRequest request) {
  using enum kit::Capability;
  using Result = kit::AgentResult<kit::PolicyDecision>;
  switch (request.capability) {
    case CreateSession: case ReadSession: case SubmitInput: case CancelRun:
    case UseRunConfiguration: case ReadContext: case SendToModel: case StartSessionRun:
      co_return Result::Success({kit::AccessDecision::Allow, {}});
    default:
      co_return Result::Success({kit::AccessDecision::Deny, "Text tasks only"});
  }
}

Task<void> execute(kit::AgentRuntime& runtime, Job& job) {
  kit::CreateSessionRequest request{
    .options = {.agent = {"ami"}, .retention = kit::SessionRetention::Ephemeral},
    .initial = kit::SendInput{.text = job.record.prompt}};
  auto receipt = take(co_await runtime.Sessions().CreateAsync(kit::NewCommandId(), std::move(request)));
  const auto& created = std::get<kit::SessionCreated>(receipt.outcome);
  auto chat = take(co_await runtime.Sessions().OpenAsync(created.session));
  std::shared_ptr<const kit::SessionSnapshot> snapshot;
  bool failed = false;
  auto subscription = take(co_await chat->ObserveAsync([&](auto result) {
    if (result.Succeeded()) snapshot = result.Value();
    else failed = true;
  }));

  bool stopping = false;
  auto deadline = std::chrono::steady_clock::now() + 11min;
  while (!failed && (!snapshot || snapshot->runs.empty() || snapshot->summary.active_run)) {
    if (std::chrono::steady_clock::now() >= deadline) throw std::runtime_error("Timeout");
    if (job.cancel && !stopping) {
      stopping = true;
      // Completion can race the request. The terminal snapshot is authoritative.
      co_await chat->CancelAsync(kit::NewCommandId(), created.initial_run.value());
    }
    co_await Delay(50ms);
  }
  subscription.Reset();
  if (failed) throw std::runtime_error("Observation failed");
  const auto& run = snapshot->runs.back();
  if (run.state == kit::RunState::Cancelled) {
    job.record.state = "CANCELED";
    co_return;
  }
  if (run.state != kit::RunState::Succeeded) {
    if (!run.failure) throw std::runtime_error("Run failed");
    // Do not pass through provider-supplied bodies or error messages.
    job.record.state = "FAILED";
    auto& reason = job.record.output;
    using enum kit::ErrorCode;
    switch (run.failure->code) {
      case PermissionDenied: reason = "访问被拒绝，请检查模型密钥和权限。"; break;
      case RateLimited: reason = "模型服务限流，请稍后重试。"; break;
      case DeadlineExceeded: reason = "等待模型回复超时。"; break;
      case ProtocolError: reason = "模型响应格式错误，请检查流式输出配置。"; break;
      case ProviderFailure: reason = "模型调用失败，请检查服务地址和模型名称。"; break;
      default: reason = "AgentKit 执行失败。";
    }
    co_return;
  }
  std::string answer;
  for (auto& message : snapshot->messages) {
    if (message.author != kit::MessageAuthor::Agent || message.state != kit::MessageState::Complete) continue;
    for (auto& block : message.blocks)
      if (auto* text = std::get_if<kit::TextBlock>(&block.body)) answer += text->text;
  }
  if (answer.empty()) throw std::runtime_error("Empty response");
  // Leave space for JSON escaping within Ariamist's 1 MiB response limit.
  if (answer.size() > 150 * 1024) {
    job.record.state = "FAILED";
    job.record.output = "结果超过 150 KiB，请缩小任务范围。";
  } else {
    job.record.state = "COMPLETED";
    job.record.output = std::move(answer);
  }
}
} // namespace

void validate_model(const Provider& provider) {
  try { (void)model(provider, false, false); }
  catch (...) { throw std::runtime_error("Invalid model configuration. Check AMI_MODEL and AMI_MODEL_BASE_URL."); }
}

huxerui::Task<void> run(const Config& config, const Provider& provider, Job& job, bool testing) {
  // An independent runtime bounds retained session data to the lifetime of this job.
  auto runtime = take(kit::AgentRuntime::Create({
    .tasks = huxerui::UseApplicationTaskScope(),
    .principal = [] { return kit::AgentResult<kit::PrincipalId>::Success({"ami"}); },
    .access = policy}));
  auto registration = model(provider, config.demo, testing);
  if (!job.history.empty())
    registration.provider = std::make_shared<WithHistory>(registration.provider, std::move(job.history));
  take(runtime->RegisterModel(std::move(registration)));
  take(runtime->RegisterAgent({.definition = {.ref = {{"ami"}, 1}, .display_name = "Ami",
       .instructions = testing ? "Reply with OK." : config.instructions, .model = {"ami.model"}}}));
  take(co_await runtime->StartAsync());
  std::exception_ptr error;
  try { co_await execute(*runtime, job); }
  catch (...) { error = std::current_exception(); }
  co_await runtime->CloseAsync();
  if (error) std::rethrow_exception(error);
}
} // namespace ami
