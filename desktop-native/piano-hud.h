#pragma once
// v0.3.45 Piano HUD (VisualKey-style): keyboard with falling notes, manual
// play (mouse, computer keys, MIDI input device), MIDI file playback with
// lyrics (MIDI lyric events or "text, 3s" lines), customisable size, range,
// colours and glow. Included by main.cpp after its drawing helpers.
#include "piano-core.h"
#include <mmsystem.h>

struct PianoRuntime {
 piano::Song song; std::wstring loaded; bool hasSong=false;
 bool playing=false; double pos=0; ULONGLONG last=0; size_t next=0;
 std::array<int,128> held{};            // sources holding each key (playback, mouse, keyboard, MIDI in)
 std::array<int,128> heldChannel{};
 std::array<float,128> glow{};
 std::array<ULONGLONG,128> manualStart{};
 struct Trail { int note; double start,end; };
 std::vector<Trail> trails;              // manually played notes, rising
 double clock=0;                         // time base for trails
 HMIDIOUT out=nullptr; int program=-1; HMIDIIN in=nullptr;
 std::mutex inMutex; std::vector<std::array<int,3>> inQueue;
 int mouseNote=-1; std::set<int> keyNotes;
 std::vector<piano::TimedLine> textLyrics; std::string textLyricsSource;
 std::string status;
} pianoRt;

int pianoTranspose(){return (int)std::lround(nv("Piano","Transpose",0));}
void pianoSound(int status,int a,int b){
 if(!bv("Piano","Sound",true))return;
 if(!pianoRt.out&&midiOutOpen(&pianoRt.out,MIDI_MAPPER,0,0,CALLBACK_NULL)!=MMSYSERR_NOERROR){pianoRt.out=nullptr;pianoRt.status="MIDI output unavailable";return;}
 const int program=(int)std::lround(nv("Piano","Instrument",0));
 if(program!=pianoRt.program){for(int ch=0;ch<16;++ch)if(ch!=9)midiOutShortMsg(pianoRt.out,0xC0|ch|(program<<8));pianoRt.program=program;}
 midiOutShortMsg(pianoRt.out,DWORD(status|(a<<8)|(b<<16)));
}
void pianoAllOff(){
 for(int n=0;n<128;++n){pianoRt.held[n]=0;}
 if(pianoRt.out)for(int ch=0;ch<16;++ch){midiOutShortMsg(pianoRt.out,0xB0|ch|(123<<8));midiOutShortMsg(pianoRt.out,0xB0|ch|(120<<8));}
 pianoRt.mouseNote=-1;pianoRt.keyNotes.clear();
}
void pianoPress(int note,int vel,int channel,bool manual){
 if(note<0||note>127)return;
 if(pianoRt.held[note]++==0)pianoRt.heldChannel[note]=channel;
 pianoRt.glow[note]=1.f;
 const int volume=(int)std::lround(nv("Piano","Volume",100));
 pianoSound(0x90|(channel&15),note,std::clamp(vel*volume/127,1,127));
 if(manual){pianoRt.manualStart[note]=GetTickCount64();pianoRt.trails.push_back({note,pianoRt.clock,-1});if(pianoRt.trails.size()>400)pianoRt.trails.erase(pianoRt.trails.begin());}
}
void pianoRelease(int note,int channel,bool manual){
 if(note<0||note>127||pianoRt.held[note]==0)return;
 if(--pianoRt.held[note]==0)pianoSound(0x80|(channel&15),note,0);
 if(manual)for(auto it=pianoRt.trails.rbegin();it!=pianoRt.trails.rend();++it)if(it->note==note&&it->end<0){it->end=pianoRt.clock;break;}
}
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
void pianoLoad(const std::wstring& path){
 std::error_code ec;auto size=fs::file_size(path,ec);
 if(ec||size==0)throw std::runtime_error("MIDI file cannot be read");
 if(size>8*1024*1024)throw std::runtime_error("MIDI file is larger than 8 MB");
 std::ifstream f{fs::path(path),std::ios::binary};std::vector<uint8_t> data((std::istreambuf_iterator<char>(f)),{});
 auto song=piano::parseMidi(data);
 pianoAllOff();pianoRt.song=std::move(song);pianoRt.hasSong=true;pianoRt.loaded=path;pianoRt.pos=0;pianoRt.next=0;pianoRt.playing=false;
 values["Piano"]["MIDI File"]=utf(path);persist();
 pianoRt.status=(pianoRt.song.title.empty()?utf(fs::path(path).filename().wstring()):pianoRt.song.title)+"  •  "+std::to_string(pianoRt.song.notes.size())+" notes";
 toast("Piano: "+pianoRt.status);
}
void pianoEnsureLoaded(){
 auto path=wide(sv("Piano","MIDI File"));
 if(!path.empty()&&path!=pianoRt.loaded)pianoLoad(path);
}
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
void pianoPlay(){
 if(sv("Piano","Mode","MIDI")=="MIDI"){pianoEnsureLoaded();if(!pianoRt.hasSong)throw std::runtime_error("Choose a MIDI file first (Open MIDI or drop a .mid file)");}
 if(pianoRt.hasSong&&pianoRt.pos>=pianoRt.song.lengthMs){pianoRt.pos=0;pianoRt.next=0;}
 pianoRt.playing=true;pianoRt.last=GetTickCount64();
}
void pianoStop(bool rewind){
 pianoRt.playing=false;pianoAllOff();
 if(rewind){pianoRt.pos=0;pianoRt.next=0;}
}
bool pianoAnimating(){
 if(!localOn["Piano"])return false;
 if(pianoRt.playing||!pianoRt.trails.empty())return true;
 for(int n=0;n<128;++n)if(pianoRt.held[n]||pianoRt.glow[n]>0)return true;
 return false;
}
void pianoTick(){
 const ULONGLONG now=GetTickCount64();static ULONGLONG lastTick=now;const double dt=std::min(250.0,double(now-lastTick));lastTick=now;
 pianoSyncInput();
 pianoRt.clock+=dt;
 {std::vector<std::array<int,3>> q;{std::lock_guard<std::mutex> l(pianoRt.inMutex);q.swap(pianoRt.inQueue);}
  for(auto& e:q){if((e[0]&0xf0)==0x90&&e[2]>0)pianoPress(e[1],e[2],e[0]&15,true);else pianoRelease(e[1],e[0]&15,true);}}
 const float decay=float(dt/std::max(60.0,nv("Piano","Glow Fade",350)));
 for(int n=0;n<128;++n)if(!pianoRt.held[n]&&pianoRt.glow[n]>0)pianoRt.glow[n]=std::max(0.f,pianoRt.glow[n]-decay);
 const double fall=nv("Piano","Fall Time",2.5)*1000;
 pianoRt.trails.erase(std::remove_if(pianoRt.trails.begin(),pianoRt.trails.end(),[&](const PianoRuntime::Trail& t){return t.end>=0&&pianoRt.clock-t.end>fall*1.2;}),pianoRt.trails.end());
 if(!pianoRt.playing||!localOn["Piano"]){if(pianoRt.playing)pianoStop(false);return;}
 pianoRt.pos+=dt*nv("Piano","Tempo",100)/100.0;
 if(!pianoRt.hasSong)return;
 const int tr=pianoTranspose();
 auto& ev=pianoRt.song.events;
 while(pianoRt.next<ev.size()&&ev[pianoRt.next].ms<=pianoRt.pos){
  auto& e=ev[pianoRt.next++];
  if(e.kind==2){if(!bv("Piano","Fixed Instrument",true))pianoSound(0xC0|e.channel,e.a,0);continue;}
  if(e.channel==9&&!bv("Piano","Drums",false))continue;
  const int note=e.a+tr;
  if(e.kind==0)pianoPress(note,e.b,e.channel,false);else pianoRelease(note,e.channel,false);
 }
 // Chat Lyrics: each new MIDI lyric line is sent to the selected Bot's
 // public chat through the normal chat queue (at most one per Chat Interval).
 if(bv("Piano","Chat Lyrics",false)&&sv("Piano","Lyrics","MIDI")=="MIDI"&&!pianoRt.song.lyrics.empty()){
  static int sentLine=-1;static ULONGLONG sentAt=0;static std::wstring sentSong;
  if(sentSong!=pianoRt.loaded){sentSong=pianoRt.loaded;sentLine=-1;}
  const int line=piano::lineAt(pianoRt.song.lyrics,pianoRt.pos);
  if(line<sentLine)sentLine=line;
  if(line>sentLine&&!target.empty()&&now-sentAt>=(ULONGLONG)(nv("Piano","Chat Interval",3)*1000)){
   auto text=pianoRt.song.lyrics[line].text();
   if(!text.empty()){enqueue("/api/desktop/chat",{{"target",target},{"type","public"},{"message",text.substr(0,200)}});sentAt=now;}
   sentLine=line;
  }
 }
 if(pianoRt.pos>pianoRt.song.lengthMs+300){
  pianoAllOff();pianoRt.next=0;
  if(bv("Piano","Loop",false))pianoRt.pos=0;else{pianoRt.playing=false;pianoRt.pos=pianoRt.song.lengthMs;}
 }
}
// Computer keys (when Keyboard Input is on). Returns true when consumed.
bool pianoKey(int vk,bool down){
 if(!localOn["Piano"]||!bv("Piano","Keyboard Input",false))return false;
 const int base=12*((int)std::lround(nv("Piano","Base Octave",4))+1);
 const int note=piano::computerKey(vk,base);if(note<0)return false;
 if(down){if(pianoRt.keyNotes.insert(note).second)pianoPress(note,100,0,true);}
 else if(pianoRt.keyNotes.erase(note))pianoRelease(note,0,true);
 return true;
}
void pianoMouseDown(int note){if(pianoRt.mouseNote>=0)pianoRelease(pianoRt.mouseNote,0,true);pianoRt.mouseNote=note;pianoPress(note,100,0,true);}
void pianoMouseUp(){if(pianoRt.mouseNote>=0){pianoRelease(pianoRt.mouseNote,0,true);pianoRt.mouseNote=-1;}}

Color pianoHue(float h,int alpha){
 h=std::fmod(std::fmod(h,1.f)+1.f,1.f);const float s=.65f,v=1.f;const int i=int(h*6);const float f=h*6-i,p=v*(1-s),q=v*(1-f*s),t=v*(1-(1-f)*s);
 float r,g,b;switch(i%6){case 0:r=v;g=t;b=p;break;case 1:r=q;g=v;b=p;break;case 2:r=p;g=v;b=t;break;case 3:r=p;g=q;b=v;break;case 4:r=t;g=p;b=v;break;default:r=v;g=p;b=q;}
 return Color((BYTE)alpha,(BYTE)(r*255),(BYTE)(g*255),(BYTE)(b*255));
}
Color pianoNoteColor(int note,int channel,int alpha){
 const auto mode=sv("Piano","Note Colors","Single");
 if(mode=="Channel")return pianoHue(channel/16.f,alpha);
 if(mode=="Rainbow")return pianoHue((note%12)/12.f,alpha);
 return color(sv("Piano","Note","#ad94d9"),alpha);
}
void pianoGlowRect(Graphics& g,float x,float y,float w,float h,Color c,float strength){
 if(strength<=0)return;
 for(int i=3;i>=1;--i){const float pad=i*2.5f*strength;box(g,x-pad,y-pad,w+pad*2,h+pad*2,Color((BYTE)std::clamp(int(c.GetA()*.16f*strength),0,255),c.GetR(),c.GetG(),c.GetB()),3+pad);}
}
void drawPianoLyrics(Graphics& g,float x,float y,float w){
 const auto source=sv("Piano","Lyrics","MIDI");if(source=="Off")return;
 const float size=(float)nv("Piano","Lyric Size",16);const Color on=color(sv("Piano","Lyric Color","#ffffff")),off=Color(150,on.GetR(),on.GetG(),on.GetB());
 if(source=="MIDI"&&pianoRt.hasSong&&!pianoRt.song.lyrics.empty()){
  auto& lines=pianoRt.song.lyrics;const int i=piano::lineAt(lines,pianoRt.pos);if(i<0)return;
  std::string sung,rest;for(auto& part:lines[i].parts)(part.ms<=pianoRt.pos&&rest.empty()?sung:rest)+=part.text;
  // sung syllables in the lyric colour, the rest of the line dimmed
  const float fs=size*(float)std::clamp(nv("ClickGUI","Font Size",12)/12,.75,1.5);
  Font font(L"Segoe UI",fs,FontStyleRegular,UnitPixel);RectF box1;auto ws=wide(sung);
  g.MeasureString(ws.c_str(),(INT)ws.size(),&font,PointF(0,0),&box1);
  const float sw=sung.empty()?0.f:std::min(w,box1.Width-fs*.2f);
  if(!sung.empty())txt(g,sung,x,y,w,size*1.6f,on,size);
  if(!rest.empty()&&sw<w-8)txt(g,rest,x+sw,y,w-sw,size*1.6f,off,size);
  if(i+1<(int)lines.size())txt(g,lines[i+1].text(),x,y+size*1.5f,w,size*1.3f,off,size*.75f);
 }else if(source=="Text"){
  auto& lines=pianoTextLyrics();const int i=piano::lineAt(lines,pianoRt.pos);if(i<0)return;
  txt(g,lines[i].text,x,y,w,size*1.6f,on,size);
  if(i+1<(int)lines.size())txt(g,lines[i+1].text,x,y+size*1.5f,w,size*1.3f,off,size*.75f);
 }
}
void drawPiano(Graphics& g,Panel& p){
 const float top=p.y+28,left=p.x+6,width=p.w-12,height=p.h-34;if(width<60||height<60)return;
 // header buttons
 const float bw=std::min(74.f,(width-150)/3);
 if(bw>=40){
  inlineButton(g,pianoRt.playing?"Pause":"Play",p.x+p.w-6-bw*3-8,p.y+4,bw,"piano","play");
  inlineButton(g,"Stop",p.x+p.w-6-bw*2-4,p.y+4,bw,"piano","stop");
  inlineButton(g,"MIDI",p.x+p.w-6-bw,p.y+4,bw,"piano","open");
 }
 auto [first,last]=piano::range(std::atoi(sv("Piano","Keys","61").c_str()));   // never throws inside paint
 const float kbH=height*std::clamp((float)nv("Piano","Keyboard Height",32),15.f,60.f)/100.f;
 const float kbTop=top+height-kbH,rollTop=top,rollH=kbTop-rollTop;
 auto keys=piano::layout(first,last,width);
 const double fall=std::max(.3,nv("Piano","Fall Time",2.5))*1000;
 const float glowOn=bv("Piano","Glow",true)?(float)nv("Piano","Glow Strength",60)/100.f:0.f;
 std::map<int,const piano::Key*> byNote;for(auto& k:keys)byNote[k.note]=&k;
 auto saved=g.Save();g.SetClip(RectF(left,rollTop,width,rollH));
 // lane guides on C keys
 for(auto& k:keys)if(!k.black&&k.note%12==0)box(g,left+k.x,rollTop,1,rollH,Color(28,255,255,255),0);
 // falling notes from the MIDI file: a note reaches the keyboard at its start time
 if(pianoRt.hasSong){
  auto& notes=pianoRt.song.notes;const int tr=pianoTranspose();
  auto it=std::lower_bound(notes.begin(),notes.end(),pianoRt.pos-pianoRt.song.maxNoteMs,[](const piano::Note& n,double t){return n.start<t;});
  for(;it!=notes.end()&&it->start<=pianoRt.pos+fall;++it){
   if(it->end<pianoRt.pos)continue;if(it->channel==9&&!bv("Piano","Drums",false))continue;
   auto k=byNote.find(it->note+tr);if(k==byNote.end())continue;
   const float yb=kbTop-float((it->start-pianoRt.pos)/fall)*rollH,yt=kbTop-float((it->end-pianoRt.pos)/fall)*rollH;
   const float y0=std::max(rollTop,yt),y1=std::min(kbTop,yb);if(y1-y0<1)continue;
   const auto c=pianoNoteColor(it->note,it->channel,235);const float x=left+k->second->x+1,w=k->second->w-2;
   if(glowOn>0&&it->start<=pianoRt.pos)pianoGlowRect(g,x,y0,w,y1-y0,c,glowOn);
   box(g,x,y0,w,y1-y0,c,2);
  }
 }
 // notes played by hand rise from the keyboard
 for(auto& t:pianoRt.trails){
  auto k=byNote.find(t.note);if(k==byNote.end())continue;
  const double end=t.end<0?pianoRt.clock:t.end;
  const float y1=kbTop-float((pianoRt.clock-end)/fall)*rollH,y0=kbTop-float((pianoRt.clock-t.start)/fall)*rollH;
  const float a=std::max(rollTop,y0),b=std::min(kbTop,y1);if(b-a<1)continue;
  const auto c=color(sv("Piano","Active","#7ee0c8"),220);
  box(g,left+k->second->x+1,a,k->second->w-2,b-a,c,2);
 }
 g.Restore(saved);
 drawPianoLyrics(g,left,rollTop+4,width);
 // keyboard
 const Color white=color(sv("Piano","White Key","#f2eff7")),blackC=color(sv("Piano","Black Key","#1d1a24")),active=color(sv("Piano","Active","#7ee0c8"));
 const float blackH=kbH*.62f;
 for(auto& k:keys){if(k.black)continue;const bool down=pianoRt.held[k.note]>0;
  const Color c=down?(pianoRt.mouseNote==k.note||pianoRt.keyNotes.count(k.note)?active:pianoNoteColor(k.note,pianoRt.heldChannel[k.note],255)):white;
  box(g,left+k.x+.5f,kbTop,k.w-1,kbH,c,2);
  if(bv("Piano","Labels",false)&&k.note%12==0&&k.w>=12)txt(g,piano::noteName(k.note),left+k.x,kbTop+kbH-16,k.w,14,Color(200,60,60,70),std::min(9.f,k.w*.6f));
  hit(left+k.x,kbTop,k.w,kbH,"piano-key","Piano","",k.note);}
 for(auto& k:keys){if(!k.black)continue;const bool down=pianoRt.held[k.note]>0;
  const Color c=down?(pianoRt.mouseNote==k.note||pianoRt.keyNotes.count(k.note)?active:pianoNoteColor(k.note,pianoRt.heldChannel[k.note],255)):blackC;
  box(g,left+k.x,kbTop,k.w,blackH,c,2);hit(left+k.x,kbTop,k.w,blackH,"piano-key","Piano","",k.note);}
 // key glow (lingers after release for Glow Fade ms)
 if(glowOn>0)for(auto& k:keys){const float v=pianoRt.glow[k.note];if(v<=0)continue;
  const Color base=pianoRt.held[k.note]&&(pianoRt.mouseNote==k.note||pianoRt.keyNotes.count(k.note))?active:pianoNoteColor(k.note,pianoRt.heldChannel[k.note],255);
  const float h=std::min(rollH,36.f*glowOn+8);
  LinearGradientBrush brush(PointF(0,kbTop),PointF(0,kbTop-h),Color((BYTE)std::clamp(int(200*v*glowOn),0,255),base.GetR(),base.GetG(),base.GetB()),Color(0,base.GetR(),base.GetG(),base.GetB()));
  g.FillRectangle(&brush,left+k.x-k.w*.25f,kbTop-h,k.w*1.5f,h);}
 // status line (position / file / errors)
 std::string info=pianoRt.status;
 if(pianoRt.hasSong){char buf[64];snprintf(buf,sizeof buf,"%d:%02d / %d:%02d",int(pianoRt.pos/60000),int(pianoRt.pos/1000)%60,int(pianoRt.song.lengthMs/60000),int(pianoRt.song.lengthMs/1000)%60);info=std::string(buf)+(info.empty()?"":"   "+info);}
 if(!info.empty())txt(g,info,p.x+70,p.y+6,std::max(40.f,p.w-80-(bw>=40?bw*3+16:0)),18,theme("Off Text"),9.5f);
}
