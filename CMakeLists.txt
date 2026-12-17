cmake_minimum_required(VERSION 3.14)
set(CMAKE_C_STANDARD 11)

set(ENVSDK $ENV{PLAYDATE_SDK_PATH})
if (NOT ${ENVSDK} STREQUAL "")
    file(TO_CMAKE_PATH ${ENVSDK} SDK)
else()
    execute_process(
        COMMAND bash -c "egrep '^\\s*SDKRoot' ~/.Playdate/config"
        COMMAND head -n 1
        COMMAND cut -c9-
        OUTPUT_VARIABLE SDK
        OUTPUT_STRIP_TRAILING_WHITESPACE
    )
endif()

if (NOT EXISTS ${SDK})
    message(FATAL_ERROR "PLAYDATE_SDK_PATH not found. Set PLAYDATE_SDK_PATH before building Folio.pdx.")
    return()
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
