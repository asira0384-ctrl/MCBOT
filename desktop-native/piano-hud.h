#pragma once
// Piano HUD (v0.3.45, redesigned in v0.3.49). Included by main.cpp after its
// drawing helpers.
//  - Sound: built-in synth on its own audio thread (piano-audio.h), or the
//    Windows MIDI mapper. The song is sequenced in that thread, so slow
//    frames no longer delay notes.
//  - Songs: MIDI files or pasted text (piano-text.h), played automatically
//    or one step per key press ("@" / "[" by default, piano-play.h).
//  - Display: every sounding note rises from its key (auto, text, step and
//    manual play look the same and follow the audio clock); optional
//    falling preview of upcoming notes; sparks and key light.
#include "piano-core.h"
#include "piano-text.h"
#include "piano-play.h"
#include "piano-audio.h"
#include <mmsystem.h>

void change(std::string m,std::string k,J v);

inline double pianoNowMs(){static LARGE_INTEGER f{};if(!f.QuadPart)QueryPerformanceFrequency(&f);LARGE_INTEGER t;QueryPerformanceCounter(&t);return t.QuadPart*1000.0/f.QuadPart;}

struct PianoRuntime {
 // song (MIDI or text) shared with the audio thread
 std::shared_ptr<piano::Song> song; std::wstring loaded; bool hasSong=false; std::string songKind;   // "MIDI" / "Text"
 piano::StepPlayer steps; int stepsTranspose=0; bool stepsDrums=false;
 // audio
 PianoAudio audio; std::shared_ptr<psynth::Engine> engine; std::string audioKey;
 std::mutex engineMutex;   // guards `engine` for the MIDI input callback
 double sentVolume=-1,sentTempo=-1; int sentInstrument=-1,sentPolyphony=-1,sentTranspose=1000,sentDrums=-1,sentLoop=-1,sentPrograms=-1;
 // playback clock as shown (extrapolated between audio buffers)
 bool playing=false; double pos=0, posSeen=-1, posAt=0;
 // manual notes (mouse 1, computer keys 2, MIDI input 3, step keys 4)
 std::array<int,128> manualHeld{};
 struct Trail { int note; double start,end; };   // pianoNowMs() times, end<0 while held
 std::vector<Trail> trails;
 piano::Sparks sparks; double sparksAt=0;
 std::array<float,128> glow{};
 int mouseNote=-1; std::set<int> keyNotes;
 HMIDIIN in=nullptr; std::mutex inMutex; std::vector<std::array<int,3>> inQueue;
 // text sheet
 std::string textSource; piano::TextResult text; bool textParsed=false;
 bool help=false, formatHelp=false; int capture=0;   // capture: waiting for step key 1 or 2
 // lyrics from "text, 3s" lines
 std::vector<piano::TimedLine> textLyrics; std::string textLyricsSource;
 std::string status;
 // measurements
 double inputMs=-1, drawMs=0, drawMax=0, frameAt=0; int frames=0; double fps=0, fpsAt=0;
 Bitmap* keyCache=nullptr; std::string keyCacheKey;
 // keyCache is kept until the process exits (GDI+ must outlive it)
} pianoRt;

int pianoTranspose(){return (int)std::lround(nv("Piano","Transpose",0));}
std::string pianoSource(){auto m=sv("Piano","Mode","MIDI");return m=="Text"?"Text":m=="Manual"?"Manual":"MIDI";}
bool pianoStepMode(){return sv("Piano","Play","Auto")=="Step"&&pianoSource()!="Manual";}

std::shared_ptr<psynth::Engine> pianoEngine(){std::lock_guard<std::mutex> l(pianoRt.engineMutex);return pianoRt.engine;}
void pianoCmd(psynth::Command::Kind k,double value=0){auto e=pianoEngine();if(!e)return;psynth::Command c;c.kind=k;c.value=value;e->push(c);}

// (Re)start the audio output when the source or buffer setting changes, and
// send changed settings to the engine.
void pianoAudioSync(){
 const bool want=localOn["Piano"];
 // 1 ms timer resolution while the Piano is on, so the 16 ms UI timer can reach 60 fps
 static bool fineTimer=false;if(want!=fineTimer){if(want)timeBeginPeriod(1);else timeEndPeriod(1);fineTimer=want;}
 if(!want){if(pianoRt.engine){pianoRt.audio.stop();std::lock_guard<std::mutex> l(pianoRt.engineMutex);pianoRt.engine.reset();pianoRt.audioKey.clear();pianoRt.playing=false;}return;}
 const std::string key=sv("Piano","Sound Source","Built-in")+"|"+std::to_string((int)nv("Piano","Audio Buffer",10));
 if(key!=pianoRt.audioKey||!pianoRt.engine){
  const double resume=pianoRt.pos;const bool wasPlaying=pianoRt.playing;
  auto e=pianoRt.audio.start(sv("Piano","Sound Source","Built-in"),(int)nv("Piano","Audio Buffer",10));
  {std::lock_guard<std::mutex> l(pianoRt.engineMutex);pianoRt.engine=e;}
  pianoRt.audioKey=key;
  pianoRt.sentVolume=-1;pianoRt.sentTempo=-1;pianoRt.sentInstrument=-1;pianoRt.sentPolyphony=-1;pianoRt.sentTranspose=1000;pianoRt.sentDrums=-1;pianoRt.sentLoop=-1;pianoRt.sentPrograms=-1;
  if(pianoRt.song){psynth::Command c;c.kind=psynth::Command::Song;c.song=pianoRt.song;e->push(c);pianoCmd(psynth::Command::Seek,resume);if(wasPlaying&&!pianoStepMode())pianoCmd(psynth::Command::Play);}
  if(!pianoRt.audio.error.empty())pianoRt.status="Audio: "+pianoRt.audio.error+" (using "+pianoRt.audio.source+")";
 }
 auto e=pianoRt.engine;if(!e)return;
 const double volume=bv("Piano","Sound",true)?nv("Piano","Volume",100):0;
 if(volume!=pianoRt.sentVolume){pianoCmd(psynth::Command::Volume,volume);pianoRt.sentVolume=volume;}
 const double tempo=nv("Piano","Tempo",100)/100.0;if(tempo!=pianoRt.sentTempo){pianoCmd(psynth::Command::Tempo,tempo);pianoRt.sentTempo=tempo;}
 const int inst=(int)psynth::timbreFrom(sv("Piano","Built-in Sound","Piano"));if(inst!=pianoRt.sentInstrument){pianoCmd(psynth::Command::Instrument,inst);pianoRt.sentInstrument=inst;}
 const int poly=(int)nv("Piano","Polyphony",64);if(poly!=pianoRt.sentPolyphony){pianoCmd(psynth::Command::Polyphony,poly);pianoRt.sentPolyphony=poly;}
 const int tr=pianoTranspose();if(tr!=pianoRt.sentTranspose){pianoCmd(psynth::Command::Transpose,tr);pianoRt.sentTranspose=tr;}
 const int drums=bv("Piano","Drums",false);if(drums!=pianoRt.sentDrums){pianoCmd(psynth::Command::Drums,drums);pianoRt.sentDrums=drums;}
 const int loop=bv("Piano","Loop",false);if(loop!=pianoRt.sentLoop){pianoCmd(psynth::Command::Loop,loop);pianoRt.sentLoop=loop;}
 const int programs=!bv("Piano","Fixed Instrument",true);if(programs!=pianoRt.sentPrograms){pianoCmd(psynth::Command::Programs,programs);pianoRt.sentPrograms=programs;}
 if(pianoRt.audio.source=="Windows MIDI")pianoRt.audio.setProgram((int)std::lround(nv("Piano","Instrument",0)));
}

// ---- manual notes ------------------------------------------------------------
void pianoPress(int note,int vel,int source){
 if(note<0||note>127)return;
 pianoRt.manualHeld[note]++;pianoRt.glow[note]=1.f;
 if(auto e=pianoEngine()){psynth::Command c;c.kind=psynth::Command::NoteOn;c.note=note;c.velocity=vel;c.source=source;e->push(c);}
 pianoRt.trails.push_back({note,pianoNowMs(),-1});if(pianoRt.trails.size()>600)pianoRt.trails.erase(pianoRt.trails.begin());
 if(bv("Piano","Sparks",true))pianoRt.sparks.burst(note,(int)nv("Piano","Spark Amount",8),1);
}
void pianoRelease(int note,int source){
 if(note<0||note>127||pianoRt.manualHeld[note]==0)return;
 pianoRt.manualHeld[note]--;
 if(auto e=pianoEngine()){psynth::Command c;c.kind=psynth::Command::NoteOff;c.note=note;c.source=source;e->push(c);}
 const double now=pianoNowMs();
 for(auto it=pianoRt.trails.rbegin();it!=pianoRt.trails.rend();++it)if(it->note==note&&it->end<0){it->end=now;break;}
}
void pianoManualAllOff(){
 for(int n=0;n<128;++n)while(pianoRt.manualHeld[n]>0){for(int s=1;s<=4;++s)if(auto e=pianoEngine()){psynth::Command c;c.kind=psynth::Command::NoteOff;c.note=n;c.source=s;e->push(c);}pianoRt.manualHeld[n]--;}
 const double now=pianoNowMs();for(auto& t:pianoRt.trails)if(t.end<0)t.end=now;
 pianoRt.mouseNote=-1;pianoRt.keyNotes.clear();pianoRt.steps.releaseAll();
}
void pianoAllOff(){pianoManualAllOff();pianoCmd(psynth::Command::AllOff);}

void CALLBACK pianoMidiIn(HMIDIIN,UINT msg,DWORD_PTR,DWORD_PTR p1,DWORD_PTR){
 if(msg!=MIM_DATA)return;const int st=p1&0xff,a=(p1>>8)&0x7f,b=(p1>>16)&0x7f;
 if((st&0xf0)!=0x90&&(st&0xf0)!=0x80)return;
 std::lock_guard<std::mutex> l(pianoRt.inMutex);pianoRt.inQueue.push_back({st,a,b});
}
void pianoSyncInput(){
 const bool want=localOn["Piano"]&&bv("Piano","MIDI Input",false);
 static ULONGLONG retryAt=0;
 if(want&&!pianoRt.in&&GetTickCount64()<retryAt)return;
 if(want&&!pianoRt.in){retryAt=GetTickCount64()+3000;
  if(midiInGetNumDevs()==0){pianoRt.status="No MIDI input device";return;}
  if(midiInOpen(&pianoRt.in,0,(DWORD_PTR)pianoMidiIn,0,CALLBACK_FUNCTION)==MMSYSERR_NOERROR)midiInStart(pianoRt.in);else{pianoRt.in=nullptr;pianoRt.status="MIDI input could not be opened";}
 }else if(!want&&pianoRt.in){midiInStop(pianoRt.in);midiInClose(pianoRt.in);pianoRt.in=nullptr;}
}

// ---- songs -------------------------------------------------------------------
void pianoSetSong(piano::Song s,const std::string& kind){
 pianoAllOff();
 pianoRt.song=std::make_shared<piano::Song>(std::move(s));pianoRt.hasSong=true;pianoRt.songKind=kind;pianoRt.pos=0;pianoRt.posSeen=-1;pianoRt.playing=false;
 pianoRt.steps.load(piano::buildSteps(*pianoRt.song,pianoTranspose(),bv("Piano","Drums",false)));pianoRt.stepsTranspose=pianoTranspose();pianoRt.stepsDrums=bv("Piano","Drums",false);
 if(auto e=pianoEngine()){psynth::Command c;c.kind=psynth::Command::Song;c.song=pianoRt.song;e->push(c);}
}
void pianoLoad(const std::wstring& path){
 std::error_code ec;auto size=fs::file_size(path,ec);
 if(ec||size==0)throw std::runtime_error("MIDI file cannot be read");
 if(size>8*1024*1024)throw std::runtime_error("MIDI file is larger than 8 MB");
 std::ifstream f{fs::path(path),std::ios::binary};std::vector<uint8_t> data((std::istreambuf_iterator<char>(f)),{});
 auto song=piano::parseMidi(data);
 const std::string title=song.title.empty()?utf(fs::path(path).filename().wstring()):song.title;const size_t count=song.notes.size();
 pianoSetSong(std::move(song),"MIDI");pianoRt.loaded=path;
 values["Piano"]["MIDI File"]=utf(path);persist();
 pianoRt.status=title+"  •  "+std::to_string(count)+" notes";
 toast("Piano: "+pianoRt.status);
}
void pianoEnsureLoaded(){
 auto path=wide(sv("Piano","MIDI File"));
 if(!path.empty()&&(path!=pianoRt.loaded||pianoRt.songKind!="MIDI"))pianoLoad(path);
}
// Parse the pasted sheet. A text with errors is not played; the errors are
// listed in the Piano settings with line and column.
bool pianoLoadText(bool quiet=false){
 const auto src=sv("Piano","Sheet Text");
 pianoRt.text=piano::parseText(src,nv("Piano","Text BPM",120),sv("Piano","Text Format","Auto"));
 pianoRt.textSource=src+"|"+sv("Piano","Text Format","Auto")+"|"+std::to_string(nv("Piano","Text BPM",120));pianoRt.textParsed=true;
 const bool english=sv("ClickGUI","Language")=="English";
 if(!pianoRt.text.ok()){
  pianoRt.status=pianoRt.text.errors.empty()?"Text: no notes":piano::describe(pianoRt.text.errors[0],english);
  if(!quiet)toast("Piano text: "+pianoRt.status,true);
  return false;
 }
 const auto steps=pianoRt.text.steps;const auto fmt=pianoRt.text.format;
 pianoSetSong(pianoRt.text.song,"Text");pianoRt.loaded.clear();
 pianoRt.status="Text ("+fmt+")  •  "+std::to_string(steps)+" steps";
 if(!quiet)toast("Piano: "+pianoRt.status);
 return true;
}
bool pianoTextChanged(){return sv("Piano","Sheet Text")+"|"+sv("Piano","Text Format","Auto")+"|"+std::to_string(nv("Piano","Text BPM",120))!=pianoRt.textSource;}
void pianoPrepareSong(){
 const auto src=pianoSource();
 if(src=="MIDI"){pianoEnsureLoaded();if(!pianoRt.hasSong||pianoRt.songKind!="MIDI")throw std::runtime_error("Choose a MIDI file first (MIDI button or drop a .mid file)");}
 else if(src=="Text"){if(pianoRt.songKind!="Text"||pianoTextChanged()){if(!pianoLoadText(true))throw std::runtime_error("Piano text: "+pianoRt.status);}}
 else throw std::runtime_error("Mode is Manual: play with the mouse, computer keys or a MIDI keyboard");
 if(pianoRt.stepsTranspose!=pianoTranspose()||pianoRt.stepsDrums!=bv("Piano","Drums",false)){pianoRt.steps.load(piano::buildSteps(*pianoRt.song,pianoTranspose(),bv("Piano","Drums",false)));pianoRt.stepsTranspose=pianoTranspose();pianoRt.stepsDrums=bv("Piano","Drums",false);}
}
void pianoPlay(){
 pianoAudioSync();pianoPrepareSong();
 if(pianoStepMode()){pianoRt.status=std::string("Step play: press ")+"the step keys";return;}
 if(pianoRt.song&&pianoRt.pos>=pianoRt.song->lengthMs){pianoRt.pos=0;pianoCmd(psynth::Command::Seek,0);}
 pianoCmd(psynth::Command::Play);pianoRt.playing=true;pianoRt.posSeen=-1;
}
void pianoStop(bool rewind){
 pianoCmd(rewind?psynth::Command::Stop:psynth::Command::Pause);pianoRt.playing=false;pianoManualAllOff();
 if(rewind){pianoRt.pos=0;pianoRt.steps.reset();}
}
void pianoSaveText(){
 wchar_t f[32768]=L"sheet.txt";OPENFILENAMEW o{};o.lStructSize=sizeof(o);o.hwndOwner=hwnd;o.lpstrFile=f;o.nMaxFile=32768;o.lpstrFilter=L"Text\0*.txt\0All\0*.*\0";o.lpstrDefExt=L"txt";o.Flags=OFN_OVERWRITEPROMPT;
 if(!GetSaveFileNameW(&o))return;
 std::ofstream out{fs::path(f),std::ios::binary};out<<sv("Piano","Sheet Text");if(!out)throw std::runtime_error("The text file could not be written");
 toast("Piano: text saved");
}
void pianoOpenTextFile(const std::wstring& path){
 std::error_code ec;auto size=fs::file_size(path,ec);if(ec)throw std::runtime_error("Text file cannot be read");if(size>512*1024)throw std::runtime_error("Text file is larger than 512 KB");
 std::ifstream in{fs::path(path),std::ios::binary};std::string s((std::istreambuf_iterator<char>(in)),{});
 if(s.size()>=3&&(unsigned char)s[0]==0xEF&&(unsigned char)s[1]==0xBB&&(unsigned char)s[2]==0xBF)s.erase(0,3);
 change("Piano","Sheet Text",s);change("Piano","Mode","Text");pianoLoadText();
}
void pianoOpenText(){
 wchar_t f[32768]={};OPENFILENAMEW o{};o.lStructSize=sizeof(o);o.hwndOwner=hwnd;o.lpstrFile=f;o.nMaxFile=32768;o.lpstrFilter=L"Text\0*.txt\0All\0*.*\0";o.Flags=OFN_FILEMUSTEXIST;
 if(GetOpenFileNameW(&o))pianoOpenTextFile(f);
}

// ---- lyrics from text lines ------------------------------------------------------
const std::vector<piano::TimedLine>& pianoTextLyrics(){
 auto src=sv("Piano","Lyric Lines");
 if(src!=pianoRt.textLyricsSource){
  pianoRt.textLyricsSource=src;pianoRt.textLyrics.clear();
  if(!src.empty()){
   try{auto lines=lyrics::parse(wide(src),nv("Piano","Lyric Delay",3),.2);std::vector<std::pair<std::string,double>> rows;for(auto& l:lines)rows.push_back({utf(l.text),l.delayMs/1000.0});pianoRt.textLyrics=piano::timeLines(rows);}
   catch(std::exception& e){pianoRt.status=std::string("Lyrics: ")+e.what();}
  }
 }
 return pianoRt.textLyrics;
}

// ---- step keys -------------------------------------------------------------------
// Stored as "0xC0" (virtual-key code). Defaults: JIS "@" (VK_OEM_3) and
// "[" (VK_OEM_4), the two keys right of P on a Japanese keyboard.
int pianoParseKey(const std::string& s,int fallback){
 if(s.size()>2&&(s.rfind("0x",0)==0||s.rfind("0X",0)==0)){try{const int v=std::stoi(s.substr(2,2),nullptr,16);if(v>0&&v<255)return v;}catch(...){}}
 if(s.size()==1){const SHORT v=VkKeyScanW((wchar_t)(unsigned char)s[0]);if(v!=-1)return v&0xff;}
 return fallback;
}
int pianoStepKey(int which){return which==1?pianoParseKey(sv("Piano","Step Key 1","0xC0"),0xC0):pianoParseKey(sv("Piano","Step Key 2","0xDB"),0xDB);}
std::string pianoKeyName(int vk){
 const UINT ch=MapVirtualKeyW(vk,MAPVK_VK_TO_CHAR)&0x7fff;
 if(ch>=33&&ch<127)return std::string(1,(char)ch);
 wchar_t name[64]={};const LONG scan=(LONG)MapVirtualKeyW(vk,MAPVK_VK_TO_VSC)<<16;
 if(GetKeyNameTextW(scan,name,64)>0)return utf(name);
 char b[8];snprintf(b,sizeof b,"0x%02X",vk);return b;
}
void pianoStepDown(int vk){
 auto notes=pianoRt.steps.press(vk);
 for(int n:notes)pianoPress(n,96,4);
 if(!notes.empty()&&pianoRt.song)pianoRt.pos=pianoRt.steps.positionMs();
 if(pianoRt.steps.finished()&&notes.empty())pianoRt.status="Step play: end (Stop to restart)";
}
void pianoStepUp(int vk){for(int n:pianoRt.steps.release(vk))pianoRelease(n,4);}

// Computer keys. Returns true when consumed.
bool pianoKey(int vk,bool down){
 if(pianoRt.capture&&down){
  if(vk==VK_ESCAPE){pianoRt.capture=0;return true;}
  char b[8];snprintf(b,sizeof b,"0x%02X",vk);change("Piano",pianoRt.capture==1?"Step Key 1":"Step Key 2",std::string(b));
  toast("Piano: step key "+std::to_string(pianoRt.capture)+" = "+pianoKeyName(vk));pianoRt.capture=0;return true;
 }
 if(!localOn["Piano"])return false;
 if(down)pianoRt.inputMs=std::max(0.0,(double)(GetTickCount()-(DWORD)GetMessageTime()));
 if(pianoStepMode()&&(vk==pianoStepKey(1)||vk==pianoStepKey(2))){
  if(down){try{if(!pianoRt.hasSong||(pianoSource()=="Text"&&pianoTextChanged())||(pianoSource()=="MIDI"&&pianoRt.songKind!="MIDI")){pianoAudioSync();pianoPrepareSong();}}catch(std::exception& e){pianoRt.status=e.what();return true;}pianoStepDown(vk);}
  else pianoStepUp(vk);
  return true;
 }
 if(!bv("Piano","Keyboard Input",false))return false;
 const int base=12*((int)std::lround(nv("Piano","Base Octave",4))+1);
 const int note=piano::computerKey(vk,base);if(note<0)return false;
 if(down){if(pianoRt.keyNotes.insert(note).second)pianoPress(note,100,2);}
 else if(pianoRt.keyNotes.erase(note))pianoRelease(note,2);
 return true;
}
void pianoMouseDown(int note){if(pianoRt.mouseNote==note)return;if(pianoRt.mouseNote>=0)pianoRelease(pianoRt.mouseNote,1);pianoRt.mouseNote=note;pianoPress(note,100,1);}
void pianoMouseUp(){if(pianoRt.mouseNote>=0){pianoRelease(pianoRt.mouseNote,1);pianoRt.mouseNote=-1;}}

bool pianoAnimating(){
 if(!localOn["Piano"])return false;
 if(pianoRt.playing||!pianoRt.trails.empty()||!pianoRt.sparks.list.empty())return true;
 for(int n=0;n<128;++n)if(pianoRt.manualHeld[n]||pianoRt.glow[n]>0)return true;
 if(auto e=pianoEngine())if(e->playing)return true;
 return false;
}
void pianoTick(){
 const double now=pianoNowMs();static double lastTick=now;const double dt=std::min(250.0,now-lastTick);lastTick=now;
 pianoSyncInput();
 pianoAudioSync();
 {std::vector<std::array<int,3>> q;{std::lock_guard<std::mutex> l(pianoRt.inMutex);q.swap(pianoRt.inQueue);}
  for(auto& e:q){if((e[0]&0xf0)==0x90&&e[2]>0)pianoPress(e[1],e[2],3);else pianoRelease(e[1],3);}}
 const float decay=float(dt/std::max(60.0,nv("Piano","Glow Fade",350)));
 bool sounding[128]={};if(auto e=pianoEngine())for(int n=0;n<128;++n)sounding[n]=e->sounding[n]>0;
 for(int n=0;n<128;++n){if(sounding[n])pianoRt.glow[n]=1;else if(!pianoRt.manualHeld[n]&&pianoRt.glow[n]>0)pianoRt.glow[n]=std::max(0.f,pianoRt.glow[n]-decay);}
 pianoRt.sparks.update((float)dt);
 const double lane=std::max(.3,nv("Piano","Fall Time",2.5))*1000;
 pianoRt.trails.erase(std::remove_if(pianoRt.trails.begin(),pianoRt.trails.end(),[&](const PianoRuntime::Trail& t){return t.end>=0&&now-t.end>lane*1.3;}),pianoRt.trails.end());
 // playback position from the audio thread, extrapolated between buffers
 if(auto e=pianoEngine()){
  const double p=e->posMs;const bool pl=e->playing;
  if(pl){if(p!=pianoRt.posSeen){pianoRt.posSeen=p;pianoRt.posAt=now;}pianoRt.pos=p+std::min(60.0,(now-pianoRt.posAt)*nv("Piano","Tempo",100)/100.0);}
  else if(!pianoStepMode())pianoRt.pos=p;
  if(pianoRt.playing&&!pl&&p>=1)pianoRt.playing=false;   // song ended
  if(pl)pianoRt.playing=true;
 }
 // sparks for sequenced notes as they start (rising display)
 if(pianoRt.playing&&pianoRt.song&&bv("Piano","Sparks",true)){
  static double lastPos=-1;const double from=lastPos<0||pianoRt.pos<lastPos?pianoRt.pos:lastPos;
  auto& notes=pianoRt.song->notes;const int tr=pianoTranspose();
  auto it=std::lower_bound(notes.begin(),notes.end(),from,[](const piano::Note& n,double t){return n.start<t;});
  int bursts=0;for(;it!=notes.end()&&it->start<pianoRt.pos&&bursts<24;++it){if(it->channel==9&&!bv("Piano","Drums",false))continue;pianoRt.sparks.burst(it->note+tr,std::max(1,(int)nv("Piano","Spark Amount",8)/2),.8f);++bursts;}
  lastPos=pianoRt.pos;
 }
 // Chat Lyrics: each new MIDI lyric line goes to the selected Bot's public
 // chat through the normal chat queue (at most one per Chat Interval).
 if(pianoRt.playing&&bv("Piano","Chat Lyrics",false)&&sv("Piano","Lyrics","MIDI")=="MIDI"&&pianoRt.song&&!pianoRt.song->lyrics.empty()){
  static int sentLine=-1;static ULONGLONG sentAt=0;static std::shared_ptr<piano::Song> sentSong;
  if(sentSong!=pianoRt.song){sentSong=pianoRt.song;sentLine=-1;}
  const int line=piano::lineAt(pianoRt.song->lyrics,pianoRt.pos);
  if(line<sentLine)sentLine=line;
  const ULONGLONG t=GetTickCount64();
  if(line>sentLine&&!target.empty()&&t-sentAt>=(ULONGLONG)(nv("Piano","Chat Interval",3)*1000)){
   auto text=pianoRt.song->lyrics[line].text();
   if(!text.empty()){enqueue("/api/desktop/chat",{{"target",target},{"type","public"},{"message",text.substr(0,200)}});sentAt=t;}
   sentLine=line;
  }
 }
}

// ---- drawing ---------------------------------------------------------------------
Color pianoHue(float h,int alpha){
 h=std::fmod(std::fmod(h,1.f)+1.f,1.f);const float s=.6f,v=1.f;const int i=int(h*6);const float f=h*6-i,p=v*(1-s),q=v*(1-f*s),t=v*(1-(1-f)*s);
 float r,g,b;switch(i%6){case 0:r=v;g=t;b=p;break;case 1:r=q;g=v;b=p;break;case 2:r=p;g=v;b=t;break;case 3:r=p;g=q;b=v;break;case 4:r=t;g=p;b=v;break;default:r=v;g=p;b=q;}
 return Color((BYTE)alpha,(BYTE)(r*255),(BYTE)(g*255),(BYTE)(b*255));
}
Color pianoNoteColor(int note,int channel,int alpha){
 const auto mode=sv("Piano","Note Colors","Single");
 if(mode=="Channel")return pianoHue(channel/16.f,alpha);
 if(mode=="Rainbow")return pianoHue((note%12)/12.f,alpha);
 if(mode=="Octave")return pianoHue(((note/12)%8)/8.f,alpha);
 return piano::black(note)?color(sv("Piano","Black Note","#8a72c8"),alpha):color(sv("Piano","Note","#b9a2ec"),alpha);
}
Color pianoMix(Color a,Color b,float t){t=std::clamp(t,0.f,1.f);return Color((BYTE)(a.GetA()+(b.GetA()-a.GetA())*t),(BYTE)(a.GetR()+(b.GetR()-a.GetR())*t),(BYTE)(a.GetG()+(b.GetG()-a.GetG())*t),(BYTE)(a.GetB()+(b.GetB()-a.GetB())*t));}
Color pianoAlpha(Color c,int a){return Color((BYTE)std::clamp(a,0,255),c.GetR(),c.GetG(),c.GetB());}

// One note bar: rounded body, brighter head at the key side, soft glow.
void pianoBar(Graphics& g,float x,float y0,float w,float y1,Color c,float glow,bool head){
 const float h=y1-y0;if(h<.5f||w<1)return;
 if(glow>0){SolidBrush gb(pianoAlpha(c,(int)(c.GetA()*.22f*glow)));const float pad=2.5f+3*glow;g.FillRectangle(&gb,x-pad,y0-pad*.5f,w+pad*2,h+pad);}
 LinearGradientBrush body(PointF(x,y0),PointF(x+w,y0),pianoMix(c,Color(c.GetA(),255,255,255),.18f),pianoMix(c,Color(c.GetA(),0,0,0),.12f));
 const float r=std::min(3.f,std::min(w,h)/2);
 if(r>=1){GraphicsPath p;p.AddArc(x,y0,r*2,r*2,180,90);p.AddArc(x+w-r*2,y0,r*2,r*2,270,90);p.AddArc(x+w-r*2,y1-r*2,r*2,r*2,0,90);p.AddArc(x,y1-r*2,r*2,r*2,90,90);p.CloseFigure();g.FillPath(&body,&p);}
 else g.FillRectangle(&body,x,y0,w,h);
 if(head&&h>3){SolidBrush hb(Color((BYTE)std::min(255,(int)(c.GetA()*.85f)),255,255,255));g.FillRectangle(&hb,x+1,y1-2.f,w-2,1.6f);}
}

void drawPianoLyrics(Graphics& g,float x,float y,float w,float yBottom){
 const auto source=sv("Piano","Lyrics","MIDI");if(source=="Off")return;
 const float size=(float)nv("Piano","Lyric Size",16);const Color on=color(sv("Piano","Lyric Color","#ffffff")),off=Color(150,on.GetR(),on.GetG(),on.GetB());
 const auto where=sv("Piano","Lyric Position","Top");
 const float ly=where=="Above Keys"?yBottom-size*2.9f:where=="Center"?(y+yBottom)/2-size:y;
 std::string line,nextLine,sung,rest;
 if(source=="MIDI"&&pianoRt.song&&!pianoRt.song->lyrics.empty()){
  auto& lines=pianoRt.song->lyrics;const int i=piano::lineAt(lines,pianoRt.pos);if(i<0)return;
  for(auto& part:lines[i].parts)(part.ms<=pianoRt.pos&&rest.empty()?sung:rest)+=part.text;
  if(i+1<(int)lines.size())nextLine=lines[i+1].text();
 }else if(source=="Text"){
  auto& lines=pianoTextLyrics();const int i=piano::lineAt(lines,pianoRt.pos);if(i<0)return;
  sung=lines[i].text;if(i+1<(int)lines.size())nextLine=lines[i+1].text;
 }else return;
 // readable on any note colour: a dark band behind the line
 SolidBrush band(Color(110,8,6,14));g.FillRectangle(&band,x,ly-2,w,size*2.55f);
 const float fs=size*(float)std::clamp(nv("ClickGUI","Font Size",12)/12,.75,1.5);
 Font font(L"Segoe UI",fs,FontStyleRegular,UnitPixel);RectF box1;auto ws=wide(sung);
 g.MeasureString(ws.c_str(),(INT)ws.size(),&font,PointF(0,0),&box1);
 const float sw=sung.empty()?0.f:std::min(w,box1.Width-fs*.2f);
 if(!sung.empty())txt(g,sung,x+6,ly,w-12,size*1.6f,on,size);
 if(!rest.empty()&&sw<w-8)txt(g,rest,x+6+sw,ly,w-12-sw,size*1.6f,off,size);
 if(!nextLine.empty())txt(g,nextLine,x+6,ly+size*1.45f,w-12,size*1.3f,off,size*.75f);
 (void)line;
}

// The keyboard without pressed keys, cached as a bitmap at device size.
void pianoKeyboardBase(Graphics& g,const std::vector<piano::Key>& keys,float left,float top,float width,float kbH){
 const Color white=color(sv("Piano","White Key","#f4f1fa")),blackC=color(sv("Piano","Black Key","#1b1824"));
 const float scale=(float)guiScale;const int W=(int)std::ceil(width*scale)+2,H=(int)std::ceil(kbH*scale)+2;
 const std::string key=std::to_string(W)+"x"+std::to_string(H)+"|"+sv("Piano","White Key","#f4f1fa")+sv("Piano","Black Key","#1b1824")+sv("Piano","Keys","61")+(bv("Piano","Labels",false)?"L":"");
 if(W<=2||H<=2||W>8192||H>2048)return;
 if(key!=pianoRt.keyCacheKey||!pianoRt.keyCache){
  delete pianoRt.keyCache;pianoRt.keyCache=new Bitmap(W,H,PixelFormat32bppPARGB);pianoRt.keyCacheKey=key;
  Graphics cg(pianoRt.keyCache);cg.Clear(Color(0,0,0,0));cg.SetSmoothingMode(SmoothingModeAntiAlias);cg.ScaleTransform(scale,scale);
  const float bh=kbH*.62f;
  for(auto& k:keys){if(k.black)continue;
   LinearGradientBrush b(PointF(0,0),PointF(0,kbH),pianoMix(white,Color(255,200,196,210),.25f),white);
   GraphicsPath p;const float x=k.x+.5f,w=k.w-1,r=std::min(3.f,w/3);
   p.AddLine(x,0.f,x+w,0.f);p.AddArc(x+w-r*2,kbH-r*2,r*2,r*2,0,90);p.AddArc(x,kbH-r*2,r*2,r*2,90,90);p.CloseFigure();cg.FillPath(&b,&p);
   SolidBrush shade(Color(40,0,0,0));cg.FillRectangle(&shade,x,kbH-3.f,w,3.f);
   if(bv("Piano","Labels",false)&&k.note%12==0&&k.w>=11){Font f(L"Segoe UI",std::min(9.f,k.w*.55f),FontStyleRegular,UnitPixel);SolidBrush tb(Color(170,70,64,86));auto ws=wide(piano::noteName(k.note));StringFormat sf;sf.SetAlignment(StringAlignmentCenter);cg.DrawString(ws.c_str(),(INT)ws.size(),&f,RectF(k.x,kbH-15,k.w,13),&sf,&tb);}
  }
  for(auto& k:keys){if(!k.black)continue;
   LinearGradientBrush b(PointF(0,0),PointF(0,bh),pianoMix(blackC,Color(255,90,84,104),.35f),blackC);
   const float r=std::min(2.5f,k.w/3);GraphicsPath p;p.AddLine(k.x,0.f,k.x+k.w,0.f);p.AddArc(k.x+k.w-r*2,bh-r*2,r*2,r*2,0,90);p.AddArc(k.x,bh-r*2,r*2,r*2,90,90);p.CloseFigure();cg.FillPath(&b,&p);
   SolidBrush hi(Color(60,255,255,255));cg.FillRectangle(&hi,k.x+k.w*.2f,bh-5.f,k.w*.6f,2.f);
  }
 }
 g.DrawImage(pianoRt.keyCache,RectF(left,top,W/scale,H/scale),0,0,(REAL)W,(REAL)H,UnitPixel);
}

void drawPiano(Graphics& g,Panel& p){
 const double t0=pianoNowMs();
 const float top=p.y+30,left=p.x+6,width=p.w-12,height=p.h-36;if(width<60||height<60)return;
 // header: buttons on the right, a short status on the left; "?" toggles the key help
 const float bw=std::min(64.f,(width-190)/4);
 float bx=p.x+p.w-6;
 if(bw>=36){
  bx-=bw;inlineButton(g,"Text",bx,p.y+4,bw,"piano","text-load");
  bx-=bw+4;inlineButton(g,"MIDI",bx,p.y+4,bw,"piano","open");
  bx-=bw+4;inlineButton(g,"Stop",bx,p.y+4,bw,"piano","stop");
  bx-=bw+4;inlineButton(g,pianoStepMode()?"Step":pianoRt.playing?"Pause":"Play",bx,p.y+4,bw,"piano","play");
 }
 bx-=26;inlineButton(g,"?",bx,p.y+4,22,"piano","help");
 auto [first,last]=piano::range(std::atoi(sv("Piano","Keys","61").c_str()));
 const float kbH=height*std::clamp((float)nv("Piano","Keyboard Height",32),15.f,60.f)/100.f;
 const float kbTop=top+height-kbH;
 const float laneLen=(kbTop-top)*std::clamp((float)nv("Piano","Lane Length",100),30.f,100.f)/100.f;
 const float laneTop=kbTop-laneLen;
 auto keys=piano::layout(first,last,width);
 std::map<int,const piano::Key*> byNote;for(auto& k:keys)byNote[k.note]=&k;
 const double fall=std::max(.3,nv("Piano","Fall Time",2.5))*1000;
 const double pxPerMs=laneLen/fall;
 const double minMs=std::clamp(nv("Piano","Min Note",90),20.0,500.0);
 const float glowOn=bv("Piano","Glow",true)?(float)nv("Piano","Glow Strength",60)/100.f:0.f;
 const float noteW=std::clamp((float)nv("Piano","Note Width",86),40.f,100.f)/100.f;
 const Color active=color(sv("Piano","Active","#7ee0c8"));
 const double now=pianoNowMs();
 bool sounding[128]={};if(auto e=pianoEngine())for(int n=0;n<128;++n)sounding[n]=e->sounding[n]>0;

 // lane background: soft vertical fade and lines on every C
 {LinearGradientBrush bg(PointF(0,laneTop),PointF(0,kbTop),color(sv("Piano","Lane Top","#0d0b16"),(int)(nv("Piano","Lane Opacity",55)*2.55)),color(sv("Piano","Lane Bottom","#241d3a"),(int)(nv("Piano","Lane Opacity",55)*2.55)));g.FillRectangle(&bg,left,laneTop,width,laneLen);}
 auto saved=g.Save();g.SetClip(RectF(left,laneTop,width,laneLen));
 if(bv("Piano","Lane Lines",true))for(auto& k:keys)if(!k.black&&(k.note%12==0||k.note%12==5)){SolidBrush lb(Color(k.note%12==0?30:14,255,255,255));g.FillRectangle(&lb,left+k.x,laneTop,1.f,laneLen);}
 auto drawNote=[&](int note,float y0,float y1,Color c,bool atKey){
  auto k=byNote.find(note);if(k==byNote.end())return;
  const float kw=k->second->w,w=std::max(2.f,kw*noteW),x=left+k->second->x+(kw-w)/2;
  pianoBar(g,x,y0,w,y1,c,glowOn,atKey);
 };
 // falling preview of upcoming notes (auto play) or of the next steps (step play)
 const bool falling=sv("Piano","Direction","Rising")=="Falling";
 if(pianoRt.song&&(falling||pianoStepMode())){
  auto& notes=pianoRt.song->notes;const int tr=pianoTranspose();
  const double at=pianoStepMode()?pianoRt.steps.positionMs():pianoRt.pos;
  auto it=std::lower_bound(notes.begin(),notes.end(),at-pianoRt.song->maxNoteMs,[](const piano::Note& n,double t){return n.start<t;});
  for(;it!=notes.end()&&it->start<=at+fall;++it){
   if(it->channel==9&&!bv("Piano","Drums",false))continue;
   if(pianoStepMode()&&it->start<at-1)continue;
   piano::Bar b;if(!piano::fallingBar(it->start,it->end,at,pxPerMs,minMs,laneLen,b))continue;
   drawNote(it->note+tr,kbTop-b.top,kbTop-b.bottom,pianoNoteColor(it->note+tr,it->channel,pianoStepMode()?150:230),!pianoStepMode());
  }
 }
 // rising bars: sequenced notes follow the audio clock; played notes use their own times
 if(pianoRt.song&&!falling&&!pianoStepMode()){
  auto& notes=pianoRt.song->notes;const int tr=pianoTranspose();
  const double maxRise=fall*1.1+pianoRt.song->maxNoteMs;
  auto it=std::lower_bound(notes.begin(),notes.end(),pianoRt.pos-maxRise,[](const piano::Note& n,double t){return n.start<t;});
  for(;it!=notes.end()&&it->start<=pianoRt.pos;++it){
   if(it->channel==9&&!bv("Piano","Drums",false))continue;
   const double end=it->end>pianoRt.pos?-1:it->end;
   piano::Bar b;if(!piano::risingBar(it->start,end,pianoRt.pos,pxPerMs,minMs,laneLen,b))continue;
   drawNote(it->note+tr,kbTop-b.top,kbTop-b.bottom,pianoNoteColor(it->note+tr,it->channel,235),end<0);
  }
 }
 for(auto& t:pianoRt.trails){
  piano::Bar b;if(!piano::risingBar(t.start,t.end,now,pxPerMs,minMs,laneLen,b))continue;
  drawNote(t.note,kbTop-b.top,kbTop-b.bottom,pianoMix(active,pianoNoteColor(t.note,0,230),.25f),t.end<0);
 }
 // key light: a beam above every sounding key
 if(bv("Piano","Key Beam",true)&&glowOn>0)for(auto& k:keys){
  const float v=pianoRt.glow[k.note];if(v<=0)continue;
  const Color base=pianoRt.manualHeld[k.note]?active:pianoNoteColor(k.note,0,255);
  const float h=std::min(laneLen,(float)(28+60*glowOn));
  LinearGradientBrush beam(PointF(0,kbTop),PointF(0,kbTop-h),pianoAlpha(base,(int)(150*v*glowOn)),pianoAlpha(base,0));
  g.FillRectangle(&beam,left+k.x-k.w*.15f,kbTop-h,k.w*1.3f,h);
 }
 // sparks
 for(auto& s:pianoRt.sparks.list){
  auto k=byNote.find(s.note);if(k==byNote.end())continue;
  const float life=1-s.age/s.life;const float x=left+k->second->x+k->second->w*(.5f+s.dx),y=kbTop-s.y;
  const Color c=pianoRt.manualHeld[s.note]?active:pianoNoteColor(s.note,0,255);
  SolidBrush sb(pianoAlpha(pianoMix(c,Color(255,255,255,255),.45f),(int)(220*life)));const float r=1.2f+1.4f*life;g.FillEllipse(&sb,x-r,y-r,r*2,r*2);
 }
 g.Restore(saved);
 // hit line
 {LinearGradientBrush hl(PointF(left,0),PointF(left+width,0),pianoAlpha(color(sv("Piano","Note","#b9a2ec")),40),pianoAlpha(active,40));g.FillRectangle(&hl,left,kbTop-2.f,width,2.f);}
 drawPianoLyrics(g,left,laneTop+4,width,kbTop);

 // keyboard: cached base, then pressed keys on top
 pianoKeyboardBase(g,keys,left,kbTop,width,kbH);
 const float blackH=kbH*.62f;
 const piano::Step* next=pianoStepMode()?pianoRt.steps.upcoming():nullptr;
 auto isNext=[&](int n){return next&&std::find(next->notes.begin(),next->notes.end(),n)!=next->notes.end();};
 const Color nextC=color(sv("Piano","Next Key","#ffd479"));
 for(auto& k:keys){if(k.black)continue;
  const bool manual=pianoRt.manualHeld[k.note]>0,down=manual||sounding[k.note];
  if(down){const Color c=manual?active:pianoNoteColor(k.note,0,255);
   LinearGradientBrush b(PointF(0,kbTop),PointF(0,kbTop+kbH),pianoMix(c,Color(255,255,255,255),.15f),pianoMix(c,Color(255,0,0,0),.15f));
   g.FillRectangle(&b,left+k.x+1,kbTop+1,k.w-2,kbH-2);}
  if(isNext(k.note)){SolidBrush nb(pianoAlpha(nextC,230));g.FillEllipse(&nb,left+k.x+k.w/2-3,kbTop+kbH-11,6.f,6.f);}
  hit(left+k.x,kbTop,k.w,kbH,"piano-key","Piano","",k.note);
 }
 for(auto& k:keys){if(!k.black)continue;
  const bool manual=pianoRt.manualHeld[k.note]>0,down=manual||sounding[k.note];
  if(down){const Color c=manual?active:pianoNoteColor(k.note,0,255);box(g,left+k.x+.5f,kbTop,k.w-1,blackH-1,pianoMix(c,Color(255,0,0,0),.2f),2);}
  if(isNext(k.note)){SolidBrush nb(pianoAlpha(nextC,230));g.FillEllipse(&nb,left+k.x+k.w/2-2.5f,kbTop+blackH-9,5.f,5.f);}
  hit(left+k.x,kbTop,k.w,blackH,"piano-key","Piano","",k.note);
 }
 // header text: position / song / step / errors, or the short key help
 std::string info;
 const bool english=sv("ClickGUI","Language")=="English";
 if(pianoRt.help){
  info=english?"Mouse/keys Z-M, Q-I: play  •  step keys "+pianoKeyName(pianoStepKey(1))+" "+pianoKeyName(pianoStepKey(2))+": next step  •  Text: paste a sheet in Piano settings"
              :"マウス/Z〜M・Q〜I: 演奏  •  "+pianoKeyName(pianoStepKey(1))+" "+pianoKeyName(pianoStepKey(2))+": 次の段  •  テキスト: Piano設定に貼り付け";
 }else{
  if(pianoRt.song){char buf[64];
   if(pianoStepMode())snprintf(buf,sizeof buf,"Step %d / %d",(int)pianoRt.steps.next,(int)pianoRt.steps.steps.size());
   else snprintf(buf,sizeof buf,"%d:%02d / %d:%02d",int(pianoRt.pos/60000),int(pianoRt.pos/1000)%60,int(pianoRt.song->lengthMs/60000),int(pianoRt.song->lengthMs/1000)%60);
   info=buf;}
  if(!pianoRt.status.empty())info+=(info.empty()?"":"   ")+pianoRt.status;
  if(bv("Piano","Show Stats",false)){char b[220];auto e=pianoEngine();snprintf(b,sizeof b,"   %s  %.0f fps  draw %.1f ms  voices %d/%d  out-of-range %d  buf %.0f+%.0f ms  underruns %d",pianoRt.audio.source.c_str(),pianoRt.fps,pianoRt.drawMs,e?e->stats.voices.load():0,e?e->stats.polyphony.load():0,e?(int)e->stats.outOfRange.load():0,pianoRt.audio.bufferMs.load(),pianoRt.audio.streamMs.load(),pianoRt.audio.underruns.load());info+=b;}
 }
 if(!info.empty())txt(g,info,p.x+58,p.y+7,std::max(40.f,bx-p.x-62),18,theme("Off Text"),9);
 // measurements
 const double t1=pianoNowMs();const double ms=t1-t0;pianoRt.drawMs=pianoRt.drawMs*.9+ms*.1;pianoRt.drawMax=std::max(pianoRt.drawMax*.995,ms);
 ++pianoRt.frames;if(t1-pianoRt.fpsAt>=1000){pianoRt.fps=pianoRt.frames*1000.0/(t1-pianoRt.fpsAt);pianoRt.frames=0;pianoRt.fpsAt=t1;}
}

// Piano part of the settings panel: buttons, text errors, format help.
float pianoSettingsButtons(Graphics& g,float x,float y,float w){
 const float half=(w-4)/2;
 inlineButton(g,"Open MIDI",x,y,half,"piano","open");inlineButton(g,pianoRt.playing?"Pause":"Play",x+half+4,y,half,"piano","play");y+=28;
 inlineButton(g,"Stop",x,y,half,"piano","stop");inlineButton(g,"Load Text",x+half+4,y,half,"piano","text-load");y+=28;
 inlineButton(g,"Open .txt",x,y,half,"piano","text-open");inlineButton(g,"Save .txt",x+half+4,y,half,"piano","text-save");y+=28;
 inlineButton(g,pianoRt.capture==1?"Press a key…":"Step Key 1: "+pianoKeyName(pianoStepKey(1)),x,y,half,"piano","capture1");
 inlineButton(g,pianoRt.capture==2?"Press a key…":"Step Key 2: "+pianoKeyName(pianoStepKey(2)),x+half+4,y,half,"piano","capture2");y+=28;
 inlineButton(g,pianoRt.formatHelp?"Hide text format":"Text format help",x,y,w,"piano","format-help");y+=28;
 const bool english=sv("ClickGUI","Language")=="English";
 if(pianoRt.textParsed&&!pianoRt.text.errors.empty()){
  for(size_t i=0;i<pianoRt.text.errors.size()&&i<3;++i){txt(g,piano::describe(pianoRt.text.errors[i],english),x,y,w,30,Color(255,236,150,156),9);y+=30;}
 }
 if(pianoRt.formatHelp){
  const char* help=english?
   "Notes: C4 D#4 Eb4 · C4:2 (beats) · [C4 E4 G4] chord · R rest · _ hold · tempo 120 · len 1/2 · // comment\nVirtual Piano: 1-0 q-p a-l z-m white keys (t = C4), !@$%^*( QWETYIOPSDGHJLZCVB black keys, [tuo] chord, space = pause, | or - = 2 pauses"
  :"Notes形式: C4 D#4 Eb4 · C4:2(拍) · [C4 E4 G4]和音 · R休符 · _前の音を伸ばす · tempo 120 · len 1/2 · //コメント\nVirtual Piano形式: 1-0 q-p a-l z-m=白鍵(t=C4) · !@$%^*( QWETYIOPSDGHJLZCVB=黒鍵 · [tuo]和音 · 空白=休み · |か-=休み2つ";
  txt(g,help,x,y,w,96,theme("Off Text"),8.5f);y+=98;
 }
 return y;
}
float pianoSettingsButtonsHeight(){
 float h=28*5;
 if(pianoRt.textParsed)h+=30*std::min<size_t>(3,pianoRt.text.errors.size());
 if(pianoRt.formatHelp)h+=98;
 return h;
}
void pianoInvoke(const std::string& action){
 if(action=="open"){wchar_t f[32768]={};OPENFILENAMEW o{};o.lStructSize=sizeof(o);o.hwndOwner=hwnd;o.lpstrFile=f;o.nMaxFile=32768;o.lpstrFilter=L"MIDI files\0*.mid;*.midi;*.kar\0";o.Flags=OFN_FILEMUSTEXIST;if(GetOpenFileNameW(&o)){pianoAudioSync();pianoLoad(f);if(pianoSource()!="MIDI")change("Piano","Mode","MIDI");}}
 else if(action=="play"){if(pianoRt.playing)pianoStop(false);else pianoPlay();}
 else if(action=="stop")pianoStop(true);
 else if(action=="text-load"){pianoAudioSync();if(pianoSource()!="Text")change("Piano","Mode","Text");pianoLoadText();}
 else if(action=="text-open")pianoOpenText();
 else if(action=="text-save")pianoSaveText();
 else if(action=="capture1")pianoRt.capture=pianoRt.capture==1?0:1;
 else if(action=="capture2")pianoRt.capture=pianoRt.capture==2?0:2;
 else if(action=="format-help")pianoRt.formatHelp=!pianoRt.formatHelp;
 else if(action=="help")pianoRt.help=!pianoRt.help;
}
// For the Debug export (client section).
J pianoStats(){
 J j={{"enabled",localOn["Piano"]},{"mode",pianoSource()},{"play",sv("Piano","Play","Auto")},{"sourceWanted",sv("Piano","Sound Source","Built-in")},
      {"source",pianoRt.audio.source},{"error",pianoRt.audio.error},{"rate",pianoRt.audio.rate.load()},{"bufferMs",pianoRt.audio.bufferMs.load()},
      {"streamLatencyMs",pianoRt.audio.streamMs.load()},{"underruns",pianoRt.audio.underruns.load()},{"inputDelayMs",pianoRt.inputMs},
      {"drawMs",std::round(pianoRt.drawMs*100)/100},{"drawMaxMs",std::round(pianoRt.drawMax*100)/100},{"fps",std::round(pianoRt.fps*10)/10},
      {"song",pianoRt.songKind},{"notes",pianoRt.song?(int)pianoRt.song->notes.size():0},{"steps",(int)pianoRt.steps.steps.size()},{"status",pianoRt.status}};
 if(auto e=pianoEngine()){auto& s=e->stats;j["engine"]={{"voices",s.voices.load()},{"peakVoices",s.peakVoices.load()},{"polyphony",s.polyphony.load()},{"notesOn",s.notesOn.load()},{"stolen",s.stolen.load()},{"outOfRange",s.outOfRange.load()},{"queueUs",s.lastQueueUs.load()},{"maxQueueUs",s.maxQueueUs.load()},{"load",std::round(s.load.load()*1000)/1000}};}
 j["units"]="queueUs = key/command to audio thread; total key-to-sound ≈ inputDelayMs + queueUs/1000 + bufferMs + streamLatencyMs (device output beyond the driver's report is not measured)";
 return j;
}
