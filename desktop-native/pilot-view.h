#pragma once

const std::vector<std::string> pilotModules={"KillAura","CrystalAura","AutoEat","AutoArmor","AutoTotem"};
std::string pilotBinding(const std::string& name){
 if(prefs.contains("pilotBindings"))return str(prefs["pilotBindings"],name,name=="clickgui"?"P":"");
 return name=="clickgui"?"P":"";
}
void drawPilotScene(Graphics& g,float left,float top,float width,float height){
 if(!pilotScene.value("connected",false)){txt(g,"Waiting for live terrain",left,top,width,36,theme("Text"),13);return;}
 constexpr int rw=192,rh=112;
 const auto& scene=pilotScene;
 int n=scene.value("width",0),h=scene.value("height",0);
 if(n<=0||n>64||h<=0||h>32)return;
 auto cells=scene.at("cells").get<std::vector<int>>();
 if(cells.size()!=size_t(n*n*h))return;
 std::vector<Color> colors;
 for(auto& name:scene.at("palette"))colors.push_back(terrain(name.get<std::string>()));
 int ox=scene.value("x",0),oy=scene.value("y",0),oz=scene.value("z",0);
 auto at=[&](double x,double y,double z){
  int i=(int)std::floor(x)-ox,j=(int)std::floor(y)-oy,k=(int)std::floor(z)-oz;
  return i>=0&&i<n&&j>=0&&j<h&&k>=0&&k<n?cells[(j*n+k)*n+i]:0;
 };
 const auto& pos=scene.at("position");
 double px=number(pos,"x"),py=number(pos,"y"),pz=number(pos,"z");
 double sy=std::sin(pilotYaw),cy=std::cos(pilotYaw),sp=std::sin(pilotPitch),cp=std::cos(pilotPitch);
 double ex=px,ey=py+1.62,ez=pz;
 if(pilotThird)for(int step=1;step<=15;step++){
  double t=.2*step,x=px-sy*t,z=pz-cy*t,y=py+1.62+t*.32;
  if(at(x,y,z))break;
  ex=x;ey=y;ez=z;
 }
 Bitmap frame(rw,rh,PixelFormat32bppARGB);BitmapData bits;
 Rect rect(0,0,rw,rh);
 if(frame.LockBits(&rect,ImageLockModeWrite,PixelFormat32bppARGB,&bits)!=Ok)return;
 float depth[rw*rh];
 for(int j=0;j<rh;j++)for(int i=0;i<rw;i++){
  double u=(i+.5-rw*.5)/(rh*.8),v=(rh*.5-j-.5)/(rh*.8);
  double dx=sy*(cp-v*sp)+cy*u,dy=sp+v*cp,dz=cy*(cp-v*sp)-sy*u;
  unsigned argb=0xff4c7384;float distance=20;
  for(float t=.12f;t<20;t+=.16f){
   double x=ex+dx*t,y=ey+dy*t,z=ez+dz*t;int idx=at(x,y,z);
   if(idx<=0||idx>=int(colors.size()))continue;
   auto c=colors[idx];int pattern=((int)std::floor(x*5)^(int)std::floor(y*5)^(int)std::floor(z*5))&3;
   double light=(.81+pattern*.055)*(1-t*.025);
   argb=0xff000000|(unsigned(c.GetRed()*light)<<16)|(unsigned(c.GetGreen()*light)<<8)|unsigned(c.GetBlue()*light);
   distance=t;break;
  }
  depth[j*rw+i]=distance;
  reinterpret_cast<unsigned*>(static_cast<char*>(bits.Scan0)+j*bits.Stride)[i]=argb;
 }
 frame.UnlockBits(&bits);
 auto old=g.GetInterpolationMode();g.SetInterpolationMode(InterpolationModeNearestNeighbor);
 g.DrawImage(&frame,RectF(left,top,width,height));g.SetInterpolationMode(old);
 auto marker=[&](double x,double y,double z,const std::string& name,bool own){
  double rx=x-ex,ry=y-ey,rz=z-ez,f=rx*sy+rz*cy;
  double d=f*cp+ry*sp;if(d<.25||d>18)return;
  double sx=rw*.5+(rx*cy-rz*sy)/d*rh*.8,sz=rh*.5-(ry*cp-f*sp)/d*rh*.8;
  if(sx<0||sx>=rw||sz<0||sz>=rh||d>depth[int(sz)*rw+int(sx)]+.2)return;
  float x2=left+float(sx/rw)*width,y2=top+float(sz/rh)*height;
  float r=std::clamp(float(height/d*.026),3.f,32.f);
  box(g,x2-r,y2-r,r*2,r*2,own?Color(255,85,225,183):Color(255,236,175,91),2);
  txt(g,name,x2-28,y2-r-17,100,16,theme("Text"),10);
 };
 for(const auto& player:arrayMember(scene,"players"))marker(number(player,"x"),number(player,"y")+1,number(player,"z"),str(player,"name"),false);
 if(pilotThird)marker(px,py+1,pz,"Pilot",true);
 box(g,left+width/2-5,top+height/2,11,1,Color(255,255,255,255),0);
 box(g,left+width/2,top+height/2-5,1,11,Color(255,255,255,255),0);
}
void drawPilot(Graphics& g,float W,float H){
 box(g,0,42,W,H-42,Color(255,15,25,28),0);
 txt(g,"PILOT VIEW",22,53,220,28,Color(255,124,225,198),19);
 txt(g,"WASD move  /  Arrows look  /  F5 camera  /  T chat  /  "+pilotBinding("clickgui")+" for modules",22,84,W-44,25,theme("Text"),11);
 float width=std::max(32.f,W-44),height=std::max(32.f,H-180);
 drawPilotScene(g,22,115,width,height);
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
