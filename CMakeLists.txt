cmake_minimum_required(VERSION 3.25)
project(Ami VERSION 0.1.4 LANGUAGES CXX)

find_package(HuxerUI CONFIG REQUIRED HINTS "$ENV{HUXERUI_HOME}")
find_package(nlohmann_json 3.12 QUIET)
find_package(SQLite3 REQUIRED)
find_package(PkgConfig REQUIRED)
pkg_check_modules(SOUP REQUIRED IMPORTED_TARGET libsoup-3.0>=3.2)

include(FetchContent)
set(HUXERUI_AGENTKIT_BUILD_VIEWS OFF CACHE BOOL "" FORCE)
FetchContent_Declare(agentkit
  GIT_REPOSITORY https://github.com/HuxerUI/Lib-AgentKit.git
  GIT_TAG 3711097062d5489a5c8264168ea6206026dcfc24)
FetchContent_MakeAvailable(agentkit)

add_executable(ami src/main.cpp src/agent.cpp src/store.cpp)
target_compile_features(ami PRIVATE cxx_std_23)
set(AMI_VERSION "${PROJECT_VERSION}" CACHE STRING "Ami release version")
if(NOT AMI_VERSION MATCHES "^[a-zA-Z0-9][a-zA-Z0-9_.-]*$")
  message(FATAL_ERROR "Invalid AMI_VERSION")
endif()
target_compile_definitions(ami PRIVATE AMI_VERSION="${AMI_VERSION}")
target_link_libraries(ami PRIVATE HuxerUI::AgentKitRuntime HuxerUI::huxerui_static
  nlohmann_json::nlohmann_json ${SQLite3_LIBRARIES} PkgConfig::SOUP)

set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS web/index.html web/app.css web/app.js web/providers.js web/picker.js)
file(READ web/index.html HTML)
file(READ web/app.css CSS)
file(READ web/app.js JS)
file(READ web/providers.js PROVIDERS_JS)
file(READ web/picker.js PICKER_JS)
string(APPEND JS "\n${PROVIDERS_JS}\n${PICKER_JS}")
configure_file(src/web.h.in web.h @ONLY)
target_include_directories(ami PRIVATE "${CMAKE_CURRENT_BINARY_DIR}" ${SQLite3_INCLUDE_DIRS})
target_sources(ami PRIVATE src/server.cpp src/providers.cpp)
install(TARGETS ami RUNTIME DESTINATION bin)

include(CTest)
if(BUILD_TESTING)
  find_package(Python3 REQUIRED COMPONENTS Interpreter)
  set(AMI_ARIAMIST_SOURCE "" CACHE PATH "Optional Ariamist checkout for client integration tests")
  if(AMI_ARIAMIST_SOURCE)
    add_executable(ami_client_test tests/client.cpp
      "${AMI_ARIAMIST_SOURCE}/src/config/cloud.cpp" "${AMI_ARIAMIST_SOURCE}/src/config/discovery.cpp")
    target_compile_features(ami_client_test PRIVATE cxx_std_23)
    target_include_directories(ami_client_test PRIVATE src "${AMI_ARIAMIST_SOURCE}/src")
    target_link_libraries(ami_client_test PRIVATE HuxerUI::AgentKitRuntime HuxerUI::huxerui_static
      nlohmann_json::nlohmann_json PkgConfig::SOUP)
    set(client "$<TARGET_FILE:ami_client_test>")
  endif()
  add_test(NAME integration COMMAND "${Python3_EXECUTABLE}"
    "${CMAKE_CURRENT_SOURCE_DIR}/tests/integration.py" "$<TARGET_FILE:ami>" ${client})
  set_tests_properties(integration PROPERTIES TIMEOUT 60)
endif()
