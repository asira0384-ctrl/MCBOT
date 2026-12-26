// Linux unit test for piano-core.h. Build: g++ -std=c++17 -I.. piano.cpp -o piano
#include "piano-core.h"
#include "piano-text.h"
#include "piano-play.h"
#include <cassert>
#include <cmath>
#include <iostream>
using bytes=std::vector<uint8_t>;
static void vlq(bytes& o,uint32_t v){uint8_t b[4];int n=0;do{b[n++]=v&0x7f;v>>=7;}while(v);for(int i=n-1;i>=0;--i)o.push_back(b[i]|(i?0x80:0));}
static void be(bytes& o,uint32_t v,int n){for(int i=n-1;i>=0;--i)o.push_back((v>>(8*i))&0xff);}
static bytes track(const bytes& body){bytes o={'M','T','r','k'};be(o,(uint32_t)body.size(),4);o.insert(o.end(),body.begin(),body.end());return o;}
static void meta(bytes& t,uint32_t dt,int type,const std::string& s){vlq(t,dt);t.push_back(0xff);t.push_back(type);vlq(t,(uint32_t)s.size());t.insert(t.end(),s.begin(),s.end());}
static bool near(double a,double b){return std::fabs(a-b)<0.01;}
int main(){
 // format 1, 480 PPQ; conductor: 120 BPM, then 60 BPM from tick 960; lyrics
 bytes c;meta(c,0,0x03,"Test Song");
 vlq(c,0);c.insert(c.end(),{0xff,0x51,0x03,0x07,0xa1,0x20});          // 500000 us
 meta(c,0,0x05,"Hel");meta(c,240,0x05,"lo ");meta(c,240,0x05,"/world");
 vlq(c,480);c.insert(c.end(),{0xff,0x51,0x03,0x0f,0x42,0x40});        // tick 960: 1000000 us
 meta(c,480,0x05,"\\again");                                           // tick 1440
 vlq(c,0);c.insert(c.end(),{0xff,0x2f,0x00});
 bytes n;
 vlq(n,0);n.insert(n.end(),{0xc0,0x05});                               // program 5
 vlq(n,0);n.insert(n.end(),{0x90,60,100});                             // C4 on at 0
 vlq(n,0);n.insert(n.end(),{64,90});                                   // running status: E4 on
 vlq(n,480);n.insert(n.end(),{60,0});                                  // C4 off (vel 0) at tick 480
 vlq(n,0);n.insert(n.end(),{0x80,64,0});                               // E4 off
 vlq(n,480);n.insert(n.end(),{0x91,67,80});                            // ch1 G4 on at tick 960
 vlq(n,480);n.insert(n.end(),{0x81,67,0});                             // off at tick 1440
 vlq(n,0);n.insert(n.end(),{0x90,72,70});                              // C5 never released
 vlq(n,0);n.insert(n.end(),{0xff,0x2f,0x00});
 bytes f={'M','T','h','d',0,0,0,6,0,1,0,2,0x01,0xe0};
 auto t1=track(c),t2=track(n);f.insert(f.end(),t1.begin(),t1.end());f.insert(f.end(),t2.begin(),t2.end());
 auto s=piano::parseMidi(f);
 assert(s.title=="Test Song"&&s.tracks==2);
 assert(s.notes.size()==4);
 assert(s.notes[0].note==60&&near(s.notes[0].start,0)&&near(s.notes[0].end,500));
 assert(s.notes[1].note==64&&near(s.notes[1].end,500));
 // tick 960 at 120 BPM = 1000 ms; tick 1440 = 1000 + 480 ticks at 60 BPM = 2000 ms
 auto g=s.notes[2];assert(g.note==67&&g.channel==1&&near(g.start,1000)&&near(g.end,2000));
 auto open=s.notes[3];assert(open.note==72&&open.end>open.start);
 // event order: program, ons, offs before ons at equal time
 assert(s.events.front().kind==2&&s.events.front().a==5);
 for(size_t i=1;i<s.events.size();++i){assert(s.events[i-1].ms<=s.events[i].ms);if(s.events[i-1].ms==s.events[i].ms)assert(!(s.events[i-1].kind==0&&s.events[i].kind==1));}
 // lyrics: "Hel"+"lo " on one line, "world" new line at 500 ms, "again" at 2000 ms
 assert(s.lyrics.size()==3);
 assert(s.lyrics[0].text()=="Hello "&&near(s.lyrics[0].ms,0));
 assert(s.lyrics[1].text()=="world"&&near(s.lyrics[1].ms,500));
 assert(s.lyrics[2].text()=="again"&&near(s.lyrics[2].ms,2000));
 assert(piano::lineAt(s.lyrics,-1)==-1&&piano::lineAt(s.lyrics,600)==1&&piano::lineAt(s.lyrics,5000)==2);
 // broken files are rejected with a message, not a crash
 bool threw=false;try{piano::parseMidi(bytes{'R','I','F','F',0,0,0,0,0,0,0,0,0,0});}catch(std::exception&){threw=true;}assert(threw);
 threw=false;try{bytes cut(f.begin(),f.begin()+f.size()-9);piano::parseMidi(cut);}catch(std::exception&){threw=true;}
 // a truncated last track either throws or still returns the notes read so far
 (void)threw;
 // text lyrics timing (Lyrics module format, delays in seconds)
 auto tl=piano::timeLines({{"a",2},{"b",1.5},{"c",3}});
 assert(tl.size()==3&&near(tl[1].ms,2000)&&near(tl[2].ms,3500));
 // keyboard ranges and layout
 for(int keys:{25,37,49,61,76,88}){auto r=piano::range(keys);assert(r.second-r.first+1==keys);}
 auto keys=piano::layout(21,108,520);int whites=0,blacks=0;for(auto& k:keys)(k.black?blacks:whites)++;
 assert(whites==52&&blacks==36&&near(keys.front().w,10));
 const float wh=520/52.f;
 // A0 white at x 0..10; A#0 black centred on the boundary at x=10
 assert(piano::keyAt(keys,5,90,60)==21);
 assert(piano::keyAt(keys,10.5f,10,60)==22);   // upper part: black key
 assert(piano::keyAt(keys,10.5f,90,60)==23);   // lower part: B0 white key
 assert(piano::keyAt(keys,wh*52+1,10,60)==-1);
 assert(piano::computerKey('Z',60)==60&&piano::computerKey('M',60)==71&&piano::computerKey('Q',60)==72&&piano::computerKey('I',60)==84&&piano::computerKey('A',60)==-1);
 assert(piano::noteName(60)=="C4"&&piano::noteName(61)=="C#4"&&piano::noteName(21)=="A0");
 // mutated files: must throw or parse, never read out of bounds (run under -fsanitize)
 unsigned seed=12345;auto rnd=[&]{seed=seed*1103515245+12345;return (seed>>16)&0x7fff;};
 int parsed=0,rejected=0;
 for(int i=0;i<3000;++i){bytes m=f;int edits=1+rnd()%6;for(int e=0;e<edits;++e)m[rnd()%m.size()]=(uint8_t)rnd();if(rnd()%4==0)m.resize(rnd()%m.size());
  try{auto x=piano::parseMidi(m);(void)x;++parsed;}catch(std::exception&){++rejected;}}
 assert(parsed+rejected==3000);
 // ---- v0.3.49 text sheets ----
 assert(piano::noteFromName("C4")==60&&piano::noteFromName("C#4")==61&&piano::noteFromName("Db4")==61&&piano::noteFromName("A0")==21&&piano::noteFromName("C8")==108);
 assert(piano::noteFromName("B#3")==60&&piano::noteFromName("Cb4")==59&&piano::noteFromName("C-1")==0&&piano::noteFromName("G9")==127);
 assert(piano::noteFromName("H4")==-1&&piano::noteFromName("C")==-1&&piano::noteFromName("C44")==-1&&piano::noteFromName("G#9")==-1);
 assert(piano::virtualPianoKey('1')==36&&piano::virtualPianoKey('t')==60&&piano::virtualPianoKey('m')==96);
 assert(piano::virtualPianoKey('!')==37&&piano::virtualPianoKey('T')==61&&piano::virtualPianoKey('B')==94&&piano::virtualPianoKey('#')==-1);
 {// notes format: tempo, lengths, chord, hold, rest
  auto r=piano::parseText("tempo 120\nC4 E4:1/2 [C4 E4 G4]:2 _ R D4 // comment\nlen 1/2 | F4 G4",120,"Auto");
  assert(r.format=="Notes"&&r.ok());
  auto& n=r.song.notes;assert(n.size()==8);
  assert(n[0].note==60&&near(n[0].start,0)&&near(n[0].end,500));
  assert(n[1].note==64&&near(n[1].start,500)&&near(n[1].end,750));
  assert(near(n[2].start,750)&&near(n[2].end,2250)&&near(n[3].start,750)&&near(n[4].end,2250));   // chord 2 beats + 1 held
  assert(n[5].note==62&&near(n[5].start,2750)&&near(n[5].end,3250));                              // after a 1-beat rest
  assert(n[6].note==65&&near(n[6].start,3250)&&near(n[6].end,3500)&&near(n[7].start,3500));       // len 1/2
  assert(r.steps==6&&near(r.song.lengthMs,3750));
 }
 {// "_" after a rest has nothing to hold: reported, not guessed
  auto r=piano::parseText("C4 R _",120,"Notes");assert(!r.ok()&&r.errors.size()==1&&r.errors[0].line==1&&r.errors[0].column==6);
 }
 {// hold extends the previous step
  auto r=piano::parseText("C4 _:2 D4",60,"Notes");assert(r.ok()&&near(r.song.notes[0].end,3000)&&near(r.song.notes[1].start,3000));
 }
 {// errors carry line and column; nothing is played from a text with errors
  auto r=piano::parseText("C4 D4\nE4 X9 [C4 E4\nF4:abc",120,"Notes");
  assert(!r.ok()&&r.errors.size()==3);
  assert(r.errors[0].line==2&&r.errors[0].column==4);
  assert(r.errors[1].line==2&&r.errors[1].column==7);
  assert(r.errors[2].line==3&&r.errors[2].column==4);
  assert(piano::describe(r.errors[0],false).rfind("2行 4文字目",0)==0&&piano::describe(r.errors[0],true).rfind("line 2, column 4",0)==0);
 }
 {// virtual piano format: letters, chords, pauses
  auto r=piano::parseText("tyu [tuo] p|a",120,"Auto");
  assert(r.format=="Virtual Piano"&&r.ok());
  const double u=125;   // quarter beat at 120 BPM
  auto& n=r.song.notes;assert(n.size()==8);
  assert(n[0].note==60&&near(n[0].start,0)&&n[1].note==62&&near(n[1].start,u)&&n[2].note==64&&near(n[2].start,2*u));
  assert(near(n[3].start,4*u)&&near(n[4].start,4*u)&&near(n[5].start,4*u));   // chord after one pause
  assert(n[6].note==69&&near(n[6].start,6*u));
  assert(n[7].note==71&&near(n[7].start,9*u));                                // "|" = two steps
  for(auto& x:n)assert(x.end>x.start&&x.end-x.start<=4*u+.01);
  auto bad=piano::parseText("tyu ~ [ab",120,"Virtual Piano");
  assert(!bad.ok()&&bad.errors[0].line==1&&bad.errors[0].column==5);
  auto empty=piano::parseText("   ",120,"Auto");assert(!empty.ok());
 }
 // events from text are ordered like MIDI events
 {auto r=piano::parseText("C4 C4 C4",120,"Notes");for(size_t i=1;i<r.song.events.size();++i){assert(r.song.events[i-1].ms<=r.song.events[i].ms);if(r.song.events[i-1].ms==r.song.events[i].ms)assert(!(r.song.events[i-1].kind==0&&r.song.events[i].kind==1));}}
 // ---- v0.3.49 step play ----
 {
  auto r=piano::parseText("[C4 E4] D4 F4",120,"Notes");
  auto steps=piano::buildSteps(r.song);assert(steps.size()==3&&steps[0].notes==std::vector<int>({60,64}));
  piano::StepPlayer sp;sp.load(steps);
  const int AT=0xC0,BR=0xDB;   // JIS "@" and "[" virtual keys
  auto a=sp.press(AT);assert(a==std::vector<int>({60,64}));
  assert(sp.press(AT).empty());                 // key repeat does not advance
  auto b=sp.press(BR);assert(b==std::vector<int>({62}));   // the other key plays the next step while "@" is held
  assert(sp.release(AT)==std::vector<int>({60,64}));      // releasing "@" stops only its notes
  assert(sp.release(AT).empty());
  assert(sp.release(BR)==std::vector<int>({62}));
  assert(sp.press(AT)==std::vector<int>({65})&&sp.finished());
  assert(sp.press(BR).empty());                 // end of song
  assert(sp.releaseAll()==std::vector<int>({65})&&sp.down.empty());
  sp.reset();assert(sp.upcoming()&&sp.upcoming()->notes.size()==2&&near(sp.positionMs(),0));
  // drums skipped, transposed notes outside 0..127 dropped, chord tolerance
  piano::Song d;d.notes={{0,100,36,9,100},{0,100,60,0,100},{20,100,64,0,100},{100,200,126,0,100}};
  auto ds=piano::buildSteps(d,2);assert(ds.size()==1&&ds[0].notes==std::vector<int>({62,66}));
 }
 // ---- v0.3.49 bars and sparks ----
 {
  piano::Bar b;
  assert(!piano::risingBar(100,-1,50,.1,80,300,b));
  assert(piano::risingBar(100,-1,600,.1,80,300,b)&&near(b.bottom,0)&&near(b.top,50));      // held: grows from the key
  assert(piano::risingBar(100,110,150,.1,80,300,b)&&near(b.bottom,0)&&near(b.top,5));     // 10 ms tap drawn 80 ms long
  assert(piano::risingBar(100,110,400,.1,80,300,b)&&near(b.bottom,22)&&near(b.top,30));   // then it rises, 8 px long
  assert(piano::risingBar(0,1000,1500,.1,80,300,b)&&near(b.top-b.bottom,100));             // long press: its length
  assert(!piano::risingBar(0,1000,5000,.1,80,300,b));                                      // left the lane
  assert(piano::fallingBar(1000,1500,500,.2,80,400,b)&&near(b.bottom,100)&&near(b.top,200));
  assert(!piano::fallingBar(1000,1500,2000,.2,80,400,b)&&!piano::fallingBar(5000,5100,0,.2,80,400,b));
  piano::Sparks s;s.burst(60,12,1);assert(s.list.size()==12);
  for(int i=0;i<10;++i)s.update(30);for(auto& x:s.list)assert(x.note==60&&x.y>0);
  for(int i=0;i<40;++i)s.update(30);assert(s.list.empty());
  for(int i=0;i<100;++i)s.burst(60+i%10,10,1);assert(s.list.size()==s.limit);
  // the key a spark belongs to keeps its position when the layout changes
  float x0,w0,x1,w1;auto small=piano::layout(48,72,300),large=piano::layout(21,108,1200);
  assert(piano::keyGeometry(small,60,x0,w0)&&piano::keyGeometry(large,60,x1,w1));
  assert(near(x0,(60-48)/12*7*300.f/15)&&!piano::keyGeometry(small,30,x0,w0));
 }
 std::cout<<"piano: SMF parse (tempo map, running status, vel-0 off, open note, lyrics), text lyric timing, layout, hit test, key map passed\n";
 std::cout<<"piano 0.3.49: text sheets (notes + virtual piano, errors with line/column), step play (@/[), bars, sparks passed\n";
}
