// Linux test + benchmark for backdrop.h. Build: g++ -std=c++17 -O2 -I.. backdrop.cpp -o backdrop
#include "backdrop.h"
#include <cassert>
#include <chrono>
#include <cstdio>
#include <iostream>
static double luminance(const std::vector<uint32_t>& b){double s=0;for(auto p:b)s+=((p>>16)&255)+((p>>8)&255)+(p&255);return s/(b.size()*3.0);}
static double diff(const std::vector<uint32_t>& a,const std::vector<uint32_t>& b){double s=0;for(size_t i=0;i<a.size();++i)for(int k=0;k<24;k+=8)s+=std::abs((int)((a[i]>>k)&255)-(int)((b[i]>>k)&255));return s/(a.size()*3.0);}
int main(){
 const int W=480,H=300;   // a 1440 x 900 window at the "Balanced" divisor (3)
 for(auto& m:backdrop::modes()){
  backdrop::Cache cache;backdrop::Params p;p.mode=m;p.time=3;
  std::vector<uint32_t> a(W*H),b(W*H),c(W*H);
  backdrop::render(a.data(),W,H,W,p,cache);
  const double lum=luminance(a);
  for(auto px:a)assert((px>>24)==255);                        // opaque background
  p.time=4.5;backdrop::render(b.data(),W,H,W,p,cache);        // animated
  p.time=3;p.px=1;p.py=-1;backdrop::render(c.data(),W,H,W,p,cache);   // parallax moves it
  const double anim=diff(a,b),par=diff(a,c);
  // timing: 20 frames
  const auto t0=std::chrono::steady_clock::now();
  for(int i=0;i<20;++i){p.time=3+i/30.0;backdrop::render(b.data(),W,H,W,p,cache);}
  const double ms=std::chrono::duration<double,std::milli>(std::chrono::steady_clock::now()-t0).count()/20;
  std::printf("%-10s lum %5.1f  anim %5.2f  parallax %5.2f  %6.2f ms/frame at %dx%d\n",m.c_str(),lum,anim,par,ms,W,H);
  assert(lum>2&&lum<200);
  assert(anim>.01);
  assert(par>.01||m=="Gradient");
 }
 // panel shader: transparent where dark
 {backdrop::Cache cache;backdrop::Params p;p.mode="Aurora";p.transparent=true;std::vector<uint32_t> a(200*120);backdrop::render(a.data(),200,120,200,p,cache);
  int clear=0,lit=0;for(auto px:a){if((px>>24)==0)++clear;else if((px>>24)>40)++lit;}assert(clear>0&&lit>0);
  // premultiplied: no colour channel above alpha
  for(auto px:a){const unsigned al=px>>24;assert(((px>>16)&255)<=al&&((px>>8)&255)<=al&&(px&255)<=al);}}
 // degenerate sizes do not crash
 {backdrop::Cache cache;backdrop::Params p;uint32_t one=0;for(auto& m:backdrop::modes()){p.mode=m;backdrop::render(&one,1,1,1,p,cache);}backdrop::render(nullptr,0,0,0,p,cache);}
 std::cout<<"backdrop: "<<backdrop::modes().size()<<" modes render, animate and follow the mouse\n";
}
