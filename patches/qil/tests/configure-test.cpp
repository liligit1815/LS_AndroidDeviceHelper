// AndroidDrviceHelper QIL compatibility regression test. No device is opened.
#include "protocol/Base.h"
#include "protocol/firehose-loader/FhLoaderSha.h"
#include "protocol/Firehose.h"
#include "protocol/Fwd.h"
#include "util/Event.h"
#include <Windows.h>
#include <array>
#include <chrono>
#include <deque>
#include <optional>
#include <stdint.h>
#include <time.h>
#include <fstream>
#include <iostream>
#include <memory>
#include <stdexcept>
// Test-only access to the real loader's generated wire buffer. This does not
// change library compilation or expose a production test command.
#define private public
#include "protocol/firehose-loader/FirehoseLoader.h"
#undef private
static bool qilOemFakeReadEnabled = false;
static std::string qilOemFakeReadData;
static uint32_t qilOemFakeRead(uint8_t* destination, uint32_t length, uint32_t maximum)
{
   if(qilOemFakeReadData.empty()) throw std::runtime_error("Fake transport closed before final ACK");
   const size_t count = (std::min)({static_cast<size_t>(length), static_cast<size_t>(maximum), qilOemFakeReadData.size()});
   std::memcpy(destination, qilOemFakeReadData.data(), count);
   qilOemFakeReadData.erase(0, count);
   return static_cast<uint32_t>(count);
}
// MSVC includes access in method name decoration. Compile the unchanged loader
// implementation in this test translation unit to match test-only access.
#include "qil-oem-loader-test.cpp"
#include "cli/CliArgumentDefinitions.h"
#include "cli/CliParser.h"
#include "util/FlashInfoQuery.h"

static void require(bool condition, const char* message)
{
   if(!condition) throw std::runtime_error(message);
}

int main(int argc, char** argv)
{
   try
   {
      using namespace Device::Protocol;
      const std::filesystem::path output = argc > 1 ? argv[1] : ".";
      std::filesystem::create_directories(output);
      QC::CLI::CliOptions options;
      auto setter = QC::CLI::CliArgumentDefinitions::getArgumentDefinitions().at("firehose-oem").setter;
      require(options.downloadBuildOptions.firehoseOem.empty(), "Default OEM must be empty");
      require(!options.downloadBuildOptions.__isset.firehoseOem, "Default OEM must not be set");
      setter(options, "ZTE");
      require(options.downloadBuildOptions.firehoseOem == "ZTE", "CLI did not preserve ZTE");
      require(options.downloadBuildOptions.__isset.firehoseOem, "CLI did not set isset");
      setter(options, "");
      require(options.downloadBuildOptions.firehoseOem.empty(), "Empty OEM must be accepted");
      for(const auto& oem : {"", "ZTE"})
      {
         std::vector<std::string> values = {"qil", "--reset-device", "--device=OFFLINE_TEST", std::string("--firehose-oem=") + oem};
         std::vector<char*> args;
         for(auto& value : values) args.push_back(value.data());
         const auto parsed = QC::CLI::CliParser::parse(static_cast<int>(args.size()), args.data());
         require(parsed.downloadBuildOptions.firehoseOem == oem, "Full CLI parser rejected OEM/empty value");
      }
      for(const auto& invalid : {"zte", "OTHER", "ZTE\" extra=\"1"})
      {
         bool rejected = false;
         try { setter(options, invalid); } catch(...) { rejected = true; }
         require(rejected, "Unsupported/injected OEM must be rejected");
      }
      for(const auto& command : QC::CLI::CliArgumentDefinitions::getCommandDefinitions())
      {
         if(command.name != "get-flash-info" && command.name != "read-images" &&
            command.name != "send-image" && command.name != "send-xml" &&
            command.name != "flash-build" && command.name != "reset-device") continue;
         bool found = false;
         for(const auto& argument : command.optionalArgs) if(argument.name == "firehose-oem") found = true;
         require(found, "Command does not accept firehose-oem");
      }

      QC::DownloadBuildOptions lunOptions(QC::MemoryType::MEMORY_TYPE_UFS);
      lunOptions.__set_firehoseOem("ZTE");
      QC::FlashInfo entire;
      std::vector<int32_t> indexes;
      for(const auto count : {1, 6, 32})
      {
         entire.__set_numPhysicalPartitions(std::to_string(count));
         require(QC::Detail::flashInfoPartitionIndexes(lunOptions, entire, indexes), "Reported LUN count rejected");
         require(indexes.size() == static_cast<size_t>(count), "Wrong number of LUN queries");
         for(int32_t i = 0; i < count; ++i) require(indexes[i] == i, "LUN query indexes differ");
      }
      for(const auto& count : {"0", "33", "", "-1", "+6", "6x", "6.0", " 6", "18446744073709551616"})
      {
         entire.__set_numPhysicalPartitions(count);
         require(!QC::Detail::flashInfoPartitionIndexes(lunOptions, entire, indexes), "Invalid LUN count accepted");
      }
      QC::FlashInfo missingEntire;
      require(!QC::Detail::flashInfoPartitionIndexes(lunOptions, missingEntire, indexes), "Missing count accepted");
      entire.__set_numPhysicalPartitions("6");
      const auto skipped = QC::Detail::flashInfoQueryOptions(lunOptions, true);
      require(QC::Detail::flashInfoPartitionIndexes(skipped, entire, indexes) && indexes.empty(), "skip-lun-info did not suppress queries");
      auto explicitLuns = lunOptions;
      explicitLuns.__set_partitionIndexList({2, 5});
      const auto explicitSkipped = QC::Detail::flashInfoQueryOptions(explicitLuns, true);
      require(QC::Detail::flashInfoPartitionIndexes(explicitSkipped, entire, indexes) && indexes == std::vector<int32_t>({2, 5}), "Explicit indexes were changed");
      explicitLuns.__set_partitionIndexList({});
      require(QC::Detail::flashInfoPartitionIndexes(explicitLuns, entire, indexes) && indexes.empty(), "Explicit empty indexes were changed");
      auto standardOptions = lunOptions;
      standardOptions.__set_firehoseOem("");
      require(QC::Detail::flashInfoPartitionIndexes(standardOptions, entire, indexes) && indexes.empty(), "Non-ZTE default behavior changed");
      require(QC::Detail::formatFlashGeometryDecimal("4096") == "4096", "Decimal block size was prefixed or reinterpreted");
      require(QC::Detail::formatFlashGeometryDecimal("000512") == "512", "Decimal normalization differs");
      require(QC::Detail::formatFlashGeometryDecimal("18446744073709551615") == "18446744073709551615", "Maximum geometry value changed");
      for(const auto& invalid : {"", "-512", "+4096", "0x4096", "4096x", "18446744073709551616"})
         require(QC::Detail::formatFlashGeometryDecimal(invalid) == "N/A", "Invalid geometry value was reported as numeric");

      auto loader = std::make_unique<FirehoseLoader>(FirehosePtr());
      auto simulate = [&](const std::string& oem, const std::string& filename) {
         loader->clearSettings();
         Firehose::FirehoseCommandType args = {
            "Firehose", "--simulate", "--noprompt", "--memoryname=ufs",
            "--mainoutputdir=" + output.string()
         };
         if(!oem.empty()) args.push_back("--oem=" + oem);
         int result = 0;
         try { result = loader->executeCommand(args); }
         catch(...) { throw std::runtime_error("Simulation native exception: " + loader->getInternalErrorString()); }
         require(result == 0, "Simulation failed");
         // Exercise the actual configure retry handler after the public
         // command parser selected the OEM. The loader mutates its XML table
         // while processing, so capture the wire buffer before this retry.
         loader->fh.attrs.MaxPayloadSizeToTargetInBytes = 16384;
         loader->fh.attrs.MaxPayloadSizeToTargetInBytesSupported = 1048576;
         loader->LoadConfigureIntoTXBuffer();
         const std::string first(loader->tx_buffer);
         loader->PacketLoc = 0;
         loader->CharsInBuffer = 0;
         loader->ReadBuffer[0] = '\0';
         require(loader->handleConfigure() == FirehoseLoader::FIREHOSE_SUCCESS, "Configure negotiation failed");
         const std::string last(loader->tx_buffer);
         std::ofstream(output / (filename + "-initial.xml")) << first;
         std::ofstream(output / (filename + "-retry.xml")) << last;
         require(first.find("MaxPayloadSizeToTargetInBytes=\"16384\"") != std::string::npos,
                 "Initial configure payload differs");
         require(last.find("MaxPayloadSizeToTargetInBytes=\"1048576\"") != std::string::npos,
                 "Configure retry did not negotiate payload");
         const bool firstOem = first.find("Oem=\"ZTE\"") != std::string::npos;
         const bool lastOem = last.find("Oem=\"ZTE\"") != std::string::npos;
         require(firstOem == !oem.empty(), "Initial configure OEM differs");
         require(lastOem == !oem.empty(), "Retry configure OEM differs");
         std::ofstream(output / (filename + "-initial.xml")) << first;
         std::ofstream(output / (filename + "-retry.xml")) << last;
         return first;
      };
      const auto standard = simulate("", "standard");
      auto zte = simulate("ZTE", "zte");
      const auto pos = zte.find("Oem=\"ZTE\" ");
      zte.erase(pos, std::string("Oem=\"ZTE\" ").size());
      require(zte == standard, "OEM changed another configure attribute");
      require(simulate("", "standard-after-zte") == standard, "OEM leaked across clearSettings");
      for(const auto& oem : {"", "ZTE"})
      {
         loader->clearSettings();
         Firehose::FirehoseCommandType args = {"Firehose", "--simulate", "--noprompt", "--memoryname=ufs", "--getstorageinfo=65210", "--mainoutputdir=" + output.string()};
         if(oem[0]) args.push_back(std::string("--oem=") + oem);
         require(loader->executeCommand(args) == 0, "Storage request simulation failed");
         bool found = false;
         for(size_t i = 0; i < loader->NumXMLFilesInTable; ++i)
         {
            const std::string xml(loader->XMLStringTable[i]);
            if(xml.find("<getstorageinfo ") != std::string::npos)
            {
               found = true;
               require((xml.find("print_json=\"1\"") != std::string::npos) == (oem[0] != 0), "print_json must be limited to ZTE");
            }
         }
         require(found, "Storage request missing");
      }

      const auto packet = [](const std::string& tag) {
         return "<?xml version=\"1.0\" encoding=\"UTF-8\" ?>\n<data>\n" + tag + "</data>\n";
      };
      const auto metadata = packet("<response wManufacturerID=\"0x01ce\" />") +
         packet("<response bNumberLu=\"6\" />") + packet("<response TotalLogicalBlocks=\"100\" />") +
         packet("<response qUnitSizeInBytes=\"409600\" />");
      const auto ack = packet("<response value=\"ACK\" />");
      const auto log = packet("<log value=\"INFO: UFS Inquiry Command Output: SAMSUNG EXAMPLE 0500\" />");
      auto exchange = [&](std::string response, bool expected, const std::string& oem = "ZTE", const std::string& command = "getstorageinfo") {
         loader->m_firehoseOem = oem;
         loader->m_readingZteStorageInfo = false;
         loader->m_continueMetadataResponse = false;
         loader->PacketLoc = 0;
         loader->CharsInBuffer = 0;
         loader->ReadBuffer[0] = '\0';
         loader->GotACK = 0;
         loader->Simulate = 0;
         loader->RawMode = 0;
         std::strcpy(loader->NewTagName, command.c_str());
         std::strcpy(loader->fh.attrs.value, "ACK"); // stale ACK must never authorize metadata
         std::strcpy(loader->tx_buffer, packet("<" + command + " physical_partition_number=\"0\" />").c_str());
         qilOemFakeReadData = std::move(response);
         qilOemFakeReadEnabled = true;
         bool passed = false;
         try { passed = loader->handleUnrecognized() == FirehoseLoader::FIREHOSE_SUCCESS && loader->GotACK == 1; }
         catch(...) { passed = false; }
         qilOemFakeReadEnabled = false;
         require(passed == expected, "Storage response acceptance differs");
         require(!loader->m_readingZteStorageInfo, "Storage context leaked across requests");
      };
      exchange(log + metadata + ack, true);
      exchange(log + metadata + ack, true); // independent LUN request resets counters
      const auto json = packet("<log value=\"INFO: {&quot;storage_info&quot;: {&quot;total_blocks&quot;:100, &quot;block_size&quot;:4096, &quot;page_size&quot;:4096, &quot;num_physical&quot;:6, &quot;manufacturer_id&quot;:462, &quot;serial_num&quot;:123, &quot;fw_version&quot;:&quot;0500&quot;, &quot;mem_type&quot;:&quot;UFS&quot;, &quot;prod_name&quot;:&quot;EXAMPLE&quot;}}\" />");
      loader->m_storageInfo.isSet = false;
      exchange(json + metadata + ack, true);
      require(loader->m_storageInfo.isSet && loader->m_storageInfo.blockSize == "4096" && loader->m_storageInfo.totalBlocks == "100", "Existing storage JSON parser did not preserve geometry");
      exchange(metadata + packet("<response value=\"NAK\" />"), false);
      exchange(metadata, false); // fake transport EOF, no final ACK
      exchange(packet("<response unknown_field=\"1\" />") + ack, false);
      exchange(packet("<response wManufacturerID=\"0x01ce\" />") + packet("<response wManufacturerID=\"0x01ce\" />") + ack, false);
      exchange(packet("<response TotalLogicalBlocks=\"18446744073709551616\" />") + ack, false);
      exchange(packet("<response bNumberLu=\"-1\" />") + ack, false);
      exchange(metadata + packet("<response value=\"A\" />"), false);
      exchange(metadata + packet("<response value=\"\" />"), false);
      exchange(metadata + ack, false, "");
      exchange(metadata + ack, false, "ZTE", "other_command");
      exchange(ack, true, "");
      loader->clearSettings();
      require(!loader->m_storageInfo.isSet && loader->m_storageInfo.blockSize.empty(), "Previous LUN geometry survived a new process command");
      std::cout << "PASS: CLI allowlist/defaults/commands; configure and retry; ZTE-only JSON; metadata ACK/NAK/EOF, unknown, duplicate, overflow, signed, prefix, empty, other OEM/command and per-request reset.\n";
      return 0;
   }
   catch(const std::exception& error)
   {
      std::cerr << "FAIL: " << error.what() << '\n';
      return 1;
   }
   catch(...) { std::cerr << "FAIL: unexpected native exception\n"; return 1; }
}
