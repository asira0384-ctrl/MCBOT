#pragma once
#include <d3d9.h>
#include <cstring>

class MapGPU {
 struct Vertex { float x,y,z,rhw; D3DCOLOR color; };
 ComImage<IDirect3D9> api;
 ComImage<IDirect3DDevice9> device;
 std::unique_ptr<Bitmap> cached;
 std::vector<BYTE> pixels;
 std::vector<Vertex> vertices;
 long long lastVersion=-1;
 int lastW=0,lastH=0, lastYaw=0,lastPitch=0;
 ULONGLONG retry=0;

 bool initialize(HWND window){
  if(device.p&&device.p->TestCooperativeLevel()==D3D_OK)return true;
  if(GetTickCount64()<retry)return false;
  retry=GetTickCount64()+7000;
  if(device.p){device.p->Release();device.p=nullptr;}
  if(!api.p)api.p=Direct3DCreate9(D3D_SDK_VERSION);
  if(!api.p)return false;
  D3DPRESENT_PARAMETERS params={};
  params.Windowed=TRUE;
  params.hDeviceWindow=window;
  params.SwapEffect=D3DSWAPEFFECT_DISCARD;
  params.BackBufferFormat=D3DFMT_UNKNOWN;
  return SUCCEEDED(api.p->CreateDevice(D3DADAPTER_DEFAULT,D3DDEVTYPE_HAL,window,
   D3DCREATE_SOFTWARE_VERTEXPROCESSING,&params,&device.p));
 }

 bool rasterize(int w,int h){
  auto d=device.p;
  ComImage<IDirect3DSurface9> target,depth,readback,original,originalDepth;
  if(FAILED(d->CreateRenderTarget(w,h,D3DFMT_A8R8G8B8,D3DMULTISAMPLE_NONE,0,FALSE,&target.p,nullptr))||
   FAILED(d->CreateDepthStencilSurface(w,h,D3DFMT_D16,D3DMULTISAMPLE_NONE,0,TRUE,&depth.p,nullptr))||
   FAILED(d->CreateOffscreenPlainSurface(w,h,D3DFMT_A8R8G8B8,D3DPOOL_SYSTEMMEM,&readback.p,nullptr))||
   FAILED(d->GetRenderTarget(0,&original.p)))return false;
  d->GetDepthStencilSurface(&originalDepth.p);
  d->SetDepthStencilSurface(nullptr);
  const bool configured=SUCCEEDED(d->SetRenderTarget(0,target.p))&&SUCCEEDED(d->SetDepthStencilSurface(depth.p));
  bool drew=false;
  if(configured){
   d->SetRenderState(D3DRS_ZENABLE,D3DZB_TRUE);
   d->SetRenderState(D3DRS_ZWRITEENABLE,TRUE);
   d->SetRenderState(D3DRS_CULLMODE,D3DCULL_NONE);
   d->SetRenderState(D3DRS_LIGHTING,FALSE);
   d->SetFVF(D3DFVF_XYZRHW|D3DFVF_DIFFUSE);
   d->Clear(0,nullptr,D3DCLEAR_TARGET|D3DCLEAR_ZBUFFER,D3DCOLOR_XRGB(18,21,30),1.f,0);
   if(SUCCEEDED(d->BeginScene())){
    drew=vertices.empty()||SUCCEEDED(d->DrawPrimitiveUP(D3DPT_TRIANGLELIST,
     (UINT)(vertices.size()/3),vertices.data(),sizeof(Vertex)));
    d->EndScene();
   }
  }
  d->SetDepthStencilSurface(nullptr);
  d->SetRenderTarget(0,original.p);
  d->SetDepthStencilSurface(originalDepth.p);
  D3DLOCKED_RECT lock={};
  if(!drew||FAILED(d->GetRenderTargetData(target.p,readback.p))||
   FAILED(readback.p->LockRect(&lock,nullptr,D3DLOCK_READONLY)))return false;
  cached.reset();
  pixels.resize(w*h*4);
  for(int y=0;y<h;y++)std::memcpy(pixels.data()+y*w*4,static_cast<const BYTE*>(lock.pBits)+y*lock.Pitch,w*4);
  readback.p->UnlockRect();
  cached=std::make_unique<Bitmap>(w,h,w*4,PixelFormat32bppRGB,pixels.data());
  return cached->GetLastStatus()==Ok;
 }

public:
 bool draw(Graphics&g,HWND window,const J&map,float x,float y,float width,float height,int yawDeg,int pitchDeg){
  int w=std::clamp((int)width,100,768),h=std::clamp((int)height,80,640);
  long long version=(long long)number(map,"at");
  if(!cached||lastVersion!=version||lastW!=w||lastH!=h||lastYaw!=yawDeg||lastPitch!=pitchDeg){
   if(!initialize(window))return false;
   int size=map.value("size",0);
   if(size<1||size>256||!map.contains("heights")||!map.contains("palette")||
    map["heights"].size()!=(size_t)size*size||map["cells"].size()!=(size_t)size*size)return false;
   auto&heights=map["heights"];
   auto&palette=map["palette"];
   auto&cells=map["cells"];
   constexpr float pi=3.141592654f;
   float yaw=yawDeg*pi/180, pitch=pitchDeg*pi/180, cs=std::cos(yaw), sn=std::sin(yaw);
   float incline=std::sin(pitch),rise=std::cos(pitch);
   float scale=std::min(w,h)*.86f/size,base=0;
   int seen=0;
   for(const auto&p:heights)if(p.is_number()){base+=p.get<float>();seen++;}
   if(seen)base/=seen;
   auto project=[&](float x0,float level,float z0,D3DCOLOR c){
    x0-=size*.5f;z0-=size*.5f;level-=base;
    float side=x0*cs-z0*sn,ahead=x0*sn+z0*cs;
    return Vertex{w*.5f+side*scale,h*.53f+(ahead*incline-level*rise)*scale,
     std::clamp(.5f-(ahead*rise+level*incline)/1400.f,.01f,.99f),1.f,c};
   };
   auto quad=[&](Vertex a,Vertex b,Vertex c,Vertex d){
    vertices.insert(vertices.end(),{a,b,c,a,c,d});
   };
   vertices.clear();
   for(int rz=0;rz<size;rz++)for(int rx=0;rx<size;rx++){
    int i=rz*size+rx;
    if(!heights[i].is_number()||!cells[i].is_number_integer())continue;
    int id=cells[i].get<int>();
    if(id<=0||id>=(int)palette.size()||!palette[id].is_string())continue;
    const auto color=terrain(palette[id].get<std::string>());
    auto rgb=[&](float m){return D3DCOLOR_XRGB((int)(m*color.GetR()),(int)(m*color.GetG()),(int)(m*color.GetB()));};
    float top=heights[i].get<float>()+1;
    auto c=rgb(1);
    quad(project(rx,top,rz,c),project(rx+1,top,rz,c),project(rx+1,top,rz+1,c),project(rx,top,rz+1,c));
    // Only connect cliffs whose neighbouring surface is also known.
    for(int side=0;side<4;side++){
     int nx=rx+(side==0?-1:side==1?1:0),nz=rz+(side==2?-1:side==3?1:0);
     if(nx<0||nx>=size||nz<0||nz>=size||!heights[nz*size+nx].is_number())continue;
     float bottom=heights[nz*size+nx].get<float>()+1;
     if(bottom>=top)continue;
     c=rgb(side<2?.64f:.8f);
     int ax=rx+(side==1?1:0),az=rz+(side==3?1:0);
     int bx=ax+(side>=2?1:0),bz=az+(side<2?1:0);
     quad(project(ax,top,az,c),project(bx,top,bz,c),project(bx,bottom,bz,c),project(ax,bottom,az,c));
    }
   }
   const float step=std::max(1,map.value("step",1));
   for(const auto&player:map.value("players",J::array())){
    if(!player.value("own",false)||!player.contains("position"))continue;
    const auto&position=player["position"];
    float rx=(number(position,"x")-map.value("x",0))/step,rz=(number(position,"z")-map.value("z",0))/step;
    if(rx<0||rx>=size||rz<0||rz>=size)continue;
    const auto c=D3DCOLOR_XRGB(109,228,231);
    float level=number(position,"y");
    vertices.insert(vertices.end(),{project(rx,level+2,rz,c),project(rx-.8f,level,rz,c),project(rx+.8f,level,rz,c)});
   }
   if(!rasterize(w,h))return false;
   lastVersion=version;lastW=w;lastH=h;lastYaw=yawDeg;lastPitch=pitchDeg;
  }
  g.DrawImage(cached.get(),RectF(x,y,width,height));
  return true;
 }
};
