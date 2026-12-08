#pragma once
#include <wincrypt.h>

J loadDeviceCredentials() {
 std::ifstream file(fs::path(configDir) / L"DeviceAccess.dat", std::ios::binary);
 if (!file) return J::object();
 std::string bytes((std::istreambuf_iterator<char>(file)), {});
 if (bytes.empty() || bytes.size() > 16384) return J::object();
 DATA_BLOB input{DWORD(bytes.size()), reinterpret_cast<BYTE*>(bytes.data())}, output{};
 if (!CryptUnprotectData(&input, nullptr, nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output)) return J::object();
 J result=J::parse(output.pbData, output.pbData+output.cbData, nullptr, false);
 LocalFree(output.pbData);
 return result.is_object()?result:J::object();
}

void saveDeviceCredentials(const J& record) {
 auto bytes=record.dump();
 DATA_BLOB input{DWORD(bytes.size()), reinterpret_cast<BYTE*>(bytes.data())}, output{};
 if (!CryptProtectData(&input, L"Asira device registration", nullptr, nullptr, nullptr, CRYPTPROTECT_UI_FORBIDDEN, &output))
  throw std::runtime_error("Could not protect the device credentials");
 auto dest=fs::path(configDir) / L"DeviceAccess.dat";
 auto temp=fs::path(configDir) / L"DeviceAccess.tmp";
 std::ofstream file(temp, std::ios::binary | std::ios::trunc);
 file.write(reinterpret_cast<char*>(output.pbData), output.cbData);
 file.close();
 LocalFree(output.pbData);
 if(!file || !MoveFileExW(temp.c_str(),dest.c_str(),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH))
  throw std::runtime_error("Could not save the device credentials");
}
