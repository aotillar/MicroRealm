idf_component_register(
    SRCS "main.cpp"
    INCLUDE_DIRS "."
    REQUIRES
        sim_core
        transport
        nvs_flash
        esp_netif
        esp_event
        esp_wifi
        esp_system
        esp_timer
        esp_hw_support
        esp_driver_tsens
)
target_compile_features(${COMPONENT_LIB} PRIVATE cxx_std_17)
