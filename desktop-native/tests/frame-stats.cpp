// Linux test for frame-stats.h. Build: g++ -std=c++17 -I.. frame-stats.cpp -o frame-stats
#include "frame-stats.h"
#include <cassert>
#include <iostream>
int main(){
 fstats::Stats s;
 for(int i=0;i<100;++i){s.add("piano",i<95?2.0:20.0);s.frame(i*16.0);}
 auto& p=s.phases["piano"];assert(p.count==100&&p.last==20&&p.max==20&&p.p95()>=2&&p.p95()<=20);
 assert(s.fps(99*16.0)==63);            // 16 ms frames: 63 within the last second (inclusive)
 s.frame(99*16.0+120);assert(s.worstGap()==120);
 for(int i=0;i<400;++i)s.add("x",1);assert(s.phases["x"].recent.size()==240);
 std::cout<<"frame-stats: averages, p95, fps and hitch gap passed\n";
}
