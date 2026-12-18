# Folio Playdate Native Extension Build (Simulator + ARM Hardware)
# ----------------------------------------------------------------
# Simulator: cmake -B build-sim . && cmake --build build-sim
# Device:    cmake -B build-device -DFOLIO_DEVICE=ON . && cmake --build build-device
cmake_minimum_required(VERSION 3.14)
set(CMAKE_C_STANDARD 11)

# Locate Playdate SDK: prefer $PLAYDATE_SDK_PATH, then ~/.Playdate/config, then ~/Developer/PlaydateSDK.
set(ENVSDK "$ENV{PLAYDATE_SDK_PATH}")
if (NOT "${ENVSDK}" STREQUAL "")
    file(TO_CMAKE_PATH "${ENVSDK}" SDK)
else()
    if (EXISTS "$ENV{HOME}/.Playdate/config")
        execute_process(
            COMMAND awk "/^[[:space:]]*SDKRoot[[:space:]]+/{sub(/^[[:space:]]*SDKRoot[[:space:]]+/, \"\"); print; exit}" "$ENV{HOME}/.Playdate/config"
            OUTPUT_VARIABLE SDK
            OUTPUT_STRIP_TRAILING_WHITESPACE
        )
    endif()
    if (("${SDK}" STREQUAL "" OR NOT EXISTS "${SDK}") AND EXISTS "$ENV{HOME}/Developer/PlaydateSDK")
        set(SDK "$ENV{HOME}/Developer/PlaydateSDK")
    endif()
endif()

if ("${SDK}" STREQUAL "" OR NOT EXISTS "${SDK}")
    message(FATAL_ERROR "Playdate SDK not found. Run: export PLAYDATE_SDK_PATH=\"$HOME/Developer/PlaydateSDK\" (or your SDK path) before running cmake.")
    return()
endif()

# Support `-DFOLIO_DEVICE=ON` directly, and auto-recover if a user passed
# `-DCMAKE_TOOLCHAIN_FILE="$PLAYDATE_SDK_PATH/C_API/buildsupport/arm.cmake"` with an unset env var.
if (FOLIO_DEVICE OR (DEFINED CMAKE_TOOLCHAIN_FILE AND NOT EXISTS "${CMAKE_TOOLCHAIN_FILE}" AND "${CMAKE_TOOLCHAIN_FILE}" MATCHES "arm\\.cmake$"))
    set(CMAKE_TOOLCHAIN_FILE "${SDK}/C_API/buildsupport/arm.cmake" CACHE FILEPATH "Playdate ARM toolchain file" FORCE)
endif()

set(CMAKE_CONFIGURATION_TYPES "Debug;Release")
set(CMAKE_XCODE_GENERATE_SCHEME TRUE)
if (NOT CMAKE_BUILD_TYPE AND NOT XCODE AND NOT MSVC)
    set(CMAKE_BUILD_TYPE "Release" CACHE STRING "Build type" FORCE)
endif()

set(PLAYDATE_GAME_NAME Folio)
set(PLAYDATE_GAME_DEVICE Folio_DEVICE)

project(${PLAYDATE_GAME_NAME} C ASM)

# Native C sources: Folio's EPUB/XTC bridge + single-file miniz (ZIP/zlib).
# Note: Place single-file miniz.c & miniz.h (https://github.com/richgel999/miniz) in c_src/
set(C_SOURCES
    c_src/epub_bridge.c
    c_src/miniz.c
)

# Device builds link as an ARM Cortex-M7 ELF executable with Playdate's `setup.c`;
# simulator builds produce a host shared library (.dylib / .so / .dll) loaded by Playdate Simulator.
# MINIZ_USE_UNALIGNED_LOADS_AND_STORES=0 prevents unaligned access faults on ARM hardware.
if (TOOLCHAIN STREQUAL "armgcc")
    add_executable(${PLAYDATE_GAME_DEVICE} ${SDK}/C_API/buildsupport/setup.c ${C_SOURCES})
    target_compile_options(${PLAYDATE_GAME_DEVICE} PRIVATE
        -O2
        -fno-strict-aliasing
    )
    target_compile_definitions(${PLAYDATE_GAME_DEVICE} PRIVATE
        NDEBUG=1
        MINIZ_NO_STDIO=1
        MINIZ_NO_TIME=1
        MINIZ_NO_ARCHIVE_WRITING_APIS=1
        MINIZ_USE_UNALIGNED_LOADS_AND_STORES=0
    )
else()
    add_library(${PLAYDATE_GAME_NAME} SHARED ${C_SOURCES})
    target_compile_definitions(${PLAYDATE_GAME_NAME} PRIVATE
        MINIZ_NO_STDIO=1
        MINIZ_NO_TIME=1
        MINIZ_NO_ARCHIVE_WRITING_APIS=1
        MINIZ_USE_UNALIGNED_LOADS_AND_STORES=0
    )
endif()

# Invokes `pdc` to compile `source/` Lua + fonts and bundle them with the C binary into Folio.pdx.
include(${SDK}/C_API/buildsupport/playdate_game.cmake)
