#pragma once
#include <algorithm>
#include <cmath>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace lyrics {
struct Line {
 std::wstring text;
 unsigned delayMs;
};

inline std::wstring trim(const std::wstring& value) {
 const auto first=value.find_first_not_of(L" \t\r\n\u3000");
 if(first==std::wstring::npos)return {};
 return value.substr(first,value.find_last_not_of(L" \t\r\n\u3000")-first+1);
}

// minDelay: chat sending keeps 5 s between lines; the Piano HUD only displays
// lines and passes a smaller minimum (v0.3.45).
inline std::vector<Line> parse(const std::wstring& text,double defaultDelay,double minDelay=5.0) {
 if(!std::isfinite(defaultDelay)||defaultDelay<0||defaultDelay>120)
  throw std::runtime_error("Default Delay must be between 0 and 120 seconds.");
 std::vector<Line> lines;
 std::wistringstream input(text);
 std::wstring raw;
 for(unsigned number=1;std::getline(input,raw);++number){
  raw=trim(raw);
  if(raw.empty())continue;
  double delay=defaultDelay;
  const auto comma=raw.find_last_of(L",，");
  if(comma!=std::wstring::npos){
   auto suffix=trim(raw.substr(comma+1));
   if(suffix.size()>1&&(suffix.back()==L's'||suffix.back()==L'S')){
    suffix=trim(suffix.substr(0,suffix.size()-1));
    if(!suffix.empty()&&suffix.find_first_not_of(L"0123456789.")==std::wstring::npos&&suffix.find_first_of(L"0123456789")!=std::wstring::npos){
     if(suffix.size()>12||std::count(suffix.begin(),suffix.end(),L'.')>1)throw std::runtime_error("Invalid delay on line "+std::to_string(number));
     delay=std::stod(suffix);
     raw=trim(raw.substr(0,comma));
    }
   }
  }
  if(raw.empty()||raw.front()==L'/'||raw.size()>220||delay>120||raw.find_first_of(L"\r\n")!=std::wstring::npos)
   throw std::runtime_error("Check the text and delay on line "+std::to_string(number));
  lines.push_back({raw,static_cast<unsigned>(std::lround(std::max(minDelay,delay)*1000))});
  if(lines.size()>100)throw std::runtime_error("Enter up to 100 lines.");
 }
 if(lines.empty())throw std::runtime_error("Enter at least one line.");
 return lines;
}
} // namespace lyrics
