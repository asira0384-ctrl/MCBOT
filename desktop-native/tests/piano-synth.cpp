// Linux test + benchmark for piano-synth.h. Build: g++ -std=c++17 -O2 -I.. piano-synth.cpp -o piano-synth
#include "piano-synth.h"
#include <cassert>
#include <chrono>
#include <cstdio>
#include <iostream>
#include <vector>

static double rms(const std::vector<float>& b,size_t from=0){double s=0;for(size_t i=from;i<b.size();++i)s+=b[i]*b[i];return std::sqrt(s/std::max<size_t>(1,b.size()-from));}

int main(){
 const double sr=48000;
 // 1. every key of an 88-key piano (A0..C8) is audible with every timbre
 int checked=0;
 for(int t=0;t<4;++t)for(int n=21;n<=108;++n){
  psynth::Engine e(sr);
  psynth::Command c;c.kind=psynth::Command::Instrument;c.value=t;e.push(c);
  c=psynth::Command{};c.kind=psynth::Command::NoteOn;c.note=n;c.velocity=90;e.push(c);
  std::vector<float> buf(4800*2);e.render(buf.data(),4800,2);   // 100 ms
  const double r=rms(buf);
  if(r<.004){std::fprintf(stderr,"timbre %d note %d too quiet: rms %.5f\n",t,n,r);return 1;}
  for(float x:buf)assert(std::isfinite(x)&&std::fabs(x)<=1.f);
  ++checked;
 }
 // notes outside the synth's audible range are counted, never crash
 {psynth::Engine e(sr);psynth::Command c;c.kind=psynth::Command::NoteOn;c.note=128;e.push(c);c.note=-1;e.push(c);std::vector<float> b(64);e.render(b.data(),32,2);assert(e.stats.outOfRange==2);}

 // 2. a key press sounds inside the first 32-frame sub-block of the next buffer
 {psynth::Engine e(sr);psynth::Command c;c.kind=psynth::Command::NoteOn;c.note=60;e.push(c);
  std::vector<float> b(480);e.render(b.data(),480,1);int first=-1;for(int i=0;i<480;++i)if(std::fabs(b[i])>1e-6f){first=i;break;}
  assert(first>=0&&first<psynth::kSub);
  assert(e.stats.lastQueueUs>=0);
  // release: silent (voice freed) within 0.5 s
  c.kind=psynth::Command::NoteOff;e.push(c);std::vector<float> r(24000);e.render(r.data(),24000,1);
  assert(e.stats.voices==0);
  std::vector<float> tail(480);e.render(tail.data(),480,1);assert(rms(tail)<1e-6);
 }
 // 3. re-striking a held key and many keys at once: bounded voices, no clipping
 {psynth::Engine e(sr);psynth::Command c;c.kind=psynth::Command::Polyphony;c.value=64;e.push(c);
  for(int n=20;n<120;++n){c=psynth::Command{};c.kind=psynth::Command::NoteOn;c.note=n;c.velocity=127;e.push(c);}
  std::vector<float> b(4800*2);e.render(b.data(),4800,2);
  assert(e.stats.voices<=64&&e.stats.stolen>=36);
  for(float x:b)assert(std::isfinite(x)&&std::fabs(x)<=1.f);
 }
 // 4. sequencer: onsets at song time, independent of the buffer size
 for(int block:{128,441,1024}){
  auto song=std::make_shared<piano::Song>();
  for(int i=0;i<5;++i){song->notes.push_back({i*250.0,i*250.0+100,60+i,0,100});song->events.push_back({i*250.0,0,0,60+i,100});song->events.push_back({i*250.0+100,1,0,60+i,0});}
  std::stable_sort(song->events.begin(),song->events.end(),[](auto&a,auto&b){return a.ms<b.ms;});song->lengthMs=1100;
  psynth::Engine e(sr);std::vector<double> onsets;uint64_t frame=0;
  e.midiOut=[&](int st,int,int){if((st&0xf0)==0x90)onsets.push_back(frame*1000.0/sr);};
  psynth::Command c;c.kind=psynth::Command::Song;c.song=song;e.push(c);c=psynth::Command{};c.kind=psynth::Command::Play;e.push(c);
  // render one sub-block at a time inside each buffer to know the frame
  while(frame<sr*1.5){
   e.render(nullptr,0,1);   // apply commands
   for(int done=0;done<block;done+=psynth::kSub){e.render(nullptr,std::min(psynth::kSub,block-done),1);frame+=std::min(psynth::kSub,block-done);}
  }
  assert(onsets.size()==5);
  for(int i=0;i<5;++i)assert(std::fabs(onsets[i]-i*250.0)<=psynth::kSub*1000.0/sr+.01);
  assert(!e.playing);   // stopped at the end (no loop)
 }
 // 5. tempo and seek
 {auto song=std::make_shared<piano::Song>();song->events.push_back({1000,0,0,60,100});song->events.push_back({1100,1,0,60,0});song->lengthMs=1100;
  psynth::Engine e(sr);int ons=0;e.midiOut=[&](int st,int,int){if((st&0xf0)==0x90)++ons;};
  psynth::Command c;c.kind=psynth::Command::Song;c.song=song;e.push(c);
  c=psynth::Command{};c.kind=psynth::Command::Tempo;c.value=2;e.push(c);
  c=psynth::Command{};c.kind=psynth::Command::Play;e.push(c);
  std::vector<float> b(1);e.render(nullptr,24100,1);   // 0.5 s at 2x = song 1000 ms
  assert(ons==1&&e.posMs>=999);
  c=psynth::Command{};c.kind=psynth::Command::Seek;c.value=0;e.push(c);e.render(nullptr,32,1);assert(e.posMs<5);
 }
 // 6. benchmark: 48 sustained voices, 10 s of 48 kHz stereo
 {psynth::Engine e(sr);psynth::Command c;c.kind=psynth::Command::Instrument;c.value=2;e.push(c);   // organ: never decays
  for(int i=0;i<48;++i){c=psynth::Command{};c.kind=psynth::Command::NoteOn;c.note=36+i;e.push(c);}
  std::vector<float> b(480*2);const auto t0=std::chrono::steady_clock::now();
  for(int i=0;i<1000;++i)e.render(b.data(),480,2);
  const double s=std::chrono::duration<double>(std::chrono::steady_clock::now()-t0).count();
  std::printf("synth: 48 voices, 10 s audio rendered in %.3f s (%.1f%% of one core)\n",s,s*10);
  assert(e.stats.voices==48);
 }
 std::cout<<"piano-synth: "<<checked<<" key/timbre pairs audible, first-sub-block onset, release, 64-voice cap, sample-accurate sequencer, tempo/seek passed\n";
}
