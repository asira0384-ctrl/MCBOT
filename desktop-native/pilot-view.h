#pragma once

#include "binds.h"
const std::vector<std::string> pilotModules={"KillAura","CrystalAura","AutoEat","AutoArmor","AutoTotem"};
std::string pilotBinding(const std::string& name){
 if(prefs.contains("pilotBindings")&&prefs["pilotBindings"].is_object())return str(prefs["pilotBindings"],name,name=="clickgui"?"P":"");
 return name=="clickgui"?"P":"";
}
// v0.3.45: every catalog module can be bound (was: the five above only).
std::map<std::string,std::string> bindMap(){
 std::map<std::string,std::string> out={{"clickgui",pilotBinding("clickgui")}};
 if(prefs.contains("pilotBindings")&&prefs["pilotBindings"].is_object())
  for(auto& [k,v]:prefs["pilotBindings"].items())if(v.is_string()&&!v.get<std::string>().empty()&&(k=="clickgui"||catalog.contains(k)))out[k]=v.get<std::string>();
 return out;
}
std::vector<std::string> bindableModules(){std::vector<std::string> out;for(auto& [k,v]:catalog.items())out.push_back(k);return out;}
std::vector<int> pilotMovementKeys(){std::vector<int> out;for(int i=0;i<7;++i)out.push_back(prefs.contains("pilotKeys")?prefs["pilotKeys"].value(pilotNames[i],pilotDefaults[i]):pilotDefaults[i]);return out;}
bool guiHidden=false;
// Returns true when the message was a .b command (handled locally, never sent to chat).
bool runBindCommand(const std::string& message){
 if(message.rfind(".b",0)!=0||(message.size()>2&&message[2]!=' '))return false;
 auto current=bindMap();
 auto c=binds::parse(message,bindableModules(),current,binds::reserved(pilotMovementKeys()));
 if(c.kind==binds::Command::Invalid)throw std::runtime_error(c.error);
 if(c.kind==binds::Command::List){std::string text;for(auto& [m,k]:current)text+=(text.empty()?"":", ")+m+"="+k;toast(text.empty()?"No binds":text);return true;}
 if(c.kind==binds::Command::Unbind){prefs["pilotBindings"][c.module]="";persist();toast(c.module+" unbound");return true;}
 prefs["pilotBindings"][c.module]=c.key;persist();toast(c.module+" bound to "+c.key);return true;
}
// A bound key outside text fields: ClickGUI key opens the Pilot menu (Pilot
// view) or hides/shows the panels (main view); module keys toggle the module.
bool pressBound(const std::string& key){
 if(key==pilotBinding("clickgui")){if(pilotView){pilotMenu=!pilotMenu;pilotMouse=false;}else guiHidden=!guiHidden;return true;}
 auto m=binds::moduleFor(bindMap(),key);
 if(!m.empty()&&catalog.contains(m)){sendModule(m,!on(m));toast(m+(on(m)?" ON":" OFF"));return true;}
 return false;
}
struct PilotTiles{
 const BYTE* pixels=nullptr;
 std::map<std::string,std::array<int,3>> lookup;
 PilotTiles(){
 auto resource=FindResourceW(instance,MAKEINTRESOURCEW(301),RT_RCDATA);if(!resource)return;
 auto begin=(const BYTE*)LockResource(LoadResource(instance,resource));auto end=begin+SizeofResource(instance,resource);if(end-begin<8)return;
 unsigned count,rows;memcpy(&count,begin,4);memcpy(&rows,begin+4,4);pixels=begin+8;if(count>(end-pixels)/768)return;
 auto cursor=pixels+count*768;for(unsigned i=0;i<rows&&cursor<end;i++){auto term=(const BYTE*)memchr(cursor,0,end-cursor);if(!term||end-term<13)break;
 std::array<int,3> ids;memcpy(ids.data(),term+1,12);for(auto& id:ids)if(id<0||unsigned(id)>=count)id=-1;
 lookup.emplace(std::string((const char*)cursor,term-cursor),ids);cursor=term+13;}
 }
};
void drawPilotScene(Graphics& g,float left,float top,float width,float height){
 if(!pilotScene.value("connected",false)){txt(g,"Waiting for live terrain",left,top,width,36,theme("Text"),13);return;}
 const int rw=std::clamp(int(width*.48f),320,850),rh=std::clamp(int(rw*height/width),128,650);
 const auto& scene=pilotScene;
 int n=scene.value("width",0),h=scene.value("height",0);
 if(n<=0||n>97||h<=0||h>40)return;
 static std::vector<int> cells;static unsigned cached=~0u;
 static std::vector<std::vector<unsigned>> atlas;static PilotTiles tiles;static std::vector<std::array<int,3>> faces;static std::vector<std::vector<std::array<double,6>>> geometry;
 if(cached!=pilotRevision){cached=pilotRevision;if(scene.contains("runs")){cells.clear();const auto& runs=scene.at("runs");for(size_t i=0;i+1<runs.size();i+=2){int count=runs[i+1].get<int>();if(count<1||cells.size()+count>size_t(n*n*h))return;cells.insert(cells.end(),count,runs[i].get<int>());}}else cells=scene.at("cells").get<std::vector<int>>();atlas.clear();faces.clear();geometry.clear();if(scene.contains("shapes"))geometry=scene["shapes"].get<decltype(geometry)>();
 for(auto& entry:scene.at("palette")){auto name=entry.get<std::string>();auto base=terrain(name);auto found=tiles.lookup.find(name);faces.push_back(found==tiles.lookup.end()?std::array<int,3>{-1,-1,-1}:found->second);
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
  if(i<0||i>=n||j<0||j>=h||k<0||k>=n)return 0;
 const int id=cells[(j*n+k)*n+i];if(id<=0||size_t(id)>=geometry.size()||geometry[id].empty())return id;
 x-=std::floor(x);y-=std::floor(y);z-=std::floor(z);
 for(const auto& b:geometry[id])if(x>=b[0]&&y>=b[1]&&z>=b[2]&&x<b[3]&&y<b[4]&&z<b[5])return id;
 return 0;
 };
 const auto& pos=scene.at("position");
 double px=number(pos,"x"),py=number(pos,"y"),pz=number(pos,"z");
 static double viewX=0,viewY=0,viewZ=0;static ULONGLONG lastFrame=0;
 auto now=GetTickCount64();double blend=1-std::exp(-double(now-lastFrame)/68.);
 if(!lastFrame||std::hypot(px-viewX,pz-viewZ)>4||std::abs(py-viewY)>4)blend=1;
 double dt=std::min(.05,double(now-lastFrame)*.001);
 int fwd=!!(pilotHeld&1)-!!(pilotHeld&2),side=!!(pilotHeld&8)-!!(pilotHeld&4);double len=std::hypot(fwd,side);
 if(len&&std::hypot(viewX-px,viewZ-pz)<.8){double step=dt*((pilotHeld&64)?1.3:(pilotHeld&32)?5.6:4.2)/len;
 double x=viewX+step*(std::sin(pilotYaw)*fwd+std::cos(pilotYaw)*side),z=viewZ+step*(std::cos(pilotYaw)*fwd-std::sin(pilotYaw)*side);
 if(!at(x,py+.2,z)&&!at(x,py+1.55,z)){viewX=x;viewZ=z;blend=std::min(blend,dt*3);}}
 viewX+=(px-viewX)*blend;viewY+=(py-viewY)*blend;viewZ+=(pz-viewZ)*blend;lastFrame=now;
 px=viewX;py=viewY;pz=viewZ;
 double sy=std::sin(pilotYaw),cy=std::cos(pilotYaw),sp=std::sin(pilotPitch),cp=std::cos(pilotPitch);
 double ex=px,ey=py+1.62,ez=pz;
 if(pilotThird)for(int step=1;step<=15;step++){
  double t=.2*step,dir=pilotCamera==2?-1.:1.,x=px-sy*t*dir,z=pz-cy*t*dir,y=py+1.62-sp*t*dir;
  if(at(x,y,z))break;
  ex=x;ey=y;ez=z;
 }
 if(pilotCamera==2){sy=-sy;cy=-cy;sp=-sp;}
 Bitmap frame(rw,rh,PixelFormat32bppARGB);BitmapData bits;
 Rect rect(0,0,rw,rh);
 if(frame.LockBits(&rect,ImageLockModeWrite,PixelFormat32bppARGB,&bits)!=Ok)return;
 std::vector<float> depth(rw*rh);
 int dim=scene.value("dimension",0);
 for(int j=0;j<rh;j++)for(int i=0;i<rw;i++){
  double u=(i+.5-rw*.5)/(rh*.8),v=(rh*.5-j-.5)/(rh*.8);
  double dx=sy*(cp-v*sp)+cy*u,dy=sp+v*cp,dz=cy*(cp-v*sp)-sy*u;
  unsigned argb=dim==1?0xff49272b:0xff84b0d0;float distance=64;
  int ix=int(std::floor(ex)),iy=int(std::floor(ey)),iz=int(std::floor(ez));
  int ax=dx>0?1:-1,ay=dy>0?1:-1,az=dz>0?1:-1;
  double hx=1/std::max(std::abs(dx),1e-9),hy=1/std::max(std::abs(dy),1e-9),hz=1/std::max(std::abs(dz),1e-9);
  double tx=(ax==1?ix+1-ex:ex-ix)*hx,ty=(ay==1?iy+1-ey:ey-iy)*hy,tz=(az==1?iz+1-ez:ez-iz)*hz;
  for(int step=0;step<170;step++){double t;int side;
   if(tx<ty&&tx<tz){t=tx;tx+=hx;ix+=ax;side=0;}else if(ty<tz){t=ty;ty+=hy;iy+=ay;side=1;}else{t=tz;tz+=hz;iz+=az;side=2;}
   int X=ix-ox,Y=iy-oy,Z=iz-oz;if(X<0||X>=n||Y<0||Y>=h||Z<0||Z>=n)break;
   int id=cells[(Y*n+Z)*n+X];if(id<=0||id>=int(atlas.size()))continue;
   if(size_t(id)<geometry.size()&&!geometry[id].empty()){
    double best=std::min({tx,ty,tz})+1e-5;bool hit=false;int face=side;
    const double start[]={ex-ix,ey-iy,ez-iz},ray[]={dx,dy,dz};
    for(const auto& bounds:geometry[id]){
     double enter=t,leave=best;int axis=side;
     for(int a=0;a<3;a++){
      if(std::abs(ray[a])<1e-9){if(start[a]<bounds[a]||start[a]>bounds[a+3]){leave=-1;break;}continue;}
      double p=(bounds[a]-start[a])/ray[a],q=(bounds[a+3]-start[a])/ray[a];if(p>q)std::swap(p,q);
      if(p>enter){enter=p;axis=a;}leave=std::min(leave,q);
     }
     if(enter<=leave&&enter<best){hit=true;best=enter;face=axis;}
    }
    if(!hit)continue;t=best;side=face;
   }
   double u=side==0?ez+dz*t:ex+dx*t,v=side==1?ez+dz*t:-(ey+dy*t);
   auto col=atlas[id][(int(std::floor(v*16))&15)*16+(int(std::floor(u*16))&15)];
   int tile=faces[id][side==1?(ay<0?1:2):0];if(tile>=0){int uv=(int(std::floor(v*16))&15)*16+(int(std::floor(u*16))&15);auto pixel=tiles.pixels+tile*768+uv*3;col=(pixel[0]<<16)|(pixel[1]<<8)|pixel[2];}
   double shade=(side==1?(ay<0?1.:.62):side==0?.86:.73)*(1.-std::min(.27,t*.008));
   argb=0xff000000|(unsigned(((col>>16)&255)*shade)<<16)|(unsigned(((col>>8)&255)*shade)<<8)|unsigned((col&255)*shade);distance=float(t);break;
  }
  depth[j*rw+i]=distance;
  reinterpret_cast<unsigned*>(static_cast<char*>(bits.Scan0)+j*bits.Stride)[i]=argb;
 }
 frame.UnlockBits(&bits);
 auto old=g.GetInterpolationMode();g.SetInterpolationMode(InterpolationModeHighQualityBilinear);
 g.DrawImage(&frame,RectF(left,top,width,height));g.SetInterpolationMode(old);
 auto marker=[&](double x,double y,double z,const std::string& name,bool own){
  double rx=x-ex,ry=y-ey,rz=z-ez,f=rx*sy+rz*cy;
  double d=f*cp+ry*sp;if(d<.25||d>48)return;
  double sx=rw*.5+(rx*cy-rz*sy)/d*rh*.8,sz=rh*.5-(ry*cp-f*sp)/d*rh*.8;
  if(sx<0||sx>=rw||sz<0||sz>=rh||d>depth[int(sz)*rw+int(sx)]+.2)return;
  float x2=left+float(sx/rw)*width,y2=top+float(sz/rh)*height;
  float r=std::clamp(float(height/d*.026),3.f,32.f);
  float unit=height*.8f/float(d)/16.f;
  if(!own&&name.find("crystal")!=std::string::npos){PointF diamond[]={{x2,y2-8*unit},{x2+5*unit,y2},{x2,y2+8*unit},{x2-5*unit,y2}};SolidBrush b(Color(225,219,121,226));g.FillPolygon(&b,diamond,4);return;}
  const int parts[][4]={{-4,-13,8,8},{-4,-5,8,12},{-8,-5,4,12},{4,-5,4,12},{-4,7,4,12},{0,7,4,12}};
  for(int part=0;part<6;part++){auto& q=parts[part];
   if(own&&scene.contains("skin")&&scene["skin"].is_array()&&scene["skin"].size()==6&&scene["skin"][part].size()==q[2]*q[3]){
    for(int j=0;j<q[3];j++)for(int i=0;i<q[2];i++){SolidBrush brush(Color(0xff000000u|scene["skin"][part][j*q[2]+i].get<unsigned>()));
     g.FillRectangle(&brush,x2+(q[0]+i)*unit,y2+(q[1]+j)*unit,unit+.4f,unit+.4f);}
   }else box(g,x2+q[0]*unit,y2+q[1]*unit,q[2]*unit,q[3]*unit,part==0?Color(255,171,126,95):part<4?Color(255,57,129,135):Color(255,58,64,100),0);
  }
  if(!own)txt(g,name,x2-30,y2-unit*14-15,125,16,theme("Text"),10);
 };
 static std::map<std::string,std::array<double,3>> tracked;
 std::set<std::string> visible;
 for(const auto& player:arrayMember(scene,"players")){auto id=str(player,"id",str(player,"name"));visible.insert(id);std::array<double,3> next={number(player,"x"),number(player,"y"),number(player,"z")};
 auto& prev=tracked.try_emplace(id,next).first->second;for(int axis=0;axis<3;axis++)prev[axis]+=(next[axis]-prev[axis])*(std::abs(next[axis]-prev[axis])>4?1.:1.-std::exp(-dt*10));
 marker(prev[0],prev[1]+1,prev[2],str(player,"name"),false);}
 for(auto it=tracked.begin();it!=tracked.end();)if(!visible.count(it->first))it=tracked.erase(it);else ++it;
 if(pilotThird)marker(px,py+1,pz,"Pilot",true);
 box(g,left+width/2-5,top+height/2,11,1,Color(255,255,255,255),0);
 box(g,left+width/2,top+height/2-5,1,11,Color(255,255,255,255),0);
}
void drawPilot(Graphics& g,float W,float H){
 box(g,0,contentTop(),W,H-contentTop(),Color(255,15,25,28),0);
 drawPilotScene(g,0,contentTop(),W,H-46-contentTop());
 if(!pilotThird&&!pilotInventory){auto state=g.Save();float bob=(pilotHeld&15)?std::sin(GetTickCount64()*.013)*3.f:0.f;
 g.TranslateTransform(W*.82f,H*.80f+bob);g.RotateTransform(-25.f);float pixel=std::max(4.f,H*.011f);
 const auto& skin=arrayMember(pilotScene,"skin");
 for(int row=0;row<12;row++)for(int col=0;col<4;col++){unsigned rgb=skin.size()==6&&skin[2].size()==48?skin[2][(11-row)*4+col].get<unsigned>():(row<4?0xb7896a:0x367b85);
 SolidBrush brush(Color(0xff000000u|rgb));g.FillRectangle(&brush,col*pixel*2,row*pixel*2,pixel*2+.3f,pixel*2+.3f);}
 g.Restore(state);}
 if(pilotScene.contains("health")&&pilotScene["health"].is_number()){
  float hp=float(number(pilotScene,"health")),extra=float(number(pilotScene,"absorption"));int count=std::clamp(10+int(std::ceil(extra/2)),10,20);
  float cx=W*.5f-count*8.f,cy=H-111;
  for(int i=0;i<count;i++){
   float x=cx+16*i;PointF heart[]={{x,cy+3},{x+3,cy},{x+6,cy},{x+7,cy+2},{x+9,cy},{x+12,cy},{x+14,cy+3},{x+14,cy+6},{x+7,cy+13},{x,cy+6}};
   SolidBrush empty(Color(235,42,29,38));g.FillPolygon(&empty,heart,10);
   float level=std::clamp(i<10?hp-2*i:extra-2*(i-10),0.f,2.f);
   if(level>0){auto clip=g.Save();g.SetClip(RectF(x,cy,7.f*level,14),CombineModeIntersect);SolidBrush fill(i<10?Color(255,232,74,95):Color(255,238,191,73));g.FillPolygon(&fill,heart,10);g.Restore(clip);}
  }
 }
 auto chosen=bots();if(chosen.size()==1){auto inv=chosen[0]->value("inventory",J::array());float cell=std::min(38.f,W/10);
 for(int i=0;i<9&&i<int(inv.size());i++){float xx=(W-cell*9)/2+i*cell;bool selected=pilotSlot>=0?pilotSlot==i:inv[i].value("selected",false);box(g,xx,H-58-cell,cell-1,cell,selected?Color(245,125,132,139):Color(220,38,40,45),1);drawItem(g,inv[i],xx+2,H-56-cell,cell-4);if(selected&&!pilotThird)drawItem(g,inv[i],W*.78f,H*.72f,H*.135f);}
 if(pilotInventory){float xx=W/2-180,yy=70;box(g,xx-10,yy-8,380,H-150,Color(245,32,33,40),3);float first=yy+19;yy=drawInventory(g,xx,yy,360,false);
 for(int i=0;i<int(inv.size());i++)hit(xx+i%9*40,first+i/9*42,39,40,"pilot-store",std::to_string(i));
 int k=0;for(auto&v:arrayMember(pilotScene,"container")){drawItem(g,v,xx+k%9*36,yy+k/9*36,32);hit(xx+k%9*36,yy+k/9*36,35,35,"pilot-take",std::to_string(k));k++;}}
 }
 auto status=str(pilotScene,"status");if(!status.empty())txt(g,status,W*.25f,H-143,W*.70f,23,theme("Text"),12);
 float y=H-48;
 box(g,22,y,std::max(20.f,W-125),23,theme("Field",180),2);
 if(!(editWnd&&editing.m=="Pilot"))txt(g,sv("Pilot","Message").empty()?"Chat  /  .b clickgui P  /  .b KillAura E":sv("Pilot","Message"),28,y+4,W-135,20,theme("Text"),11);
 hit(22,y,std::max(20.f,W-125),23,"text","Pilot","Message");
 inlineButton(g,"Send",W-96,y,74,"pilot-send");
 if(!pilotMenu)return;
 float bx=22;box(g,bx,117,220,247,Color(245,32,33,40),3);
 for(int i=0;i<7;i++){int vk=prefs.contains("pilotKeys")?prefs["pilotKeys"].value(pilotNames[i],pilotDefaults[i]):pilotDefaults[i];char caption[48]={};GetKeyNameTextA(MapVirtualKeyA(vk,MAPVK_VK_TO_VSC)<<16,caption,48);
 inlineButton(g,std::string(pilotNames[i])+"   "+(pilotRebind==i?"Press key":caption),bx+8,125+i*32,202,"pilot-control",std::to_string(i));}
 float x=std::max(250.f,W-302);
 std::vector<std::string> menuModules=pilotModules;
 for(auto& [m,k]:bindMap())if(m!="clickgui"&&std::find(menuModules.begin(),menuModules.end(),m)==menuModules.end())menuModules.push_back(m);
 const float menuH=std::min(H-170.f,54.f+29.f*menuModules.size());
 box(g,x,117,273,menuH,Color(253,24,40,43),5);hit(x,117,273,menuH,"block");
 txt(g,"CLIENT CLICKGUI",x+12,130,250,26,Color(255,124,225,198),13);
 y=162;
 for(auto& name:menuModules){
  if(y+29>117+menuH)break;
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
 values["Pilot"]["Message"]="";
 if(!runBindCommand(message))enqueue("/api/desktop/chat",{{"target",target},{"type","public"},{"message",message}});
}
