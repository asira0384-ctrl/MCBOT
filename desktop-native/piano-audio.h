#pragma once
// v0.3.49 Piano: audio output for the built-in synth (piano-synth.h).
//  - "Built-in": WASAPI shared mode, event driven, ~10 ms buffer, own thread
//    (time-critical priority). The song is sequenced in this thread, so a
//    slow UI frame no longer delays or bunches notes.
//  - "Windows MIDI": the same sequencer runs on a 1 ms clock thread and
//    sends notes to the Windows MIDI mapper (old behaviour, GM instruments).
// If WASAPI cannot be opened the reason is kept in `error` and the output
// falls back to Windows MIDI.
#include "piano-synth.h"
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <mmsystem.h>
#include <thread>

struct PianoAudio {
 std::shared_ptr<psynth::Engine> engine;
 std::thread thread;
 std::atomic<bool> quit{false};
 std::atomic<int> underruns{0};
 std::string source;        // "Built-in" or "Windows MIDI" actually running
 std::string wanted;        // requested
 std::string error;         // why Built-in is not running (empty if fine)
 std::atomic<int> rate{0},channels{0};
 std::atomic<double> bufferMs{0},streamMs{0};
 std::atomic<bool> running{false};
 HMIDIOUT midi=nullptr; int program=-1;
 std::mutex startMutex;

 ~PianoAudio(){stop();}

 void stop(){
  quit=true;if(thread.joinable())thread.join();quit=false;running=false;
  if(midi){for(int ch=0;ch<16;++ch){midiOutShortMsg(midi,0xB0|ch|(123<<8));midiOutShortMsg(midi,0xB0|ch|(120<<8));}midiOutClose(midi);midi=nullptr;}
  program=-1;engine.reset();
 }

 // Returns the new engine (the caller re-sends song, position and settings).
 std::shared_ptr<psynth::Engine> start(const std::string& want,int bufferMsWanted){
  stop();wanted=want;error.clear();underruns=0;
  if(want=="Built-in"){
   std::atomic<int> ready{0};   // 1 ok, -1 failed
   std::string why;
   thread=std::thread([this,bufferMsWanted,&ready,&why]{wasapi(bufferMsWanted,ready,why);});
   while(ready==0)Sleep(1);
   if(ready==1){source="Built-in";running=true;return engine;}
   if(thread.joinable())thread.join();
   error=why.empty()?"WASAPI unavailable":why;
  }
  // Windows MIDI (requested, or fallback)
  if(midiOutOpen(&midi,MIDI_MAPPER,0,0,CALLBACK_NULL)!=MMSYSERR_NOERROR){midi=nullptr;if(error.empty())error="MIDI output unavailable";source="None";
   engine=std::make_shared<psynth::Engine>(48000);engine->midiOut=[](int,int,int){};   // keep the sequencer (display) running silently
  }else{
   source="Windows MIDI";
   engine=std::make_shared<psynth::Engine>(48000);
   HMIDIOUT out=midi;engine->midiOut=[out](int st,int a,int b){midiOutShortMsg(out,DWORD(st|(a<<8)|(b<<16)));};
  }
  rate=48000;channels=0;bufferMs=1;streamMs=0;
  thread=std::thread([this]{clock();});running=true;
  return engine;
 }
 void setProgram(int p){if(midi&&p!=program){for(int ch=0;ch<16;++ch)if(ch!=9)midiOutShortMsg(midi,0xC0|ch|(p<<8));program=p;}}

private:
 void clock(){
  timeBeginPeriod(1);SetThreadPriority(GetCurrentThread(),THREAD_PRIORITY_TIME_CRITICAL);
  auto e=engine;LARGE_INTEGER f,t0,t;QueryPerformanceFrequency(&f);QueryPerformanceCounter(&t0);uint64_t done=0;
  while(!quit){
   QueryPerformanceCounter(&t);const uint64_t due=(uint64_t)((t.QuadPart-t0.QuadPart)*48000.0/f.QuadPart);
   if(due>done){const int n=(int)std::min<uint64_t>(due-done,4800);e->render(nullptr,n,1);done+=n;}
   Sleep(1);
  }
  timeEndPeriod(1);
 }
 template<class T>static void release(T*& p){if(p){p->Release();p=nullptr;}}
 void wasapi(int bufferMsWanted,std::atomic<int>& ready,std::string& why){
  CoInitializeEx(nullptr,COINIT_MULTITHREADED);
  SetThreadPriority(GetCurrentThread(),THREAD_PRIORITY_TIME_CRITICAL);
  // "Pro Audio" scheduling when avrt.dll is there (no import library needed)
  HANDLE task=nullptr;DWORD taskIndex=0;HMODULE avrt=LoadLibraryW(L"avrt.dll");
  using SetChar=HANDLE(WINAPI*)(LPCWSTR,LPDWORD);using RevertChar=BOOL(WINAPI*)(HANDLE);
  SetChar setChar=avrt?(SetChar)(void*)GetProcAddress(avrt,"AvSetMmThreadCharacteristicsW"):nullptr;
  RevertChar revert=avrt?(RevertChar)(void*)GetProcAddress(avrt,"AvRevertMmThreadCharacteristics"):nullptr;
  if(setChar)task=setChar(L"Pro Audio",&taskIndex);
  IMMDeviceEnumerator* en=nullptr;IMMDevice* dev=nullptr;IAudioClient* ac=nullptr;IAudioRenderClient* rc=nullptr;WAVEFORMATEX* mix=nullptr;
  HANDLE ev=CreateEventW(nullptr,FALSE,FALSE,nullptr);
  auto fail=[&](const char* what,HRESULT hr){char b[96];snprintf(b,sizeof b,"%s failed (0x%08lx)",what,(unsigned long)hr);why=b;};
  HRESULT hr=CoCreateInstance(__uuidof(MMDeviceEnumerator),nullptr,CLSCTX_ALL,__uuidof(IMMDeviceEnumerator),(void**)&en);
  if(FAILED(hr))fail("Audio device list",hr);
  else if(FAILED(hr=en->GetDefaultAudioEndpoint(eRender,eConsole,&dev)))fail("Default audio output",hr);
  else if(FAILED(hr=dev->Activate(__uuidof(IAudioClient),CLSCTX_ALL,nullptr,(void**)&ac)))fail("Audio client",hr);
  else if(FAILED(hr=ac->GetMixFormat(&mix)))fail("Mix format",hr);
  bool isFloat=false;int bits=0;
  if(mix){
   bits=mix->wBitsPerSample;
   if(mix->wFormatTag==WAVE_FORMAT_IEEE_FLOAT)isFloat=true;
   else if(mix->wFormatTag==WAVE_FORMAT_EXTENSIBLE)isFloat=reinterpret_cast<WAVEFORMATEXTENSIBLE*>(mix)->SubFormat.Data1==3;
   if(!(isFloat&&bits==32)&&!(!isFloat&&(bits==16||bits==32||bits==24))){why="Unsupported mix format ("+std::to_string(bits)+" bit)";}
  }
  UINT32 frames=0;
  if(why.empty()&&ac){
   const REFERENCE_TIME dur=(REFERENCE_TIME)std::clamp(bufferMsWanted,3,100)*10000;
   if(FAILED(hr=ac->Initialize(AUDCLNT_SHAREMODE_SHARED,AUDCLNT_STREAMFLAGS_EVENTCALLBACK|AUDCLNT_STREAMFLAGS_NOPERSIST,dur,0,mix,nullptr)))fail("Audio stream",hr);
   else if(FAILED(hr=ac->SetEventHandle(ev)))fail("Audio event",hr);
   else if(FAILED(hr=ac->GetBufferSize(&frames)))fail("Audio buffer",hr);
   else if(FAILED(hr=ac->GetService(__uuidof(IAudioRenderClient),(void**)&rc)))fail("Audio render client",hr);
  }
  if(!why.empty()||!rc){
   if(why.empty())why="WASAPI unavailable";
   release(rc);release(ac);release(dev);release(en);if(mix)CoTaskMemFree(mix);CloseHandle(ev);
   if(task&&revert)revert(task);if(avrt)FreeLibrary(avrt);CoUninitialize();ready=-1;return;
  }
  const int ch=mix->nChannels;const int sr=(int)mix->nSamplesPerSec;const int bytesPer=bits/8;
  REFERENCE_TIME lat=0;ac->GetStreamLatency(&lat);
  rate=sr;channels=ch;bufferMs=frames*1000.0/sr;streamMs=lat/10000.0;
  engine=std::make_shared<psynth::Engine>(sr);auto e=engine;
  std::vector<float> tmp((size_t)frames*ch);
  BYTE* data=nullptr;
  if(SUCCEEDED(rc->GetBuffer(frames,&data)))rc->ReleaseBuffer(frames,AUDCLNT_BUFFERFLAGS_SILENT);
  ac->Start();ready=1;
  while(!quit){
   if(WaitForSingleObject(ev,200)!=WAIT_OBJECT_0)continue;
   UINT32 pad=0;if(FAILED(ac->GetCurrentPadding(&pad)))break;
   if(pad==0)underruns++;
   const UINT32 n=frames-pad;if(!n)continue;
   if(FAILED(rc->GetBuffer(n,&data)))continue;
   e->render(tmp.data(),(int)n,ch);
   const size_t count=(size_t)n*ch;
   if(isFloat)memcpy(data,tmp.data(),count*4);
   else if(bits==16){auto* o=reinterpret_cast<int16_t*>(data);for(size_t i=0;i<count;++i)o[i]=(int16_t)std::lround(std::clamp(tmp[i],-1.f,1.f)*32767);}
   else if(bits==32){auto* o=reinterpret_cast<int32_t*>(data);for(size_t i=0;i<count;++i)o[i]=(int32_t)std::llround(std::clamp(tmp[i],-1.f,1.f)*2147483647.0);}
   else{for(size_t i=0;i<count;++i){const int v=(int)std::lround(std::clamp(tmp[i],-1.f,1.f)*8388607);data[i*3]=(BYTE)(v&255);data[i*3+1]=(BYTE)((v>>8)&255);data[i*3+2]=(BYTE)((v>>16)&255);}}
   (void)bytesPer;
   rc->ReleaseBuffer(n,0);
  }
  ac->Stop();
  release(rc);release(ac);release(dev);release(en);CoTaskMemFree(mix);CloseHandle(ev);
  if(task&&revert)revert(task);if(avrt)FreeLibrary(avrt);CoUninitialize();
 }
};
