// Linux unit test for topbar-layout.h. Build: g++ -std=c++17 -I.. topbar.cpp -o topbar
#include "topbar-layout.h"
#include <cassert>
#include <iostream>
#include <vector>
int main(){
 int checked=0;
 for(float W=480;W<=2560;W+=8)for(int offlog=0;offlog<2;++offlog)for(int pilot=0;pilot<2;++pilot){
  auto l=topbar::compute(W,offlog,pilot&&!offlog);
  std::vector<topbar::Box> all={l.toggle,l.pilot,l.protocolA,l.protocolB,l.search,l.profile,l.logout,l.inventory};
  for(size_t i=0;i<all.size();++i){
   if(all[i].show){assert(all[i].x>=0&&all[i].x+all[i].w<=W);}
   for(size_t j=i+1;j<all.size();++j)assert(!topbar::overlaps(all[i],all[j]));
  }
  // the controls that were always visible stay visible
  assert(l.toggle.show&&l.logout.show);
  if(!offlog)assert(l.pilot.show);
  if(!offlog&&!(pilot&&!offlog))assert(l.inventory.show);
  ++checked;
 }
 auto big=topbar::compute(1920,false,false);
 assert(big.search.show&&big.protocolA.show&&big.profile.show&&big.subtitle.show);
 assert(big.toggle.x==300&&big.pilot.x==455);   // wide windows keep the old positions
 auto small=topbar::compute(480,false,false);
 assert(!small.search.show&&!small.protocolA.show&&!small.subtitle.show);
 // v0.3.49: with the custom title bar the three window buttons (3 x 46 px)
 // take the right edge; the minimum window width is 640, so the controls get
 // at least 502 px and must stay left of the buttons.
 int framed=0;
 for(float W=640;W<=2560;W+=8)for(int offlog=0;offlog<2;++offlog){
  const float usable=W-138;auto l=topbar::compute(usable,offlog,false);
  for(auto b:{l.toggle,l.pilot,l.protocolA,l.protocolB,l.search,l.profile,l.logout,l.inventory})if(b.show)assert(b.x>=0&&b.x+b.w<=usable);
  assert(l.toggle.show&&l.logout.show);++framed;
 }
 std::cout<<"topbar: "<<checked<<" widths/modes without overlap or clipping, "<<framed<<" with window buttons\n";
}
