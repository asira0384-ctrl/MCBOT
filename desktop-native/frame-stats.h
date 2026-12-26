#pragma once
// v0.3.49: frame timing by phase (background, gui layer, piano, overlays,
// whole frame) and frames per second, for the Debug export and the
// optional on-screen line. Platform-independent (tests/frame-stats.cpp).
#include <algorithm>
#include <cmath>
#include <deque>
#include <map>
#include <string>
#include <vector>

namespace fstats {
struct Series {
 double last=0,avg=0,max=0;long long count=0;std::deque<double> recent;   // last 240 samples
 void add(double ms){last=ms;avg=count?avg*.95+ms*.05:ms;++count;recent.push_back(ms);if(recent.size()>240)recent.pop_front();max=*std::max_element(recent.begin(),recent.end());}
 double p95() const {if(recent.empty())return 0;std::vector<double> v(recent.begin(),recent.end());std::sort(v.begin(),v.end());return v[(size_t)std::min<double>(v.size()-1,std::floor(v.size()*.95))];}
};
struct Stats {
 std::map<std::string,Series> phases;
 std::deque<double> frameTimes;   // ms timestamps of the last frames (2 s)
 void add(const std::string& name,double ms){phases[name].add(ms);}
 void frame(double nowMs){frameTimes.push_back(nowMs);while(!frameTimes.empty()&&nowMs-frameTimes.front()>2000)frameTimes.pop_front();}
 // frames per second over the last second
 double fps(double nowMs) const {int n=0;for(auto t:frameTimes)if(nowMs-t<=1000)++n;return n;}
 // longest gap between consecutive frames in the last 2 s (a hitch)
 double worstGap() const {double g=0;for(size_t i=1;i<frameTimes.size();++i)g=std::max(g,frameTimes[i]-frameTimes[i-1]);return g;}
};
} // namespace fstats
