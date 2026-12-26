#pragma once
// v0.3.49 Piano: built-in software synth and sequencer. Platform-independent
// (tests/piano-synth.cpp renders, times and checks it on Linux); the
// Windows audio output (WASAPI) is in piano-audio.h.
//
// Why: 0.3.48 sent notes to the Windows MIDI mapper (Microsoft GS Wavetable
// Synth) from the 16 ms UI timer. That synth adds its own output delay,
// limits voices, and every slow frame delayed the next batch of notes, so
// notes came late and in bunches. Here the song is sequenced inside the
// audio callback, sample-accurately (32-frame sub-blocks), and key presses
// reach the voices at the next sub-block of the next audio buffer.
#include "piano-core.h"
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <functional>
#include <memory>
#include <mutex>

namespace psynth {
constexpr int kPartials=8;
constexpr int kSub=32;   // frames per sequencer step

enum class Timbre { Piano=0, ElectricPiano=1, Organ=2, MusicBox=3 };
inline Timbre timbreFrom(const std::string& s){
 if(s=="Electric Piano")return Timbre::ElectricPiano;if(s=="Organ")return Timbre::Organ;if(s=="Music Box")return Timbre::MusicBox;return Timbre::Piano;
}

struct Command {
 enum Kind { NoteOn, NoteOff, AllOff, Play, Pause, Stop, Seek, Song, Volume, Instrument, Polyphony, Tempo, Transpose, Drums, Loop, Sustain, Programs } kind=NoteOn;
 int note=0, velocity=100, source=1;     // source 0 = sequencer, 1.. = manual sources
 double value=0;
 std::shared_ptr<const piano::Song> song;
 int64_t stampNs=0;
};

inline int64_t nowNs(){return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();}

struct Voice {
 bool active=false, released=false;
 int note=0, source=0; uint32_t order=0;
 float amp[kPartials]{}, decay[kPartials]{}, phase[kPartials]{}, inc[kPartials]{};
 int partials=0;
 float attack=0, attackStep=0, env=1, releaseMul=1, level=0;
};

class Engine {
public:
 explicit Engine(double sampleRate=48000):sr(sampleRate){
  for(int i=0;i<=kTable;++i)table[i]=(float)std::sin(2*3.14159265358979*i/kTable);
 }
 double sampleRate() const {return sr;}
 void push(Command c){c.stampNs=nowNs();std::lock_guard<std::mutex> l(queueMutex);queue.push_back(std::move(c));}

 // UI-readable state
 std::atomic<double> posMs{0};
 std::atomic<bool> playing{false};
 std::array<std::atomic<uint8_t>,128> sounding{};   // sequencer notes held now (for key highlights)
 struct Stats {
  std::atomic<int> voices{0}, peakVoices{0}, polyphony{0};
  std::atomic<uint64_t> notesOn{0}, stolen{0}, outOfRange{0}, blocks{0}, frames{0};
  std::atomic<int> lastQueueUs{0}, maxQueueUs{0};    // command wait until the audio thread applied it
  std::atomic<float> load{0};                         // render time / buffer time (last buffer)
 } stats;

 // When set (Windows MIDI mode) note events are forwarded here instead of
 // being synthesised; render() then only advances the sequencer.
 std::function<void(int status,int a,int b)> midiOut;

 // Audio thread: fills `frames` interleaved frames of `channels` channels.
 void render(float* out,int frames,int channels){
  const auto t0=std::chrono::steady_clock::now();
  apply();
  int done=0;
  while(done<frames){
   const int n=std::min(kSub,frames-done);
   sequence(n);
   if(out)synth(out+done*channels,n,channels);
   done+=n;
  }
  stats.blocks++;stats.frames+=frames;
  const double used=std::chrono::duration<double>(std::chrono::steady_clock::now()-t0).count();
  stats.load=(float)(used/(frames/sr));
 }

private:
 static constexpr int kTable=2048;
 float table[kTable+1];
 double sr;
 std::mutex queueMutex; std::vector<Command> queue, work;
 std::vector<Voice> voices=std::vector<Voice>(128);
 uint32_t order=0;
 int polyphony=64; float volume=100/127.f; Timbre timbre=Timbre::Piano;
 double tempo=1; int transpose=0; bool drums=false, loop=false, sustain=false, programs=false;
 std::shared_ptr<const piano::Song> song; size_t next=0; double pos=0; bool isPlaying=false;
 std::array<int,128> seqHeld{};

 float sine(float ph) const {const float x=ph*kTable;int i=(int)x;const float f=x-i;i&=kTable-1;return table[i]+(table[i+1]-table[i])*f;}

 void apply(){
  {std::lock_guard<std::mutex> l(queueMutex);work.swap(queue);}
  const int64_t now=nowNs();
  for(auto& c:work){
   const int waitUs=(int)std::min<int64_t>((now-c.stampNs)/1000,1000000000);
   stats.lastQueueUs=waitUs;if(waitUs>stats.maxQueueUs)stats.maxQueueUs=waitUs;
   switch(c.kind){
    case Command::NoteOn:noteOn(c.note,c.velocity,c.source);break;
    case Command::NoteOff:noteOff(c.note,c.source);break;
    case Command::AllOff:allOff(true);break;
    case Command::Play:if(song){if(pos>=song->lengthMs){pos=0;next=0;}isPlaying=true;}break;
    case Command::Pause:isPlaying=false;releaseSequencer();break;
    case Command::Stop:isPlaying=false;releaseSequencer();pos=0;next=0;break;
    case Command::Seek:seek(c.value);break;
    case Command::Song:releaseSequencer();song=c.song;pos=0;next=0;isPlaying=false;break;
    case Command::Volume:volume=(float)std::clamp(c.value,0.0,127.0)/127.f;break;
    case Command::Instrument:timbre=(Timbre)std::clamp((int)c.value,0,3);break;
    case Command::Polyphony:polyphony=std::clamp((int)c.value,8,128);break;
    case Command::Tempo:tempo=std::clamp(c.value,.1,4.0);break;
    case Command::Transpose:releaseSequencer();transpose=std::clamp((int)c.value,-48,48);break;
    case Command::Drums:drums=c.value!=0;break;
    case Command::Loop:loop=c.value!=0;break;
    case Command::Programs:programs=c.value!=0;break;
    case Command::Sustain:sustain=c.value!=0;if(!sustain)for(auto& v:voices)if(v.active&&v.released)v.releaseMul=releaseFor(v.note);break;
   }
  }
  work.clear();
  stats.polyphony=polyphony;
  playing=isPlaying;posMs=pos;
 }
 void seek(double ms){
  releaseSequencer();pos=std::max(0.0,ms);next=0;
  if(song){auto& ev=song->events;next=(size_t)(std::lower_bound(ev.begin(),ev.end(),pos,[](const piano::Event& e,double t){return e.ms<t;})-ev.begin());}
 }
 void releaseSequencer(){
  for(int n=0;n<128;++n)if(seqHeld[n]){seqHeld[n]=0;noteOff(n,0,true);sounding[n]=0;}
 }
 void sequence(int frames){
  if(!isPlaying||!song){posMs=pos;return;}
  pos+=frames*1000.0/sr*tempo;
  auto& ev=song->events;
  while(next<ev.size()&&ev[next].ms<=pos){
   const auto& e=ev[next++];
   if(e.kind==2){if(programs&&midiOut)midiOut(0xC0|(e.channel&15),e.a&127,0);continue;}
   if(e.channel==9&&!drums)continue;
   const int note=e.a+transpose;
   if(note<0||note>127){if(e.kind==0)stats.outOfRange++;continue;}
   if(e.kind==0){noteOn(note,e.b,0,e.channel);seqHeld[note]++;sounding[note]=(uint8_t)std::min(255,seqHeld[note]);}
   else if(seqHeld[note]>0){if(--seqHeld[note]==0)noteOff(note,0,false,e.channel);sounding[note]=(uint8_t)seqHeld[note];}
  }
  if(pos>song->lengthMs+300){
   releaseSequencer();next=0;
   if(loop)pos=0;else{isPlaying=false;pos=song->lengthMs;}
  }
  posMs=pos;playing=isPlaying;
 }
 float releaseFor(int note) const {
  // damper: ~0.12 s; keys above G#6 have no damper on a real piano
  const double t=timbre==Timbre::Organ?.05:note>=92?.9:.12;
  return (float)std::exp(-1.0/(t*sr/6.9));
 }
 void noteOn(int note,int velocity,int source,int channel=0){
  if(note<0||note>127){stats.outOfRange++;return;}
  stats.notesOn++;
  if(midiOut){midiOut(0x90|(channel&15),note,std::clamp(velocity*(int)std::lround(volume*127)/127,1,127));return;}
  // a re-struck key: fade the old voice quickly instead of cutting it
  for(auto& v:voices)if(v.active&&!v.released&&v.note==note&&v.source==source){v.released=true;v.releaseMul=(float)std::exp(-1.0/(.008*sr/6.9));}
  Voice* slot=nullptr;int activeCount=0;
  for(auto& v:voices)if(v.active)++activeCount;
  if(activeCount<polyphony)for(auto& v:voices)if(!v.active){slot=&v;break;}
  if(!slot){
   // steal: the quietest released voice, else the oldest one
   Voice* best=nullptr;
   for(auto& v:voices)if(v.active&&v.released&&(!best||v.level<best->level))best=&v;
   if(!best)for(auto& v:voices)if(v.active&&(!best||v.order<best->order))best=&v;
   slot=best;stats.stolen++;
  }
  if(!slot)return;
  start(*slot,note,velocity,source);
 }
 void start(Voice& v,int note,int velocity,int source){
  v=Voice{};v.active=true;v.note=note;v.source=source;v.order=++order;
  const double f0=440.0*std::pow(2.0,(note-69)/12.0);
  const float vel=std::clamp(velocity,1,127)/127.f;
  const float loud=.25f+.75f*vel*vel;
  double tau=4.5*std::pow(2.0,-(note-36)/18.0);tau=std::clamp(tau,.35,6.0);
  double ratios[kPartials]={1,2,3,4,5,6,7,8};float amps[kPartials]={1,.5f,.3f,.2f,.12f,.08f,.05f,.03f};double tauScale=.5;
  int count=kPartials;
  switch(timbre){
   case Timbre::Piano:{
    const double B=.00035*std::pow(std::max(1.0,note/60.0),2);
    for(int k=0;k<kPartials;++k){const int h=k+1;ratios[k]=h*std::sqrt(1+B*h*h);amps[k]=(float)(1/std::pow(h,1.1))*(k==0?1.f:(.45f+.55f*vel));}
    // low notes: weaker fundamental, stronger partials (audible on small speakers)
    if(note<48){amps[0]*=.6f;amps[1]*=1.3f;amps[2]*=1.3f;}
    break;}
   case Timbre::ElectricPiano:{const double r[]={1,2,3,4,7,10,14,1.001};const float a[]={1,.32f,.12f,.06f,.04f*vel,.03f*vel,.05f*vel,.2f};for(int k=0;k<kPartials;++k){ratios[k]=r[k];amps[k]=a[k];}tau=std::clamp(tau*.7,.3,3.0);tauScale=1.2;break;}
   case Timbre::Organ:{const double r[]={.5,1,2,3,4,6,8,10};const float a[]={.5f,1,.7f,.45f,.35f,.2f,.15f,.08f};for(int k=0;k<kPartials;++k){ratios[k]=r[k];amps[k]=a[k];}tau=1e6;tauScale=0;break;}
   case Timbre::MusicBox:{const double r[]={1,2.01,3.0,4.2,5.4,6.8,8.9,11.1};const float a[]={1,.25f,.35f,.12f,.18f,.06f,.05f,.03f};for(int k=0;k<kPartials;++k){ratios[k]=r[k];amps[k]=a[k];}tau=std::clamp(tau*.4,.25,1.6);tauScale=.9;break;}
  }
  v.partials=0;
  for(int k=0;k<count;++k){
   const double f=f0*ratios[k];if(f>=sr*.45||f<15)continue;
   const int i=v.partials++;
   v.inc[i]=(float)(f/sr);v.phase[i]=(float)((k*.137)-std::floor(k*.137));
   v.amp[i]=amps[k]*loud;
   const double t=tau/(1+tauScale*k);
   v.decay[i]=(float)std::exp(-1.0/(t*sr));
  }
  if(v.partials==0){v.active=false;stats.outOfRange++;return;}
  v.attack=0;v.attackStep=(float)(1.0/(.003*sr));v.env=1;v.releaseMul=1;v.level=1;
 }
 void noteOff(int note,int source,bool quick=false,int channel=0){
  if(note<0||note>127)return;
  if(midiOut){midiOut(0x80|(channel&15),note,0);return;}
  for(auto& v:voices)if(v.active&&!v.released&&v.note==note&&v.source==source){
   v.released=true;v.releaseMul=quick?(float)std::exp(-1.0/(.02*sr/6.9)):(sustain?1.f:releaseFor(note));
  }
 }
 void allOff(bool quick){
  for(int n=0;n<128;++n){seqHeld[n]=0;sounding[n]=0;}
  if(midiOut){for(int ch=0;ch<16;++ch)midiOut(0xB0|ch,123,0);return;}   // all notes off on every channel
  for(auto& v:voices)if(v.active){v.released=true;v.releaseMul=quick?(float)std::exp(-1.0/(.02*sr/6.9)):releaseFor(v.note);}
 }
 void synth(float* out,int frames,int channels){
  for(int i=0;i<frames*channels;++i)out[i]=0;
  if(midiOut)return;
  int active=0;
  const float gain=.22f*volume;
  for(auto& v:voices){
   if(!v.active)continue;++active;
   float peak=0;
   for(int i=0;i<frames;++i){
    float s=0;
    for(int k=0;k<v.partials;++k){s+=v.amp[k]*sine(v.phase[k]);v.amp[k]*=v.decay[k];v.phase[k]+=v.inc[k];if(v.phase[k]>=1)v.phase[k]-=1;}
    if(v.attack<1){v.attack=std::min(1.f,v.attack+v.attackStep);s*=v.attack;}
    if(v.released)v.env*=v.releaseMul;
    s*=v.env*gain;
    const float a=std::fabs(s);if(a>peak)peak=a;
    for(int c=0;c<channels;++c)out[i*channels+c]+=s;
   }
   v.level=peak;
   // finished: released and faded, or decayed below hearing
   float sum=0;for(int k=0;k<v.partials;++k)sum+=v.amp[k];
   if((v.released&&v.env<.0005f)||sum*v.env<.0002f){v.active=false;}
  }
  // soft limiter above 0.8 (many notes at once must not clip)
  for(int i=0;i<frames*channels;++i){float x=out[i];const float a=std::fabs(x);if(a>.8f){const float y=.8f+.2f*std::tanh((a-.8f)/.2f);out[i]=x<0?-y:y;}}
  stats.voices=active;if(active>stats.peakVoices)stats.peakVoices=active;
 }
};
} // namespace psynth
