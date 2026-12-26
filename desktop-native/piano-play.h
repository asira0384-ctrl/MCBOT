#pragma once
// v0.3.49 Piano: step play (one step per key press, at the player's own
// speed) and the geometry of the rising/falling note bars and sparks.
// Platform-independent; tested by tests/piano.cpp.
#include "piano-core.h"
#include <cstdint>
#include <map>
#include <set>

namespace piano {
// ---- step play -------------------------------------------------------------
struct Step { double ms=0; std::vector<int> notes; double lengthMs=0; };

// Notes starting within `chordMs` of the first note of a step form one step
// (a chord). Drums are skipped unless asked for; notes leaving 0..127 after
// transposing are dropped.
inline std::vector<Step> buildSteps(const Song& song,int transpose=0,bool drums=false,double chordMs=35){
 std::vector<Step> out;
 for(const auto& n:song.notes){
  if(n.channel==9&&!drums)continue;
  const int note=n.note+transpose;if(note<0||note>127)continue;
  if(out.empty()||n.start-out.back().ms>chordMs)out.push_back({n.start,{},0});
  auto& s=out.back();
  if(std::find(s.notes.begin(),s.notes.end(),note)==s.notes.end())s.notes.push_back(note);
  s.lengthMs=std::max(s.lengthMs,n.end-s.ms);
 }
 for(auto& s:out)std::sort(s.notes.begin(),s.notes.end());
 return out;
}

// Each step key (for example "@" and "[") plays the next step when pressed
// and holds it until that key is released. Key repeat (a second "down"
// without an "up") never advances. Both keys can be used alternately.
struct StepPlayer {
 std::vector<Step> steps;
 size_t next=0;
 std::map<int,std::vector<int>> heldBy;   // key -> notes it is holding
 std::set<int> down;
 void load(std::vector<Step> s){steps=std::move(s);reset();}
 void reset(){next=0;heldBy.clear();down.clear();}
 bool finished() const {return next>=steps.size();}
 // notes to start; empty for a repeat, an unknown key or the end of the song
 std::vector<int> press(int key){
  if(!down.insert(key).second)return {};
  if(next>=steps.size())return {};
  auto notes=steps[next++].notes;heldBy[key]=notes;return notes;
 }
 // notes to stop (only the ones this key started)
 std::vector<int> release(int key){
  if(!down.erase(key))return {};
  auto it=heldBy.find(key);if(it==heldBy.end())return {};
  auto notes=std::move(it->second);heldBy.erase(it);return notes;
 }
 // all notes held by any key (to stop them on reset)
 std::vector<int> releaseAll(){std::vector<int> all;for(auto& [k,v]:heldBy)all.insert(all.end(),v.begin(),v.end());heldBy.clear();down.clear();return all;}
 const Step* upcoming() const {return next<steps.size()?&steps[next]:nullptr;}
 // song time of the next step (for scrolling the preview)
 double positionMs() const {if(steps.empty())return 0;return next<steps.size()?steps[next].ms:steps.back().ms+steps.back().lengthMs;}
};

// ---- note bars -------------------------------------------------------------
// Distances are measured upwards from the top edge of the keyboard, in px.
struct Bar { float bottom=0,top=0; };

// A note played at `start` and released at `end` (end < 0: still held)
// rises from its key. A press shorter than minMs is drawn minMs long, so a
// very short tap is still visible; a long press grows while it is held.
inline bool risingBar(double start,double end,double now,double pxPerMs,double minMs,double lane,Bar& b){
 if(now<start||pxPerMs<=0)return false;
 const double len=std::max(end<0?now-start:end-start,minMs);
 const double done=start+len;
 const double top=(now-start)*pxPerMs;
 const double bottom=end<0?0.0:std::max(0.0,now-done)*pxPerMs;
 if(bottom>=lane)return false;
 b.bottom=(float)bottom;b.top=(float)std::min(top,lane);
 return b.top>b.bottom;
}
// An upcoming note falls onto its key and reaches it at `start`.
inline bool fallingBar(double start,double end,double now,double pxPerMs,double minMs,double lane,Bar& b){
 if(pxPerMs<=0)return false;
 const double e=std::max(end,start+minMs);
 if(e<now)return false;
 const double bottom=std::max(0.0,(start-now)*pxPerMs),top=(e-now)*pxPerMs;
 if(bottom>=lane)return false;
 b.bottom=(float)bottom;b.top=(float)std::min(top,lane);
 return b.top>b.bottom;
}

// ---- sparks ----------------------------------------------------------------
// Positions are stored relative to the key (in key widths), so changing the
// HUD size or the key range never moves an effect away from its key.
struct Spark { int note; float dx,y,vx,vy,life,age; uint8_t hue; };
struct Sparks {
 std::vector<Spark> list; uint32_t seed=0x9e3779b9u; size_t limit=600;
 float rnd(){seed^=seed<<13;seed^=seed>>17;seed^=seed<<5;return (seed&0xffffff)/float(0x1000000);}
 void burst(int note,int count,float strength,uint8_t hue=0){
  for(int i=0;i<count;++i){
   if(list.size()>=limit)list.erase(list.begin());
   list.push_back({note,(rnd()-.5f)*.8f,0,(rnd()-.5f)*.9f*strength,(.08f+rnd()*.14f)*strength,450+rnd()*350,0,hue});
  }
 }
 // dtMs since the last update; vy in px/ms upwards, slowed down over time
 void update(float dtMs){
  for(auto& s:list){s.age+=dtMs;s.dx+=s.vx*dtMs*.004f;s.y+=s.vy*dtMs;s.vy*=std::pow(.997f,dtMs);s.vx*=std::pow(.995f,dtMs);}
  list.erase(std::remove_if(list.begin(),list.end(),[](const Spark& s){return s.age>=s.life;}),list.end());
 }
};

// Key centre and width for a note in a layout (falls back to the nearest
// key when the note is outside the shown range: returns false).
inline bool keyGeometry(const std::vector<Key>& keys,int note,float& x,float& w){
 for(auto& k:keys)if(k.note==note){x=k.x;w=k.w;return true;}
 return false;
}
} // namespace piano
