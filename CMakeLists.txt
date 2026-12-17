cmake_minimum_required(VERSION 3.14)
set(CMAKE_C_STANDARD 11)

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

# Allow -DFOLIO_DEVICE=ON or recover automatically if $PLAYDATE_SDK_PATH was unset in the shell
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

# Note: Place single-file miniz.c & miniz.h (https://github.com/richgel999/miniz) in c_src/
set(C_SOURCES
    c_src/epub_bridge.c
    c_src/miniz.c
)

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

include(${SDK}/C_API/buildsupport/playdate_game.cmake)
