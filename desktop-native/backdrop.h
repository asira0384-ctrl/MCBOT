#pragma once
// v0.3.49: procedural backgrounds and panel shaders, drawn on the CPU into a
// small 32-bit buffer (a fraction of the window size) and scaled up by the
// caller. Platform-independent; tests/backdrop.cpp renders every mode on
// Linux, checks the output and times it.
//
// Modes: Galaxy, Starfield, Aurora, Gradient, Particles (also as panel
// shaders) and Black Hole, Space, Landscape (backgrounds).
// Parallax: px, py in -1..1 (mouse position); layers move by different
// amounts so the picture seems to have depth.
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <string>
#include <vector>

namespace backdrop {
struct RGB { float r=0,g=0,b=0; };
inline RGB rgb(uint32_t hex){return {((hex>>16)&255)/255.f,((hex>>8)&255)/255.f,(hex&255)/255.f};}
inline RGB mix(RGB a,RGB b,float t){return {a.r+(b.r-a.r)*t,a.g+(b.g-a.g)*t,a.b+(b.b-a.b)*t};}
inline RGB scale(RGB a,float s){return {a.r*s,a.g*s,a.b*s};}

struct Params {
 std::string mode="Galaxy";
 double time=0;          // seconds (already multiplied by the speed setting)
 float intensity=1;      // brightness of the moving parts, 0.2..2
 uint32_t a=0x7c5cff,b=0x2bd2ff,c=0xff7ac8;   // palette
 float px=0,py=0;        // parallax, -1..1
 float parallax=.3f;     // strength, 0..1
 uint32_t seed=1;
 bool transparent=false; // panel shaders: alpha follows brightness
};

inline uint32_t hash(uint32_t x){x^=x>>16;x*=0x7feb352d;x^=x>>15;x*=0x846ca68b;x^=x>>16;return x;}
inline float hashf(uint32_t x){return (hash(x)&0xffffff)/float(0x1000000);}
inline float smooth(float t){return t*t*(3-2*t);}
// value noise on a 256 x 256 wrapping lattice
inline float noise(float x,float y,uint32_t seed){
 const int xi=(int)std::floor(x),yi=(int)std::floor(y);const float fx=smooth(x-xi),fy=smooth(y-yi);
 auto h=[&](int i,int j){return hashf(((uint32_t)(i&255))*73856093u^((uint32_t)(j&255))*19349663u^seed*83492791u);};
 const float a=h(xi,yi),b=h(xi+1,yi),c=h(xi,yi+1),d=h(xi+1,yi+1);
 return a+(b-a)*fx+(c-a)*fy+(a-b-c+d)*fx*fy;
}
// atan2 within ~0.005 rad (fast enough per pixel)
inline float fastAtan2(float y,float x){
 const float ax=std::fabs(x),ay=std::fabs(y);const float mn=std::min(ax,ay),mx=std::max(ax,ay)+1e-12f;const float a=mn/mx,s=a*a;
 float r=((-.0464964749f*s+.15931422f)*s-.327622764f)*s*a+a;
 if(ay>ax)r=1.57079637f-r;if(x<0)r=3.14159274f-r;if(y<0)r=-r;return r;
}
// natural log, ~1e-3 relative error
inline float fastLog(float x){union{float f;uint32_t i;}u{x};const float e=(float)((int)((u.i>>23)&255)-127);u.i=(u.i&0x7fffff)|0x3f800000;const float m=u.f;return (e+((-.34484843f*m+2.02466578f)*m-.67487759f))*.69314718f;}
inline float fbm(float x,float y,uint32_t seed,int octaves=4){float s=0,amp=.5f,f=1;for(int i=0;i<octaves;++i){s+=amp*noise(x*f,y*f,seed+i*17);f*=2.03f;amp*=.5f;}return s;}

// Cached data that only depends on size, mode and seed (stars, nebula, ridges).
struct Cache {
 int w=0,h=0;std::string mode;uint32_t seed=0;
 struct Star { float x,y,size,bright,phase,depth; };
 std::vector<Star> stars;
 std::vector<float> nebula;     // (w*2) x (h*2) for parallax scrolling
 int nw=0,nh=0;
 std::vector<float> ridge[3];   // landscape heights for 3 layers, width w*2
 void build(int W,int H,const std::string& m,uint32_t s){
  w=W;h=H;mode=m;seed=s;stars.clear();
  const int count=std::clamp(W*H/(m=="Starfield"?110:m=="Space"||m=="Black Hole"?160:260),20,4000);
  for(int i=0;i<count;++i){const uint32_t k=s*7919u+i*31u;const float d=hashf(k+3);
   stars.push_back({hashf(k+1),hashf(k+2),d>.97f?1.6f:d>.85f?1.f:.6f,.35f+.65f*hashf(k+4),hashf(k+5)*6.28f,.2f+.8f*hashf(k+6)});}
  nebula.clear();nw=nh=0;
  if(m=="Space"||m=="Galaxy"||m=="Starfield"||m=="Black Hole"||m=="Aurora"){
   nw=std::max(8,W*5/4);nh=std::max(8,H*5/4);nebula.resize((size_t)nw*nh);
   const float sc=3.2f/std::max(nw,nh);
   for(int y=0;y<nh;++y)for(int x=0;x<nw;++x){float v=fbm(x*sc*1.7f,y*sc*1.7f,s+11,5);v=std::max(0.f,v-.42f)*1.9f;nebula[(size_t)y*nw+x]=v*v;}
  }
  for(auto& r:ridge)r.clear();
  if(m=="Landscape")for(int l=0;l<3;++l){ridge[l].resize((size_t)W*2+2);for(int x=0;x<(int)ridge[l].size();++x){const float t=x/(float)W;ridge[l][x]=fbm(t*(2.2f+l*1.7f),l*9.f,s+40+l,5);}}
 }
};

inline void put(uint32_t* row,int x,RGB c,float alpha){
 const float r=std::clamp(c.r,0.f,1.f),g=std::clamp(c.g,0.f,1.f),b=std::clamp(c.b,0.f,1.f),a=std::clamp(alpha,0.f,1.f);
 // premultiplied BGRA (GDI+ PixelFormat32bppPARGB / DIB)
 row[x]=((uint32_t)(a*255+.5f)<<24)|((uint32_t)(r*a*255+.5f)<<16)|((uint32_t)(g*a*255+.5f)<<8)|(uint32_t)(b*a*255+.5f);
}

// Renders into `px` (w x h, `stride` pixels per row).
inline void render(uint32_t* px,int w,int h,int stride,const Params& p,Cache& cache){
 if(w<=0||h<=0)return;
 if(cache.w!=w||cache.h!=h||cache.mode!=p.mode||cache.seed!=p.seed)cache.build(w,h,p.mode,p.seed);
 const RGB A=rgb(p.a),B=rgb(p.b),C=rgb(p.c);
 const float t=(float)p.time,I=std::clamp(p.intensity,.1f,3.f);
 const float par=std::clamp(p.parallax,0.f,1.f);
 const float ox=p.px*par,oy=p.py*par;              // -par..par
 const float minDim=(float)std::min(w,h);
 std::vector<RGB> buf((size_t)w*h);
 auto at=[&](int x,int y)->RGB&{return buf[(size_t)y*w+x];};
 const std::string& m=p.mode;
 // ---- base layer ----
 if(m=="Gradient"){
  const float ang=t*.07f;const float ca=std::cos(ang),sa=std::sin(ang);
  for(int y=0;y<h;++y)for(int x=0;x<w;++x){
   const float u=((x-w*.5f)*ca+(y-h*.5f)*sa)/std::max(w,h)+.5f+ox*.15f;
   const float v=.5f+.5f*std::sin(u*3.1f+t*.35f);
   RGB c=mix(mix(A,B,smooth(std::clamp(u,0.f,1.f))),C,v*.35f);
   at(x,y)=scale(c,.55f+.25f*I*.5f);
  }
 }else{
  // night sky: dark, slightly tinted with the palette
  // (panel shaders: no sky, only the light parts are drawn over the panel)
  const RGB top=scale(mix(A,RGB{0,0,0},.82f),1),bottom=scale(mix(B,RGB{0,0,0},.88f),1);
  if(!p.transparent)for(int y=0;y<h;++y){const RGB c=mix(top,bottom,y/(float)h);for(int x=0;x<w;++x)at(x,y)=c;}
 }
 // ---- nebula (scrolls with parallax, drifts slowly) ----
 if(!cache.nebula.empty()&&m!="Gradient"){
  const float sx=(ox*.5f+.5f)*(cache.nw-w)+t*1.5f,sy=(oy*.5f+.5f)*(cache.nh-h);
  const float k=(m=="Space"?1.25f:m=="Galaxy"?.55f:m=="Aurora"?.18f:.4f)*I;
  for(int y=0;y<h;++y){const int ny=std::clamp((int)(y+sy),0,cache.nh-1);
   for(int x=0;x<w;++x){const int nx=((int)(x+sx)%cache.nw+cache.nw)%cache.nw;const float v=cache.nebula[(size_t)ny*cache.nw+nx]*k;
    if(v<=0)continue;const float hue=.5f+.5f*std::sin((x+sx)*.011f+(y+sy)*.007f);RGB c=mix(A,C,hue);RGB& o=at(x,y);o.r+=c.r*v;o.g+=c.g*v;o.b+=c.b*v;}}
 }
 // ---- mode specific ----
 const float cx=w*(.5f-ox*.06f),cy=h*(.5f-oy*.06f);
 if(m=="Galaxy"){
  // logarithmic spiral arms rotating slowly around the centre, tilted disc
  const float R=minDim*.55f,rot=t*.08f;
  for(int y=0;y<h;++y)for(int x=0;x<w;++x){
   const float dx=(x-cx)/R,dy=(y-cy)/(R*.55f);const float r=std::sqrt(dx*dx+dy*dy);if(r>1.6f)continue;
   const float th=fastAtan2(dy,dx);
   const float a0=.5f+.5f*std::cos(2*(th-rot)-fastLog(r+.05f)*4.2f);const float arm=a0*a0*a0;
   const float fall=1/(1+r*2.4f+r*r*2.9f);
   const float core=r<.45f?std::exp(-r*r*28):0.f;
   RGB c=mix(B,A,std::clamp(r*1.2f,0.f,1.f));
   RGB& o=at(x,y);const float v=(arm*fall*.9f+core*1.4f)*I;
   o.r+=c.r*v+core*.6f*I;o.g+=c.g*v+core*.5f*I;o.b+=c.b*v+core*.45f*I;
  }
 }else if(m=="Aurora"){
  for(int x=0;x<w;++x){
   const float u=x/(float)w+ox*.08f;
   for(int band=0;band<3;++band){
    const float base=h*(.28f+.12f*band)+std::sin(u*6.2f+t*.5f+band*1.7f)*h*.06f+std::sin(u*15.f-t*.8f+band)*h*.02f;
    const float height=h*(.22f+.05f*std::sin(u*9+t+band));
    const float flicker=.65f+.35f*std::sin(u*40+t*2.3f+band*2);
    const RGB c=band==0?B:band==1?A:C;
    for(int y=std::max(0,(int)(base-height));y<std::min(h,(int)(base+h*.05f));++y){
     const float d=(base-y)/height;float v=d<0?std::exp(d*14):std::exp(-d*2.6f)*(1-d);
     v*=flicker*.55f*I;if(v<=0)continue;RGB& o=at(x,y);o.r+=c.r*v;o.g+=c.g*v;o.b+=c.b*v;
    }
   }
  }
 }else if(m=="Black Hole"){
  const float Rs=minDim*.11f;   // event horizon radius (px)
  const float diskR=Rs*3.2f,spin=t*.6f;
  for(int y=0;y<h;++y)for(int x=0;x<w;++x){
   const float dx=x-cx,dy=y-cy;const float r=std::sqrt(dx*dx+dy*dy);RGB& o=at(x,y);
   // accretion disc seen at a low angle: an ellipse, brighter on the side moving towards us
   const float ey=dy/.28f;const float re=std::sqrt(dx*dx+ey*ey);
   const float q=(re-diskR)/(diskR*.42f);const float ring=q*q<16?std::exp(-q*q):0.f;
   const float th=ring>.01f?fastAtan2(ey,dx):0.f;
   const float streak=.6f+.4f*std::sin(th*7-spin*3+re*.08f);
   const float doppler=.55f+.45f*std::cos(th-1.2f);
   const bool front=dy>0||re>diskR*1.35f;
   if(ring>.01f&&(front||r>Rs)){const RGB c=mix(C,RGB{1,.9f,.7f},.5f);const float v=ring*streak*doppler*1.6f*I;o.r+=c.r*v;o.g+=c.g*v*.8f;o.b+=c.b*v*.6f;}
   // photon ring and the shadow
   const float pq=(r-Rs*1.12f)/(Rs*.06f);const float photon=pq*pq<16?std::exp(-pq*pq):0.f;o.r+=photon*1.1f*I;o.g+=photon*.85f*I;o.b+=photon*.6f*I;
   if(r<Rs){const float k=r/Rs,k3=k*k*k;const float front=dy>0?std::clamp(ring*1.3f,0.f,1.f):0.f;o=scale(o,k3*k3*.15f*(1-front)+front);}
  }
 }else if(m=="Landscape"){
  // moon
  const float mx=w*.74f-ox*w*.02f,my=h*.24f-oy*h*.02f,mr=minDim*.07f;
  for(int y=std::max(0,(int)(my-mr*4));y<std::min(h,(int)(my+mr*4));++y)for(int x=std::max(0,(int)(mx-mr*4));x<std::min(w,(int)(mx+mr*4));++x){
   const float d=std::hypot(x-mx,y-my)/mr;RGB& o=at(x,y);
   if(d<1){o=mix(o,RGB{.95f,.93f,.86f},.92f);}else{const float gl=std::exp(-(d-1)*1.6f)*.25f*I;o.r+=gl;o.g+=gl;o.b+=gl*.9f;}
  }
 }
 // ---- stars (all modes but Gradient), twinkling, depth-dependent parallax ----
 if(m!="Gradient"&&m!="Particles"){
  const float Rs=minDim*.11f;
  for(auto& s:cache.stars){
   float x=s.x*w-ox*w*.05f*s.depth*(m=="Landscape"?.5f:1),y=s.y*h-oy*h*.05f*s.depth;
   if(m=="Starfield"){x=std::fmod(x+t*6*s.depth+w*4,(float)w);}
   if(m=="Landscape"&&y>h*.62f)continue;
   if(m=="Black Hole"){ // gravitational lensing: push apparent positions away from the hole
    const float dx=x-cx,dy=y-cy;const float r=std::max(1.f,std::sqrt(dx*dx+dy*dy));const float k=1+Rs*Rs*1.8f/(r*r);x=cx+dx*k;y=cy+dy*k;if(r<Rs*1.05f)continue;}
   const int xi=(int)x,yi=(int)y;if(xi<0||yi<0||xi>=w||yi>=h)continue;
   const float tw=.75f+.25f*std::sin(t*2.2f+s.phase);
   const float v=s.bright*tw*std::min(1.6f,I*1.1f);
   RGB& o=at(xi,yi);o.r+=v;o.g+=v;o.b+=v*1.05f;
   if(s.size>1){for(int k=0;k<4;++k){const int ax=xi+(k==0)-(k==1),ay=yi+(k==2)-(k==3);if(ax>=0&&ay>=0&&ax<w&&ay<h){RGB& n=at(ax,ay);n.r+=v*.35f;n.g+=v*.35f;n.b+=v*.4f;}}}
  }
 }
 if(m=="Landscape"){
  // three ridges, nearer ones darker and moving more with the mouse
  for(int l=0;l<3;++l){
   const float shift=(ox*.5f+.5f)*w*(.15f+.25f*l)+t*(1+l)*.8f;
   const float baseY=h*(.6f+.12f*l),amp=h*(.22f-.04f*l);
   const RGB col=scale(mix(A,RGB{0,0,0},.72f+.09f*l),1);
   for(int x=0;x<w;++x){
    const auto& r=cache.ridge[l];const int i=((int)(x+shift)%(int)r.size()+(int)r.size())%(int)r.size();
    const int top=(int)(baseY-r[i]*amp*1.6f+amp*.6f);
    for(int y=std::max(0,top);y<h;++y)at(x,y)=mix(col,scale(col,.6f),(y-top)/(float)h);
    if(top>=0&&top<h){RGB& o=at(x,top);o=mix(o,scale(B,.6f),.35f);}
   }
  }
 }
 if(m=="Particles"){
  // soft glowing dots rising slowly, wrapping around
  const int count=std::clamp(w*h/900,12,400);
  for(int i=0;i<count;++i){
   const uint32_t k=p.seed*131u+i*7u;const float depth=.3f+.7f*hashf(k+9);
   float x=hashf(k+1)*w-ox*w*.06f*depth+std::sin(t*.6f+i)*3;float y=std::fmod(hashf(k+2)*h-t*(4+10*depth)-oy*h*.06f*depth+h*8,(float)h);
   const float rad=1.2f+3.f*depth;const RGB c=mix(A,i%3==0?C:B,hashf(k+3));const float v=(.35f+.65f*depth)*I*.8f;
   for(int yy=(int)(y-rad*2);yy<=(int)(y+rad*2);++yy)for(int xx=(int)(x-rad*2);xx<=(int)(x+rad*2);++xx){
    if(xx<0||yy<0||xx>=w||yy>=h)continue;const float d=std::hypot(xx-x,yy-y)/rad;const float g=std::exp(-d*d)*v;RGB& o=at(xx,yy);o.r+=c.r*g;o.g+=c.g*g;o.b+=c.b*g;}
  }
 }
 // ---- output (soft tone curve keeps bright parts from clipping hard) ----
 for(int y=0;y<h;++y){uint32_t* row=px+(size_t)y*stride;
  for(int x=0;x<w;++x){RGB c=at(x,y);c.r=c.r/(1+c.r*.25f);c.g=c.g/(1+c.g*.25f);c.b=c.b/(1+c.b*.25f);
   float a=1;if(p.transparent){a=std::clamp(std::max(c.r,std::max(c.g,c.b))*1.4f,0.f,1.f);if(a>0){c.r/=a;c.g/=a;c.b/=a;}}
   put(row,x,c,a);}}
}

inline const std::vector<std::string>& modes(){static const std::vector<std::string> m={"Galaxy","Starfield","Aurora","Gradient","Particles","Black Hole","Space","Landscape"};return m;}
inline bool isMode(const std::string& m){for(auto& x:modes())if(x==m)return true;return false;}
// Quality: buffer size divisor of the window/panel size.
inline int divisor(const std::string& q){return q=="Low"?5:q=="High"?2:3;}
} // namespace backdrop
