# Tiny Civilizations base station (tasks.md 3.8): the home archive. Runs no world.
# Reuses firmware/components (transport: ESP-NOW, USB/UART host link, COBS; sim_core: layouts).
cmake_minimum_required(VERSION 3.16)
set(EXTRA_COMPONENT_DIRS ${CMAKE_CURRENT_LIST_DIR}/../firmware/components)
include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(tiny_civ_base)
