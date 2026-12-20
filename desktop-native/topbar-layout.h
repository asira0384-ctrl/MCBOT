#pragma once
// v0.3.45: top bar positions for any window width. The old bar used fixed
// left positions (Launch Pilot at 455) and fixed right offsets (Search at
// W-425), so below about 1000 px the Search box covered Launch Pilot and
// below about 790 px Logout/Inventory covered it too (minimum width is 480).
// Same items, same order; lower-priority items shrink or hide when space ends.
#include <algorithm>

namespace topbar {
struct Box { float x=0, w=0; bool show=false; };
struct Layout { Box subtitle, toggle, pilot, protocolA, protocolB, search, profile, logout, inventory; bool compact=false; };

inline Layout compute(float W,bool offlog,bool pilotView){
 Layout l;const float gap=5;
 const bool wide=W>=1000;
 l.subtitle={105,220,wide};
 float x=wide?300.f:105.f;
 // compact (< 640 px): short labels ("Normal", "Pilot", ...) and narrower buttons
 l.compact=W<640;
 l.toggle={x,l.compact?96.f:150.f,true};x+=l.toggle.w+gap;
 if(!offlog){const float w=l.compact?90.f:108.f;l.pilot={x,w,true};x+=w+gap;}
 // right side, from the edge inwards
 float r=W-10;
 if(!offlog&&!pilotView){const float w=l.compact?76.f:100.f;l.inventory={r-w,w,true};r-=w+(l.compact?gap:gap+9);}
 const float lw=l.compact?64.f:76.f;
 l.logout={r-lw,lw,true};r=l.logout.x-11;
 // protocol buttons: only when they fit next to the left group with room for a usable search box
 if(!offlog&&W>=1160&&x+160+gap+150<=r){l.protocolA={x+1,78,true};l.protocolB={x+83,78,true};x+=166+gap;}
 // profile name only on very wide windows, left of the search box
 const float searchW=std::min(190.f,r-(x+8));
 if(searchW>=90){l.search={r-searchW,searchW,true};r=l.search.x-7;}
 if(W>=1360&&r-(x+8)>=120)l.profile={r-120,120,true};
 return l;
}
inline bool overlaps(const Box& a,const Box& b){return a.show&&b.show&&a.x<b.x+b.w&&b.x<a.x+a.w;}
} // namespace topbar
