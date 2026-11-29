#pragma once

const std::vector<std::string> pilotModules={"KillAura","CrystalAura","AutoEat","AutoArmor","AutoTotem"};
std::string pilotBinding(const std::string& name){
 if(prefs.contains("pilotBindings"))return str(prefs["pilotBindings"],name,name=="clickgui"?"P":"");
 return name=="clickgui"?"P":"";
}
void drawPilotScene(Graphics& g,float left,float top,float width,float height){
 if(!pilotScene.value("connected",false)){txt(g,"Waiting for live terrain",left,top,width,36,theme("Text"),13);return;}
 const int rw=std::clamp(int(width*.45f),240,800),rh=std::clamp(int(rw*height/width),128,650);
 const auto& scene=pilotScene;
 int n=scene.value("width",0),h=scene.value("height",0);
 if(n<=0||n>64||h<=0||h>32)return;
 static std::vector<int> cells;static unsigned cached=~0u;
 static std::vector<std::vector<unsigned>> atlas;
 if(cached!=pilotRevision){cached=pilotRevision;cells=scene.at("cells").get<std::vector<int>>();atlas.clear();
 for(auto& entry:scene.at("palette")){auto name=entry.get<std::string>();auto base=terrain(name);
 if(name.find("obsidian")!=std::string::npos)base=Color(255,44,30,69);
 else if(name.find("netherrack")!=std::string::npos)base=Color(255,119,45,44);
 else if(name.find("end_stone")!=std::string::npos)base=Color(255,215,216,157);
 else if(name.find("blackstone")!=std::string::npos)base=Color(255,51,43,52);
 else if(name.find("dirt")!=std::string::npos)base=Color(255,134,94,62);
 else if(name.find("planks")!=std::string::npos)base=Color(255,172,135,86);
 else if(name.find("lava")!=std::string::npos)base=Color(255,240,103,19);
 else if(name.find("nether_brick")!=std::string::npos)base=Color(255,62,32,38);std::vector<unsigned> tex(256);
 for(int j=0;j<16;j++)for(int i=0;i<16;i++){unsigned seed=(i*73856093u)^(j*19349663u);seed^=seed>>13;double v=.78+(seed%40)*.01;
 if(name.find("obsidian")!=std::string::npos)v=(.45+((i+j*2+(seed%3))%11<3?.85:.2))*v;
 if(name.find("brick")!=std::string::npos&&(j%5==0||(i+(j/5)*4)%9==0))v*=.60;
 if(name.find("plank")!=std::string::npos)v*=j%4==0?.56:1.;
 auto ch=[&](int c){return unsigned(std::clamp(int(c*v),0,255));};
 tex[j*16+i]=(ch(base.GetRed())<<16)|(ch(base.GetGreen())<<8)|ch(base.GetBlue());}atlas.push_back(std::move(tex));}}
 if(cells.size()!=size_t(n*n*h))return;
 int ox=scene.value("x",0),oy=scene.value("y",0),oz=scene.value("z",0);
 auto at=[&](double x,double y,double z){
  int i=(int)std::floor(x)-ox,j=(int)std::floor(y)-oy,k=(int)std::floor(z)-oz;
  return i>=0&&i<n&&j>=0&&j<h&&k>=0&&k<n?cells[(j*n+k)*n+i]:0;
 };
 const auto& pos=scene.at("position");
 double px=number(pos,"x"),py=number(pos,"y"),pz=number(pos,"z");
 static double viewX=0,viewY=0,viewZ=0;static ULONGLONG lastFrame=0;
 auto now=GetTickCount64();double blend=1-std::exp(-double(now-lastFrame)/68.);
 if(!lastFrame||std::hypot(px-viewX,pz-viewZ)>4||std::abs(py-viewY)>4)blend=1;
 viewX+=(px-viewX)*blend;viewY+=(py-viewY)*blend;viewZ+=(pz-viewZ)*blend;lastFrame=now;
 px=viewX;py=viewY;pz=viewZ;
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
 std::vector<float> depth(rw*rh);
 int dim=scene.value("dimension",0);
 for(int j=0;j<rh;j++)for(int i=0;i<rw;i++){
  double u=(i+.5-rw*.5)/(rh*.8),v=(rh*.5-j-.5)/(rh*.8);
  double dx=sy*(cp-v*sp)+cy*u,dy=sp+v*cp,dz=cy*(cp-v*sp)-sy*u;
  unsigned argb=dim==1?0xff49272b:0xff84b0d0;float distance=40;
  int ix=int(std::floor(ex)),iy=int(std::floor(ey)),iz=int(std::floor(ez));
  int ax=dx>0?1:-1,ay=dy>0?1:-1,az=dz>0?1:-1;
  double hx=1/std::max(std::abs(dx),1e-9),hy=1/std::max(std::abs(dy),1e-9),hz=1/std::max(std::abs(dz),1e-9);
  double tx=(ax==1?ix+1-ex:ex-ix)*hx,ty=(ay==1?iy+1-ey:ey-iy)*hy,tz=(az==1?iz+1-ez:ez-iz)*hz;
  for(int step=0;step<90;step++){double t;int side;
   if(tx<ty&&tx<tz){t=tx;tx+=hx;ix+=ax;side=0;}else if(ty<tz){t=ty;ty+=hy;iy+=ay;side=1;}else{t=tz;tz+=hz;iz+=az;side=2;}
   int X=ix-ox,Y=iy-oy,Z=iz-oz;if(X<0||X>=n||Y<0||Y>=h||Z<0||Z>=n)break;
   int id=cells[(Y*n+Z)*n+X];if(id<=0||id>=int(atlas.size()))continue;
   double u=side==0?ez+dz*t:ex+dx*t,v=side==1?ez+dz*t:-(ey+dy*t);
   auto col=atlas[id][(int(std::floor(v*16))&15)*16+(int(std::floor(u*16))&15)];
   double shade=(side==1?(ay<0?1.:.62):side==0?.86:.73)*(1.-std::min(.27,t*.008));
   argb=0xff000000|(unsigned(((col>>16)&255)*shade)<<16)|(unsigned(((col>>8)&255)*shade)<<8)|unsigned((col&255)*shade);distance=float(t);break;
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
  float unit=height*.8f/float(d)/16.f;
  const int parts[][4]={{-4,-13,8,8},{-4,-5,8,12},{-8,-5,4,12},{4,-5,4,12},{-4,7,4,12},{0,7,4,12}};
  for(int part=0;part<6;part++){auto& q=parts[part];
   if(own&&scene.contains("skin")&&scene["skin"].is_array()&&scene["skin"].size()==6&&scene["skin"][part].size()==q[2]*q[3]){
    for(int j=0;j<q[3];j++)for(int i=0;i<q[2];i++){SolidBrush brush(Color(0xff000000u|scene["skin"][part][j*q[2]+i].get<unsigned>()));
     g.FillRectangle(&brush,x2+(q[0]+i)*unit,y2+(q[1]+j)*unit,unit+.4f,unit+.4f);}
   }else box(g,x2+q[0]*unit,y2+q[1]*unit,q[2]*unit,q[3]*unit,part==0?Color(255,171,126,95):part<4?Color(255,57,129,135):Color(255,58,64,100),0);
  }
  if(!own)txt(g,name,x2-30,y2-unit*14-15,125,16,theme("Text"),10);
 };
 for(const auto& player:arrayMember(scene,"players"))marker(number(player,"x"),number(player,"y")+1,number(player,"z"),str(player,"name"),false);
 if(pilotThird)marker(px,py+1,pz,"Pilot",true);
 box(g,left+width/2-5,top+height/2,11,1,Color(255,255,255,255),0);
 box(g,left+width/2,top+height/2-5,1,11,Color(255,255,255,255),0);
}
void drawPilot(Graphics& g,float W,float H){
 box(g,0,42,W,H-42,Color(255,15,25,28),0);
 txt(g,"PILOT VIEW",22,53,220,28,Color(255,124,225,198),19);
 txt(g,"Click to look  /  WASD move  /  Ctrl sprint  /  Space jump  /  F5 camera  /  T chat  /  "+pilotBinding("clickgui")+" for modules",22,84,W-44,25,theme("Text"),11);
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
