#pragma once
// v0.3.45: key binds for ClickGUI and modules (".b" command). Pure logic so
// it can be tested on Linux (tests/binds.cpp); main.cpp / pilot-view.h own
// the storage (prefs["pilotBindings"]) and the key events.
#include <algorithm>
#include <cctype>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <vector>

namespace binds {
struct Command {
 enum Kind { Bind, Unbind, List, Invalid } kind = Invalid;
 std::string module, key, error;
};

inline std::string lower(std::string s){for(auto& c:s)c=(char)std::tolower((unsigned char)c);return s;}

// Keys the Pilot view already uses: the seven movement/sprint/sneak keys
// (whatever they are rebound to), T (chat), I (inventory), Q (drop) and the
// hotbar digits 1-9. A bind on one of them would never fire.
inline std::set<std::string> reserved(const std::vector<int>& movementKeys){
 std::set<std::string> out={"T","I","Q"};
 for(char c='1';c<='9';++c)out.insert(std::string(1,c));
 for(int vk:movementKeys)if((vk>='A'&&vk<='Z')||(vk>='0'&&vk<='9'))out.insert(std::string(1,(char)vk));
 return out;
}

// ".b <module> <key>", ".b <module> none", ".b list". Module names match the
// catalog case-insensitively; "clickgui" is always accepted.
inline Command parse(const std::string& message,const std::vector<std::string>& modules,
                     const std::map<std::string,std::string>& current,const std::set<std::string>& reservedKeys){
 Command c;
 if(message.rfind(".b",0)!=0||(message.size()>2&&message[2]!=' ')){c.error="Use .b <module> <key>";return c;}
 std::istringstream in(message.substr(2));std::string name,key,extra;in>>name>>key>>extra;
 if(lower(name)=="list"&&key.empty()){c.kind=Command::List;return c;}
 if(name.empty()||key.empty()||!extra.empty()){c.error="Use .b clickgui P / .b KillAura E / .b KillAura none / .b list";return c;}
 std::string resolved;
 if(lower(name)=="clickgui")resolved="clickgui";
 else for(auto& m:modules)if(lower(m)==lower(name)){resolved=m;break;}
 if(resolved.empty()){c.error="Unknown module: "+name;return c;}
 c.module=resolved;
 if(lower(key)=="none"||lower(key)=="del"||lower(key)=="off"){
  if(resolved=="clickgui"){c.error="ClickGUI needs a key";return c;}
  c.kind=Command::Unbind;return c;
 }
 if(key.size()!=1||!std::isalnum((unsigned char)key[0])){c.error="Key must be one letter or digit";return c;}
 key[0]=(char)std::toupper((unsigned char)key[0]);
 if(reservedKeys.count(key)){c.error=key+" is used by Pilot (movement, T, I, Q, 1-9)";return c;}
 for(auto& [m,k]:current)if(k==key&&m!=resolved){c.error=key+" is already bound to "+m;return c;}
 c.kind=Command::Bind;c.key=key;return c;
}

// Module bound to a key (not ClickGUI); empty if none.
inline std::string moduleFor(const std::map<std::string,std::string>& current,const std::string& key){
 for(auto& [m,k]:current)if(k==key&&m!="clickgui")return m;
 return {};
}
} // namespace binds
