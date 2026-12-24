#pragma once
#include <nlohmann/json.hpp>
#include <deque>
namespace KitStudio {
using Json=nlohmann::json;
struct Layout {
 Json slots=Json::array(),held=nullptr;
 std::deque<std::pair<Json,Json>> undo;
 Layout(){for(int i=0;i<41;i++)slots.push_back(nullptr);}
 void mark(){if(undo.size()>=50)undo.pop_front();undo.emplace_back(slots,held);}
 void back(){if(!undo.empty()){slots=undo.back().first;held=undo.back().second;undo.pop_back();}}
 bool pick(const Json& item,bool shift){
  if(shift){for(int i=0;i<36;i++)if(slots[i].is_null()){mark();slots[i]=item;return true;}return false;}
  mark();held=item;return true;
 }
 void click(int slot,bool clear=false){
  if(slot<0||slot>40)return;
  mark();if(clear)slots[slot]=nullptr;else held.swap(slots[slot]);
 }
};
}
