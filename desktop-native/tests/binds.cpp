// Linux unit test for binds.h. Build: g++ -std=c++17 -I.. binds.cpp -o binds
#include "binds.h"
#include <cassert>
#include <iostream>
int main(){
 using binds::Command;
 const std::vector<std::string> modules={"KillAura","CrystalAura","Speed","HoleSnap"};
 std::map<std::string,std::string> cur={{"clickgui","P"},{"KillAura","E"}};
 auto res=binds::reserved({'W','S','A','D',' ',0x11,0x10});
 assert(res.count("W")&&res.count("T")&&res.count("1")&&res.count("Q")&&!res.count("E"));
 auto c=binds::parse(".b clickgui O",modules,cur,res);assert(c.kind==Command::Bind&&c.module=="clickgui"&&c.key=="O");
 c=binds::parse(".b holesnap h",modules,cur,res);assert(c.kind==Command::Bind&&c.module=="HoleSnap"&&c.key=="H");
 c=binds::parse(".b Speed E",modules,cur,res);assert(c.kind==Command::Invalid&&c.error.find("KillAura")!=std::string::npos);
 c=binds::parse(".b KillAura E",modules,cur,res);assert(c.kind==Command::Bind);           // rebinding the same key to the same module
 c=binds::parse(".b Speed 1",modules,cur,res);assert(c.kind==Command::Invalid);           // hotbar digit
 c=binds::parse(".b Speed W",modules,cur,res);assert(c.kind==Command::Invalid);           // movement key
 auto moved=binds::reserved({'I','K','J','L',' ',0x11,0x10});
 c=binds::parse(".b Speed W",modules,cur,moved);assert(c.kind==Command::Bind);            // W is free after rebinding movement
 c=binds::parse(".b Nope K",modules,cur,res);assert(c.kind==Command::Invalid);
 c=binds::parse(".b KillAura none",modules,cur,res);assert(c.kind==Command::Unbind&&c.module=="KillAura");
 c=binds::parse(".b clickgui none",modules,cur,res);assert(c.kind==Command::Invalid);
 c=binds::parse(".b list",modules,cur,res);assert(c.kind==Command::List);
 c=binds::parse(".bx KillAura E",modules,cur,res);assert(c.kind==Command::Invalid);
 c=binds::parse(".b KillAura EE",modules,cur,res);assert(c.kind==Command::Invalid);
 assert(binds::moduleFor(cur,"E")=="KillAura"&&binds::moduleFor(cur,"P").empty());
 std::cout<<"binds: parse, reserved keys, conflicts, unbind and list passed\n";
}
