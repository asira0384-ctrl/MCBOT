#pragma once

const std::vector<std::string> pilotModules={"KillAura","CrystalAura","AutoEat","AutoArmor","AutoTotem"};
std::string pilotBinding(const std::string& name){
 if(prefs.contains("pilotBindings"))return str(prefs["pilotBindings"],name,name=="clickgui"?"P":"");
 return name=="clickgui"?"P":"";
}
void drawPilot(Graphics& g,float W,float H){
 box(g,0,42,W,H-42,Color(255,15,25,28),0);
 txt(g,"PILOT VIEW",22,53,220,28,Color(255,124,225,198),19);
 txt(g,"WASD or map click to walk  /  T to chat  /  "+pilotBinding("clickgui")+" for modules",22,84,W-44,25,theme("Text"),11);
 float width=std::max(32.f,W-44),height=std::max(32.f,H-180);
 drawMap(g,22,115,width,height);
 if(mapData.contains("cells")&&!pilotMenu){
  int size=mapData.value("size",0);
  if(size>0){float span=std::min(width,height);hit(22+(width-span)/2,115+(height-span)/2,span,span,"pilot-walk");}
 }
 float y=H-48;
 box(g,22,y,std::max(20.f,W-125),23,theme("Field",180),2);
 if(!(editWnd&&editing.m=="Pilot"))txt(g,sv("Pilot","Message").empty()?"Chat  /  .b clickgui P  /  .b KillAura E":sv("Pilot","Message"),28,y+4,W-135,20,theme("Text"),11);
 hit(22,y,std::max(20.f,W-125),23,"text","Pilot","Message");
 inlineButton(g,"Send",W-96,y,74,"pilot-send");
 if(!pilotMenu)return;
 float x=std::max(22.f,W-302);
 box(g,x,117,273,208,Color(253,24,40,43),5);hit(x,117,273,208,"block");
 txt(g,"CLIENT CLICKGUI",x+12,130,250,26,Color(255,124,225,198),13);
 y=162;
 for(auto& name:pilotModules){
  if(!catalog.contains(name))continue;
  auto key=pilotBinding(name);
  inlineButton(g,name+(key.empty()?"":" ["+key+"]")+(on(name)?"  ON":"  OFF"),x+12,y,172,"pilot-module",name);
  inlineButton(g,pilotCapture==name?"Press key":"Bind",x+188,y,73,"pilot-bind",name);
  y+=29;
 }
}
void pilotChat(){
 auto message=sv("Pilot","Message");
 if(message.empty())return;
 if(message.rfind(".b ",0)==0){
  std::istringstream input(message.substr(3));std::string name,key,extra;input>>name>>key>>extra;
  for(auto& module:pilotModules)if(_stricmp(module.c_str(),name.c_str())==0)name=module;
  if((name!="clickgui"&&std::find(pilotModules.begin(),pilotModules.end(),name)==pilotModules.end())||key.size()!=1||!std::isalnum((unsigned char)key[0])||!extra.empty())throw std::runtime_error("Use .b clickgui P or .b KillAura E");
  key[0]=(char)std::toupper((unsigned char)key[0]);if(std::string("WASDT").find(key)!=std::string::npos)throw std::runtime_error("WASD and T are reserved");
  for(auto& module:pilotModules)if(module!=name&&pilotBinding(module)==key)throw std::runtime_error("Key already bound");
  if(name!="clickgui"&&pilotBinding("clickgui")==key)throw std::runtime_error("Key already bound");
  prefs["pilotBindings"][name]=key;persist();toast(name+" bound to "+key);
 }else enqueue("/api/desktop/chat",{{"target",target},{"type","public"},{"message",message}});
 values["Pilot"]["Message"]="";
}
