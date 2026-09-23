# Only added when explicitly requested by the local reproducible build script.
file(READ "${CMAKE_CURRENT_SOURCE_DIR}/src/protocol/firehose-loader/FirehoseLoader.cpp" QIL_LOADER_TEST_SOURCE)
string(REPLACE
  "uint32_t FirehoseLoader::ReadPort(uint8_t* pData, uint32_t length, uint32_t MaxLength)\n{"
  "uint32_t FirehoseLoader::ReadPort(uint8_t* pData, uint32_t length, uint32_t MaxLength)\n{\n   if(qilOemFakeReadEnabled) return qilOemFakeRead(pData, length, MaxLength);"
  QIL_LOADER_TEST_SOURCE "${QIL_LOADER_TEST_SOURCE}")
string(REPLACE
  "uint32_t FirehoseLoader::WritePort(uint8_t* pData, uint32_t length, uint32_t MaxLength, uint8_t RawData)\n{"
  "uint32_t FirehoseLoader::WritePort(uint8_t* pData, uint32_t length, uint32_t MaxLength, uint8_t RawData)\n{\n   if(qilOemFakeReadEnabled) return length;"
  QIL_LOADER_TEST_SOURCE "${QIL_LOADER_TEST_SOURCE}")
file(WRITE "${CMAKE_CURRENT_BINARY_DIR}/qil-oem-loader-test.cpp" "${QIL_LOADER_TEST_SOURCE}")
add_executable(qil-oem-test "${QIL_OEM_TESTS_DIR}/configure-test.cpp"
  src/cli/CliArgumentDefinitions.cpp src/cli/CliParserUtil.cpp
  src/cli/ExceptionHandler.cpp src/cli/FileSystem.cpp src/cli/Cdt.cpp src/cli/CliParser.cpp)
target_include_directories(qil-oem-test PRIVATE ${CMAKE_CURRENT_BINARY_DIR} ${CLI_INCLUDES} ${SOFTWAREDOWNLOAD_LIB_INCLUDES})
target_compile_definitions(qil-oem-test PRIVATE _HAS_STD_BYTE=0 WIN32_LEAN_AND_MEAN NOMINMAX NOGDI LIBXML_STATIC)
target_link_libraries(qil-oem-test PRIVATE SoftwareDownloadLib QcDevice
  ${LIBXML2_LIBRARIES} Wtsapi32 Userenv Rpcrt4 Setupapi Shlwapi msvcrt ws2_32 kLogger)
target_link_options(qil-oem-test PRIVATE -NODEFAULTLIB:libcmt.lib)
