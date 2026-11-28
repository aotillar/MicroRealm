idf_component_register(
    SRCS
        "src/math.cpp"
        "src/prng.cpp"
        "src/softmax.cpp"
        "src/events.cpp"
        "src/worldgen.cpp"
        "src/ai.cpp"
        "src/engine.cpp"
        "src/archipelago.cpp"
    INCLUDE_DIRS
        "include"
)
target_compile_features(${COMPONENT_LIB} PUBLIC cxx_std_17)
