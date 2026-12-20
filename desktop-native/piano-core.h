#pragma once
// v0.3.45 Piano HUD: platform-independent part (Standard MIDI File parser,
// note/lyric timeline, keyboard layout, computer-key mapping). Tested on
// Linux by tests/piano.cpp; drawing, sound and input are in piano-hud.h.
#include <algorithm>
#include <array>
#include <cstdint>
#include <map>
#include <stdexcept>
#include <string>
#include <vector>

namespace piano {
struct Note { double start=0,end=0; int note=60,channel=0,velocity=100; };
struct Event { double ms=0; int kind=0; int channel=0,a=0,b=0; }; // kind 0 note on, 1 note off, 2 program
struct Syllable { double ms=0; std::string text; };
struct LyricLine { double ms=0; std::vector<Syllable> parts; std::string text() const { std::string s; for(auto& p:parts)s+=p.text; return s; } };
struct Song {
 std::vector<Note> notes;      // sorted by start
 std::vector<Event> events;    // sorted by time, note-offs before note-ons at the same time
 std::vector<LyricLine> lyrics;
 double lengthMs=0,maxNoteMs=0;
 std::string title;
 int tracks=0;
};

inline uint32_t be32(const uint8_t* p){return (uint32_t(p[0])<<24)|(uint32_t(p[1])<<16)|(uint32_t(p[2])<<8)|p[3];}
inline uint16_t be16(const uint8_t* p){return uint16_t((p[0]<<8)|p[1]);}

// Lyric text from a MIDI meta event: karaoke files (.kar) use text events
// with "/" (new line) and "\" (new paragraph) prefixes and "@" headers.
inline void addLyric(Song& s,double ms,std::string text,bool karaokeText){
 if(karaokeText&&!text.empty()&&text[0]=='@')return;
 bool newline=false;
 while(!text.empty()&&(text[0]=='/'||text[0]=='\\'||text[0]=='\r'||text[0]=='\n')){newline=true;text.erase(0,1);}
 bool endline=false;
 while(!text.empty()&&(text.back()=='\r'||text.back()=='\n')){endline=true;text.pop_back();}
 if(s.lyrics.empty()||newline)s.lyrics.push_back({ms,{}});
 if(!text.empty())s.lyrics.back().parts.push_back({ms,text});
 if(endline)s.lyrics.push_back({ms,{}});
}

// Standard MIDI File, format 0 or 1, PPQ timing. Tempo changes from any
// track apply to all tracks (format 1 conductor track).
inline Song parseMidi(const std::vector<uint8_t>& d){
 if(d.size()<14||std::string(d.begin(),d.begin()+4)!="MThd")throw std::runtime_error("Not a MIDI file (MThd missing)");
 const uint32_t hl=be32(&d[4]);if(hl<6||8+hl>d.size())throw std::runtime_error("Broken MIDI header");
 const int format=be16(&d[8]),ntrk=be16(&d[10]),div=be16(&d[12]);
 if(format>1)throw std::runtime_error("MIDI format 2 is not supported");
 if(div&0x8000)throw std::runtime_error("SMPTE-timed MIDI is not supported");
 if(div==0)throw std::runtime_error("Broken MIDI division");
 struct Raw{uint64_t tick;int track,order,kind,channel,a,b;std::string text;bool karaoke;};
 std::vector<Raw> raw;std::map<uint64_t,uint32_t> tempo{{0,500000}};
 Song song;size_t pos=8+hl;int order=0;
 for(int t=0;t<ntrk&&pos+8<=d.size();++t){
  if(std::string(d.begin()+pos,d.begin()+pos+4)!="MTrk"){const uint32_t skip=be32(&d[pos+4]);pos+=8+skip;--t;continue;}
  const uint32_t len=be32(&d[pos+4]);size_t p=pos+8;const size_t end=std::min(d.size(),p+len);pos=p+len;++song.tracks;
  uint64_t tick=0;int status=0;
  auto vlq=[&](){uint32_t v=0;for(int i=0;i<4&&p<end;++i){uint8_t c=d[p++];v=(v<<7)|(c&0x7f);if(!(c&0x80))return v;}if(p>=end)throw std::runtime_error("Truncated MIDI track");return v;};
  while(p<end){
   tick+=vlq();if(p>=end)break;
   uint8_t c=d[p];
   if(c==0xff){
    if(p+2>end)break;const int type=d[p+1];p+=2;const uint32_t n=vlq();if(p+n>end)throw std::runtime_error("Truncated MIDI meta event");
    std::string text(d.begin()+p,d.begin()+p+n);
    if(type==0x51&&n==3)tempo[tick]=(uint32_t(d[p])<<16)|(uint32_t(d[p+1])<<8)|d[p+2];
    else if(type==0x05)raw.push_back({tick,t,order++,3,0,0,0,text,false});
    else if(type==0x01)raw.push_back({tick,t,order++,4,0,0,0,text,true});
    else if(type==0x03&&song.title.empty()&&!text.empty())song.title=text;
    else if(type==0x2f){p+=n;break;}
    p+=n;continue;
   }
   if(c==0xf0||c==0xf7){++p;const uint32_t n=vlq();p+=n;continue;}
   if(c&0x80){status=c;++p;}else if(!status)throw std::runtime_error("MIDI running status without status byte");
   const int hi=status&0xf0,ch=status&0x0f;
   const int need=(hi==0xc0||hi==0xd0)?1:2;if(p+need>end)break;
   const int a=d[p],b=need==2?d[p+1]:0;p+=need;
   if(hi==0x90&&b>0)raw.push_back({tick,t,order++,0,ch,a&0x7f,b&0x7f,{},false});
   else if(hi==0x80||(hi==0x90&&b==0))raw.push_back({tick,t,order++,1,ch,a&0x7f,0,{},false});
   else if(hi==0xc0)raw.push_back({tick,t,order++,2,ch,a&0x7f,0,{},false});
  }
 }
 // tick -> ms through the tempo map
 std::vector<std::pair<uint64_t,double>> anchors;double ms=0;uint64_t last=0;uint32_t us=500000;
 for(auto& [tk,v]:tempo){ms+=double(tk-last)*us/div/1000.0;anchors.push_back({tk,ms});last=tk;us=v;}
 auto toMs=[&](uint64_t tk){auto it=std::upper_bound(anchors.begin(),anchors.end(),std::make_pair(tk,1e300));--it;
  auto tp=tempo.find(it->first);return it->second+double(tk-it->first)*tp->second/div/1000.0;};
 std::stable_sort(raw.begin(),raw.end(),[](const Raw& x,const Raw& y){if(x.tick!=y.tick)return x.tick<y.tick;const int px=x.kind==1?0:1,py=y.kind==1?0:1;if(px!=py)return px<py;return x.order<y.order;});
 // pair note on/off per channel+note (FIFO)
 std::map<int,std::vector<size_t>> open;
 bool hasLyricMeta=std::any_of(raw.begin(),raw.end(),[](const Raw& r){return r.kind==3;});
 for(auto& r:raw){
  const double t=toMs(r.tick);
  if(r.kind==0){open[r.channel*128+r.a].push_back(song.notes.size());song.notes.push_back({t,t,r.a,r.channel,r.b});song.events.push_back({t,0,r.channel,r.a,r.b});}
  else if(r.kind==1){auto& q=open[r.channel*128+r.a];if(!q.empty()){song.notes[q.front()].end=t;q.erase(q.begin());song.events.push_back({t,1,r.channel,r.a,0});}}
  else if(r.kind==2)song.events.push_back({t,2,r.channel,r.a,0});
  else if(r.kind==3||(r.kind==4&&!hasLyricMeta&&r.tick>0))addLyric(song,t,r.text,r.kind==4);
  song.lengthMs=std::max(song.lengthMs,t);
 }
 for(auto& [k,q]:open)for(auto i:q){song.notes[i].end=song.lengthMs+500;song.events.push_back({song.notes[i].end,1,song.notes[i].channel,song.notes[i].note,0});}
 std::stable_sort(song.events.begin(),song.events.end(),[](const Event& x,const Event& y){if(x.ms!=y.ms)return x.ms<y.ms;return (x.kind==1?0:1)<(y.kind==1?0:1);});
 std::stable_sort(song.notes.begin(),song.notes.end(),[](const Note& x,const Note& y){return x.start<y.start;});
 for(auto& n:song.notes){if(n.end<=n.start)n.end=n.start+60;song.maxNoteMs=std::max(song.maxNoteMs,n.end-n.start);song.lengthMs=std::max(song.lengthMs,n.end);}
 song.lyrics.erase(std::remove_if(song.lyrics.begin(),song.lyrics.end(),[](const LyricLine& l){return l.parts.empty();}),song.lyrics.end());
 for(auto& l:song.lyrics)l.ms=l.parts.front().ms;
 if(song.notes.empty()&&song.lyrics.empty())throw std::runtime_error("The MIDI file has no notes");
 return song;
}

// Lyric lines with display times: each line is shown, then the next one
// after its delay (the same "text, 3s" format as the Lyrics module).
struct TimedLine { double ms; std::string text; };
inline std::vector<TimedLine> timeLines(const std::vector<std::pair<std::string,double>>& linesWithDelaySeconds){
 std::vector<TimedLine> out;double t=0;
 for(auto& [text,delay]:linesWithDelaySeconds){out.push_back({t,text});t+=delay*1000;}
 return out;
}

// Index of the lyric line on screen at time ms (-1 before the first one).
template<class Lines> int lineAt(const Lines& lines,double ms){
 int found=-1;for(size_t i=0;i<lines.size();++i){if(lines[i].ms<=ms)found=(int)i;else break;}return found;
}

// Keyboard ranges for the selectable key counts (piano-standard).
inline std::pair<int,int> range(int keys){
 switch(keys){case 25:return{48,72};case 37:return{48,84};case 49:return{36,84};case 61:return{36,96};case 76:return{28,103};default:return{21,108};}
}
inline bool black(int n){const int k=((n%12)+12)%12;return k==1||k==3||k==6||k==8||k==10;}
struct Key { int note; float x,w; bool black; };
// White keys share the width; black keys are 60 % wide and centred on the
// boundary between their neighbouring white keys.
inline std::vector<Key> layout(int first,int last,float width){
 std::vector<Key> keys;int whites=0;for(int n=first;n<=last;++n)if(!black(n))++whites;
 if(whites==0||width<=0)return keys;
 const float ww=width/whites;float x=0;
 for(int n=first;n<=last;++n){if(black(n))continue;keys.push_back({n,x,ww,false});x+=ww;}
 x=0;for(int n=first;n<=last;++n){if(!black(n)){x+=ww;continue;}keys.push_back({n,x-ww*.3f,ww*.6f,true});}
 return keys;
}
// Note under a point; black keys win over white keys in their upper part.
inline int keyAt(const std::vector<Key>& keys,float x,float y,float blackHeight){
 if(y<blackHeight)for(auto& k:keys)if(k.black&&x>=k.x&&x<k.x+k.w)return k.note;
 for(auto& k:keys)if(!k.black&&x>=k.x&&x<k.x+k.w)return k.note;
 return -1;
}
// Computer keys: Z-row = base octave (Z S X D C V G B H N J M), Q-row = one
// octave higher (Q 2 W 3 E R 5 T 6 Y 7 U I). Returns -1 for other keys.
inline int computerKey(int vk,int baseNote){
 static const std::string lower="ZSXDCVGBHNJM",upper="Q2W3ER5T6Y7UI";
 auto a=lower.find((char)vk);if(a!=std::string::npos)return baseNote+(int)a;
 auto b=upper.find((char)vk);if(b!=std::string::npos)return baseNote+12+(int)b;
 return -1;
}
inline std::string noteName(int n){static const char* names[]={"C","C#","D","D#","E","F","F#","G","G#","A","A#","B"};return std::string(names[((n%12)+12)%12])+std::to_string(n/12-1);}
} // namespace piano
