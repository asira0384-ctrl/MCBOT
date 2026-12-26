#include <regex>
#include <sstream>
#ifndef UNICODE
#define UNICODE
#endif
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <winhttp.h>
#include <imm.h>
#include <commctrl.h>
#include <functional>
#include <objidl.h>
#include <propidl.h>
#include <gdiplus.h>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>
#include <commdlg.h>
#include <mmsystem.h>
#include <nlohmann/json.hpp>
#include <string>
#include <vector>
#include <map>
#include <set>
#include <deque>
#include <mutex>
#include <thread>
#include <atomic>
#include <filesystem>
#include <fstream>
#include <cmath>
#include <algorithm>
#include <chrono>
#include <random>
#include <wincodec.h>
#include <psapi.h>
#include "generated.h"
#include "lyrics-playback.h"
#include "render-policy.h"
#include "backdrop.h"
#include "frame-stats.h"
fstats::Stats frameStats;
using J=nlohmann::json;using namespace Gdiplus;namespace fs=std::filesystem;
// v0.3.49: every InvalidateRect marks the cached GUI layer as stale (paint()).
// The Piano animation repaints with invalidatePianoOnly(), which keeps it.
bool guiDirty=true;
#define InvalidateRect(w,r,e) (guiDirty=true,(InvalidateRect)((w),(r),(e)))
inline void invalidatePianoOnly(HWND w){(InvalidateRect)(w,nullptr,FALSE);}
std::wstring wide(const std::string&s){if(s.empty())return L"";int n=MultiByteToWideChar(CP_UTF8,0,s.data(),(int)s.size(),0,0);std::wstring o(n,L' ');MultiByteToWideChar(CP_UTF8,0,s.data(),(int)s.size(),o.data(),n);return o;}
std::string utf(const std::wstring&s){if(s.empty())return "";int n=WideCharToMultiByte(CP_UTF8,0,s.data(),(int)s.size(),0,0,0,0);std::string o(n,' ');WideCharToMultiByte(CP_UTF8,0,s.data(),(int)s.size(),o.data(),n,0,0);return o;}
double number(const J&j,const std::string&k,double d=0){if(!j.is_object()||!j.contains(k)||!j[k].is_number())return d;return j[k].get<double>();}
std::string str(const J&j,const std::string&k,const std::string&d=""){if(!j.is_object()||!j.contains(k)||!j[k].is_string())return d;return j[k].get<std::string>();}
HWND hwnd,editWnd=nullptr;HFONT editFont=nullptr;HBRUSH editBrush=nullptr;COLORREF editBrushColor=CLR_INVALID;HINSTANCE instance;int cw=1480,ch=900;bool uiDirty=true;ULONGLONG lastAnim=0,noticeUntil=0;ULONG_PTR gdip;HINTERNET http=nullptr;std::atomic<bool>running{true},ready{false};std::atomic<int>stage{0};
std::recursive_mutex dataMutex;std::mutex jobMutex,toastMutex,networkConfigMutex;J state=J::object(),catalog=J::object(),values=J::object(),prefs=J::object(),mapData=J::object();std::string target="all",csrf,sessionCookie,base="https://mcbot-asira.up.railway.app",flowId,flowSecret;std::wstring exePath,appDir,configDir;std::unique_ptr<Bitmap>wallpaper,atlas,blurred,mapTexture;long long mapVersion=-1;int blurredLevel=-1;Image*blurSource=nullptr;J atlasInfo=J::parse(ITEM_JSON),soundInfo=J::parse(SOUND_JSON);
#include "device-credentials.h"
std::string deviceBearer, deviceIdShown;
bool deviceApproved=false, deviceInvalid=false;
bool accessBusy=false, accessServerReady=false;
std::string deviceAccount, accessStatus, issuedCode;
bool accessError=false;
int adminTab=0, adminPage=0;
std::atomic<bool> autoDeviceLogin{true};
std::string adminKey;
J adminView=J::object();

std::map<std::string,bool>localOn,optimistic;std::map<std::string,J>localDefs;std::deque<std::string>opened;std::vector<std::string>history;bool loginCodeMode=false;std::wstring fontName=L"Segoe UI";double guiScale=1,inputScale=1;std::unique_ptr<PrivateFontCollection> privateFonts;std::wstring customFontFamily;std::set<std::wstring>privateFontNames;std::map<std::string,std::string>moduleErrors;J aiMessages=J::array();bool aiBusy=false,aiAutoScroll=false,notificationsVisible=false;std::string aiModel="Lumis",loginName;float drawOpacity=1;ULONGLONG animationEpoch=0;
const char* volatile uiPhase="startup";
float loginPointerX=-1,loginPointerY=-1;struct LoginTap{float x=0,y=0,w=0,h=0,cx=0,cy=0;ULONGLONG at=0;}loginTap;
struct Notice{std::string text;ULONGLONG at=0;bool error=false;}notice;std::deque<Notice>noticeQueue;
void toast(std::string text,bool error=false){std::lock_guard<std::mutex>l(toastMutex);notice={text,GetTickCount64(),error};noticeQueue.push_back(notice);while(noticeQueue.size()>5)noticeQueue.pop_front();if(history.size()>60)history.erase(history.begin());history.push_back(text);if(hwnd)InvalidateRect(hwnd,0,FALSE);}
std::string label(std::string m){static std::map<std::string,std::string>labels={{"DebugFile","Export Debug"},{"Gemini","Lumis"},{"TPA","TPANow"},{"HUDHealth","BotHealth"},{"HUDBps","BPS"},{"HUDMap","Map"},{"HUDHotbar","Hotbar"},{"HUDPlayers","PlayerList"},{"HUDIGNGPT","Lumis"}};return labels.count(m)?labels[m]:m;}
const J& arrayMember(const J& object,const std::string& key){static const J empty=J::array();auto it=object.find(key);return it!=object.end()&&it->is_array()?*it:empty;}
J xboxFriendDrafts=J::object();
J pianoStats();   // piano-hud.h (Debug export)
inline double pianoNowMs();
float contentTop();float titleBarHeight();extern bool customFrameOn;   // window-frame.h
const std::array<std::string,4> combatCatalogNames={"AutoTrap","AnchorAura","AutoCity","Lyrics"};
bool combatCatalogModule(const std::string& name){
 return std::find(combatCatalogNames.begin(),combatCatalogNames.end(),name)!=combatCatalogNames.end();
}
struct LocalLyricsPlayback {
 std::vector<lyrics::Line> lines;
 std::string bot;
 size_t next=0;
 ULONGLONG due=0;
 unsigned generation=0;
 bool active=false;
};
LocalLyricsPlayback localLyrics;
bool localLyricsMode(){return arrayMember(catalog.value("Lyrics",J::object()),"settings").empty();}
bool combatCatalogMissing(const std::string& name){
 return combatCatalogModule(name)&&arrayMember(catalog.value(name,J::object()),"settings").empty();
}

const J& settingsFor(const std::string& m){
 if(m=="Lyrics"&&localLyricsMode()){
  static const J local=J::array({J::array({"Messages","text",""}),J::array({"Default Delay","range",5,0,120,.5})});
  return local;
 }
auto it=localDefs.find(m);if(it!=localDefs.end())return it->second;auto c=catalog.find(m);static const J empty=J::array();return c!=catalog.end()?arrayMember(*c,"settings"):empty;}
J value(const std::string& m,const std::string& key,J fallback=nullptr){if(m=="Xbox Friends"){
 auto saved=state.value("xboxFriends",J::object()).value(target,J::object());
 auto draft=xboxFriendDrafts.value(target,J::object());
 auto field=key=="Gamertag"?"tag":key=="Auto Approve"?"approve":"join";
 return draft.value(key,saved.value(field,fallback));
}auto v=values.find(m);if(v!=values.end()&&v->is_object()){auto k=v->find(key);if(k!=v->end())return *k;}
for(const auto&d:settingsFor(m))if(d.is_array()&&d.size()>2&&d[0]==key)return d[2];return fallback;}

double nv(std::string m,std::string key,double d=0){J v=value(m,key,d);if(v.is_number())return v.get<double>();try{if(v.is_string())return std::stod(v.get<std::string>());}catch(...){}return d;}
std::string sv(std::string m,std::string key,std::string d=""){J v=value(m,key,d);return v.is_string()?v.get<std::string>():v.dump();}
bool bv(std::string m,std::string key,bool d=false){J v=value(m,key,d);return v.is_boolean()?v.get<bool>():d;}
Color color(std::string hex,int alpha=255){unsigned n=0xB39AD9;try{n=std::stoul(hex.size()&&hex[0]=='#'?hex.substr(1):hex,nullptr,16);}catch(...){}return Color((BYTE)std::clamp(alpha,0,255),(n>>16)&255,(n>>8)&255,n&255);}
uint32_t hexColor(const std::string& s,uint32_t fallback){try{return (uint32_t)std::stoul(s.size()&&s[0]=='#'?s.substr(1):s,nullptr,16)&0xffffff;}catch(...){return fallback;}}
std::map<std::string,Color> themeCache;
Color theme(std::string k,int a=255){auto it=themeCache.find(k);if(it==themeCache.end())it=themeCache.emplace(k,color(sv("ClickGUI",k,k=="Text"?"#e5e1ed":"#a78bd2"))).first;auto c=it->second;return Color((BYTE)std::clamp(a,0,255),c.GetRed(),c.GetGreen(),c.GetBlue());}
struct Panel{std::string title;float x,y,w=152,h=0,scroll=0,available=0;std::vector<std::string>mods;bool hud=false,hidden=false;};std::string hoverModule;std::vector<Panel>panels;std::map<std::string,Panel>huds;
struct Hit{float x,y,w,h;std::string type,m,k;J data;std::string caption;};std::vector<Hit>hits;Hit activeRange;bool ranging=false;int dragPanel=-1;std::string dragHud,resizeHud;float dragDX=0,dragDY=0;POINT mouse{};Hit editing;std::vector<std::string>editSuggestions;bool edited=false;std::map<std::string,ULONGLONG>dirty;std::map<std::string,float> expansion;ULONGLONG tweenTick=0;bool tweening=false;
struct ColorPicker{bool open=false;std::string m,k;float x=0,y=0,hue=0,sat=0,val=1;}picker;Hit hoverHit;bool hoverValid=false,hoverShown=false;ULONGLONG hoverAt=0;float hoverX=0,hoverY=0;std::string pickerDrag;struct ChoiceMenu{bool open=false;std::string m,k;float x=0,y=0,w=0;int scroll=0;J options=J::array();}choice;
struct Job{std::string path;J data;std::string kind,module;std::wstring savePath;};std::deque<Job>jobs;std::map<std::string,ULONGLONG>pressedUntil;
std::wstring resourceFile(int id,std::wstring name){auto h=FindResourceW(instance,MAKEINTRESOURCEW(id),RT_RCDATA);if(!h)return L"";DWORD n=SizeofResource(instance,h);auto p=LockResource(LoadResource(instance,h));auto path=appDir+L"\\"+name;std::ofstream o(fs::path(path),std::ios::binary);o.write((char*)p,n);return path;}
template<class T>struct ComImage{T*p=nullptr;~ComImage(){if(p)p->Release();}};
std::unique_ptr<Bitmap> readWallpaper(const std::wstring& path){auto image=std::unique_ptr<Bitmap>(Bitmap::FromFile(path.c_str()));if(image&&image->GetLastStatus()==Ok&&image->GetWidth()&&image->GetHeight()&&(double)image->GetWidth()*image->GetHeight()<=20000000)return image;ComImage<IWICImagingFactory>factory;ComImage<IWICBitmapDecoder>decoder;ComImage<IWICBitmapFrameDecode>frame;ComImage<IWICFormatConverter>converter;if(FAILED(CoCreateInstance(CLSID_WICImagingFactory,nullptr,CLSCTX_INPROC_SERVER,IID_PPV_ARGS(&factory.p))))return nullptr;if(FAILED(factory.p->CreateDecoderFromFilename(path.c_str(),nullptr,GENERIC_READ,WICDecodeMetadataCacheOnLoad,&decoder.p))||FAILED(decoder.p->GetFrame(0,&frame.p)))return nullptr;UINT w=0,h=0;if(FAILED(frame.p->GetSize(&w,&h))||!w||!h||(double)w*h>20000000)return nullptr;if(FAILED(factory.p->CreateFormatConverter(&converter.p))||FAILED(converter.p->Initialize(frame.p,GUID_WICPixelFormat32bppBGRA,WICBitmapDitherTypeNone,nullptr,0,WICBitmapPaletteTypeCustom)))return nullptr;std::vector<BYTE>pixels((size_t)w*h*4);if(FAILED(converter.p->CopyPixels(nullptr,w*4,(UINT)pixels.size(),pixels.data())))return nullptr;image=std::make_unique<Bitmap>(w,h,PixelFormat32bppARGB);BitmapData data{};Rect rect(0,0,w,h);if(image->LockBits(&rect,ImageLockModeWrite,PixelFormat32bppARGB,&data)!=Ok)return nullptr;for(UINT row=0;row<h;row++)memcpy((BYTE*)data.Scan0+(ptrdiff_t)row*data.Stride,pixels.data()+(size_t)row*w*4,w*4);image->UnlockBits(&data);return image;}
void playToggle(bool on){if(!localOn["ToggleSound"])return;std::string mode=sv("ToggleSound","Mode","click"),name=mode+(on?"_on":"_off");if(!soundInfo.contains(name))return;auto file=appDir+L"\\"+wide(name)+L".mp3";if(!fs::exists(file))resourceFile(soundInfo[name],wide(name)+L".mp3");mciSendStringW(L"close asiratoggle",nullptr,0,0);auto cmd=L"open \""+file+L"\" type mpegvideo alias asiratoggle";if(!mciSendStringW(cmd.c_str(),0,0,0)){auto vol=L"setaudio asiratoggle volume to "+std::to_wstring((int)(nv("ToggleSound","Volume",45)*10));mciSendStringW(vol.c_str(),0,0,0);mciSendStringW(L"play asiratoggle",0,0,0);}}
struct HttpIdentity{std::string server,bearer,cookie,token;};
using HttpLines=std::function<void(const std::string&)>;
std::string request(std::string path,const J&d,bool post=true,const HttpIdentity* identity=nullptr,HttpLines onLine={}){
 std::string server;{std::lock_guard<std::mutex>n(networkConfigMutex);server=identity?identity->server:base;}
 const auto bearer=identity?identity->bearer:deviceBearer, cookie=identity?identity->cookie:sessionCookie, token=identity?identity->token:csrf;
std::wstring url=wide(server+path);URL_COMPONENTS u{};u.dwStructSize=sizeof(u);u.dwHostNameLength=u.dwUrlPathLength=u.dwExtraInfoLength=(DWORD)-1;if(!WinHttpCrackUrl(url.c_str(),0,0,&u))throw std::runtime_error("Invalid server URL");
std::wstring host(u.lpszHostName,u.dwHostNameLength),route(u.lpszUrlPath,u.dwUrlPathLength);if(u.dwExtraInfoLength)route.append(u.lpszExtraInfo,u.dwExtraInfoLength);if(u.nScheme!=INTERNET_SCHEME_HTTPS&&host!=L"localhost"&&host!=L"127.0.0.1")throw std::runtime_error("HTTPS required");
auto conn=WinHttpConnect(http,host.c_str(),u.nPort,0);if(!conn)throw std::runtime_error("Connect failed");auto r=WinHttpOpenRequest(conn,post?L"POST":L"GET",route.c_str(),0,WINHTTP_NO_REFERER,WINHTTP_DEFAULT_ACCEPT_TYPES,u.nScheme==INTERNET_SCHEME_HTTPS?WINHTTP_FLAG_SECURE:0);if(!r){WinHttpCloseHandle(conn);throw std::runtime_error("Request failed");}
DWORD disabled=WINHTTP_DISABLE_COOKIES|WINHTTP_DISABLE_REDIRECTS;WinHttpSetOption(r,WINHTTP_OPTION_DISABLE_FEATURE,&disabled,sizeof(disabled));if(path=="/api/desktop/assistant"||onLine)WinHttpSetTimeouts(r,8000,8000,12000,65000);std::wstring headers=L"Content-Type: application/json\r\nOrigin: "+wide(server)+L"\r\n";if(!bearer.empty())headers+=L"Authorization: Bearer "+wide(bearer)+L"\r\n";if(!cookie.empty())headers+=L"Cookie: "+wide(cookie)+L"\r\n";if(!token.empty())headers+=L"X-CSRF-Token: "+wide(token)+L"\r\n";headers+=L"X-Request-Id: native-"+std::to_wstring(GetTickCount64())+L"-"+std::to_wstring((ULONG_PTR)r)+L"\r\n";std::string payload=d.dump();bool ok=WinHttpSendRequest(r,headers.c_str(),-1,post?(void*)payload.data():nullptr,post?(DWORD)payload.size():0,post?(DWORD)payload.size():0,0)&&WinHttpReceiveResponse(r,0);std::string text;DWORD status=0,sz=sizeof(status);if(ok)WinHttpQueryHeaders(r,WINHTTP_QUERY_STATUS_CODE|WINHTTP_QUERY_FLAG_NUMBER,0,&status,&sz,0);
if(ok&&!identity){DWORD index=0;for(int tries=0;tries<20;tries++){DWORD bytes=0;WinHttpQueryHeaders(r,WINHTTP_QUERY_SET_COOKIE,WINHTTP_HEADER_NAME_BY_INDEX,nullptr,&bytes,&index);if(GetLastError()!=ERROR_INSUFFICIENT_BUFFER||bytes>16384)break;std::vector<wchar_t>buf(bytes/sizeof(wchar_t)+2);if(!WinHttpQueryHeaders(r,WINHTTP_QUERY_SET_COOKIE,WINHTTP_HEADER_NAME_BY_INDEX,buf.data(),&bytes,&index))break;std::wstring c(buf.data());if(c.rfind(L"asira_session=",0)==0)sessionCookie=utf(c.substr(0,c.find(L';')));}}
if(ok){DWORD available=0;while(WinHttpQueryDataAvailable(r,&available)&&available){if(text.size()+available>16*1024*1024){ok=false;break;}std::string part(available,0);DWORD n=0;if(!WinHttpReadData(r,part.data(),available,&n)){ok=false;break;}text.append(part.data(),n);
 if(onLine&&status<400){
  size_t at;
  while((at=text.find('\n'))!=std::string::npos){onLine(text.substr(0,at));text.erase(0,at+1);}
 }
}}
WinHttpCloseHandle(r);WinHttpCloseHandle(conn);if(!ok)throw std::runtime_error("Network error / timeout");if(status>=400){std::string reason;try{auto obj=J::parse(text);reason=obj.value("error",obj.value("message",std::string()));}catch(...){}if(reason.empty())reason=text.empty()?"Empty server response":text.substr(0,220);throw std::runtime_error("HTTP "+std::to_string(status)+": "+reason);}return text;}
J api(std::string path,J d=J::object(),bool post=true){return J::parse(request(path,d,post));}
void enqueue(std::string path,J d,std::string kind="",std::string module=""){std::lock_guard<std::mutex>l(jobMutex);if(!module.empty()){for(auto it=jobs.begin();it!=jobs.end();){const bool sameModule=it->module==module&&it->data.value("target","")==d.value("target","");
 const bool preserveLyrics=module=="Lyrics"&&d.contains("enabled")&&d["enabled"].is_null()
  &&it->data.contains("enabled")&&it->data["enabled"].is_boolean();
 if(sameModule&&!preserveLyrics)it=jobs.erase(it);else++it;}}if(kind=="pilot-input")jobs.push_front({path,d,kind,module});else jobs.push_back({path,d,kind,module});}
void setToastError(std::exception&e){toast(e.what(),true);}
void migrateSurveySettings(){
 for(const auto&oldName:{"Survey","ElytraFly"}){
  const auto legacy=values.value(oldName,J::object());
  if(!legacy.is_object())continue;
  for(const auto&setting:settingsFor("StashHunter")){
   const auto name=setting[0].get<std::string>();
   if(legacy.contains(name)&&!values["StashHunter"].contains(name))values["StashHunter"][name]=legacy[name];
  }
 }
}
void loadValues(){migrateSurveySettings();themeCache.clear();if(!state.contains("desktopModules"))return;for(auto&r:state["desktopModules"]){int id=r.value("id",0);bool selected=target=="all"||target==std::to_string(id);if(!selected&&state.contains("bots"))for(auto&b:state["bots"])if(b.value("id",0)==id&&b.value("server","")==target)selected=true;if(selected){for(auto it=r["values"].begin();it!=r["values"].end();++it)if(!localDefs.count(it.key()))values[it.key()]=it.value();break;}}}
std::set<int>groupDraft;
J logReports=J::object();
bool selectedBot(const J&b){for(const auto&group:arrayMember(state,"botGroups"))if(str(group,"id")==target){for(auto&id:arrayMember(group,"members"))if(id==b.value("id",0))return true;return false;}return target=="all"||target==std::to_string(b.value("id",0))||target==b.value("server","");}
bool calculateOn(std::string m){if(localDefs.count(m)||m.rfind("HUD",0)==0)return localOn[m];if(optimistic.count(m))return optimistic[m];bool any=false,all=true;for(auto&r:arrayMember(state,"desktopModules"))for(auto&b:arrayMember(state,"bots"))if(r.value("id",0)==b.value("id",0)&&selectedBot(b)){any=true;auto st=r.find("states");all=all&&st!=r.end()&&st->is_object()&&st->value(m,false);}return any&&all;}
std::map<std::string,bool> frameStates;bool drawingFrame=false;
void prepareFrameStates(){frameStates.clear();std::set<int>ids;for(const auto&b:arrayMember(state,"bots"))if(selectedBot(b))ids.insert(b.value("id",0));for(const auto&r:arrayMember(state,"desktopModules"))if(ids.count(r.value("id",0))){auto st=r.find("states");if(st==r.end()||!st->is_object())continue;for(auto it=st->begin();it!=st->end();++it){bool enabled=it.value().is_boolean()&&it.value().get<bool>();auto entry=frameStates.emplace(it.key(),enabled);if(!entry.second)entry.first->second=entry.first->second&&enabled;}}}
bool on(std::string m){
 if(m=="MidClick")return state.value("midClickEnabled",false);
 if(localDefs.count(m)||m.rfind("HUD",0)==0)return localOn[m];if(optimistic.count(m))return optimistic[m];if(drawingFrame){auto it=frameStates.find(m);return it!=frameStates.end()&&it->second;}return calculateOn(m);}

void sendModule(std::string m,J enabled){if(!ready){toast("Sign in first",true);return;}if(!catalog.contains(m)||combatCatalogMissing(m)){toast("サーバーに "+m+" がありません。更新後に機能一覧を再取得してください。",true);return;}if(!enabled.is_null()&&!catalog[m].value("action",false)){optimistic[m]=enabled.get<bool>();playToggle(enabled.get<bool>());}J vals=J::object();for(auto&d:settingsFor(m))vals[d[0].get<std::string>()]=value(m,d[0].get<std::string>(),d[2]);enqueue("/api/desktop/module",{{"module",m},{"target",target},{"enabled",enabled},{"values",vals}},"module",catalog[m].value("action",false)?"":m);}
J R(std::string n,double v,double lo,double hi,double step=1){return J::array({n,"range",v,lo,hi,step});}J T(std::string n,std::string v=""){return J::array({n,"text",v});}J B(std::string n,bool v){return J::array({n,"checkbox",v});}J E(std::string n,std::string v,J opts){return J::array({n,"select",v,opts});}J C(std::string n,std::string v){return J::array({n,"color",v});}
void localSchemas(){localDefs["ClickGUI"]=J::array({R("Scale",100,65,140),E("Layout Mode","Auto",{"Auto","Custom"}),R("Category Spacing",8,4,24),R("HUD Scale",100,65,150),E("Language","Japanese",{"Japanese","English"}),R("Tooltip Opacity",92,25,100),R("Animation FPS",30,5,60),R("Animation Speed",1,.25,3,.05),R("Expand Duration",140,0,350,10),E("Animation","Slide",{"Fade","Slide","None"}),B("Description",true),B("Separators",true),R("Separator Alpha",30,0,100),B("Enabled Marker",true),E("Marker","Bar",{"Bar","Dot","Check"}),E("Font","Mojangles",{"Segoe UI","Consolas","Arial","Mojangles"}),R("Font Size",12,9,18),R("Background Blur",0,0,20),R("Background Dim",45,0,80),R("Panel Alpha",80,10,100),C("Panel","#211d2b"),C("Text","#e5e1ed"),C("Accent","#ad94d9"),C("On Fill","#74578b"),C("Off Text","#b9b1c5"),C("Field","#282330"),R("Field Alpha",20,0,100),R("Row Height",26,22,36),E("Layout Style","Columns",{"Columns","Wide","Compact","Sidebar"}),E("Theme Preset","Custom",{"Custom","Lumis","Midnight","Ocean","Sakura","Mint","Mono"}),R("Corner Radius",4,0,14),R("Panel Padding",9,4,18),E("Button Style","Filled",{"Filled","Outline","Ghost"}),B("Header Gradient",true),B("Hover Highlight",true),B("Show FPS",false),B("Custom Title Bar",true),R("Bar Height",46,36,72),C("Title Bar","#1a1b26"),R("Title Bar Alpha",96,40,100),C("Title Text","#f0ecf6"),C("Title Buttons","#cfc8dc"),B("Shader",false),E("Shader Mode","Flow",{"Flow","Wave","Nebula","Galaxy","Purple Galaxy","Lava","Water","Gradient","Aurora","Starfield","Particles","Space"}),E("Shader Quality","Balanced",{"Low","Balanced","High"}),R("Shader Speed",12,0,60),R("Shader Direction",90,0,359),R("Shader Alpha",10,0,60),C("Shader Color","#ad94d9"),R("Shader Width",1,0,4),R("Shader Spacing",32,12,90),B("Shader Fill",true),B("Shader Border",true),R("Shader Border Alpha",70,0,100),R("Shader Border Width",1,0,4),B("Shader Outline",true),C("Outline Color","#ad94d9"),R("Outline Width",1,0,4,.1),R("Outline Core",70,0,100),B("Outline Smooth",true),B("Glow",true),R("Glow Radius",4,0,10,.5),R("Glow Intensity",25,0,100),B("Inner Edges",false),B("Rainbow",false),B("Gradient",true),C("Gradient Color","#5c79c9")});
localDefs["Notification"]=J::array({R("Duration",3,1,10,.5),R("Width",300,220,600),R("Maximum",3,1,5),R("Fade Out",300,0,1000,25),B("Progress Bar",true),B("Success",true),B("Errors",true),C("Background","#211d2b"),C("Accent","#ad94d9"),R("Opacity",95,30,100)});
localDefs["Piano"]=J::array({E("Keys","61",{"25","37","49","61","76","88"}),R("Width",720,300,1600),R("Height",240,120,600),R("Keyboard Height",32,15,60),R("Opacity",80,5,100),
 E("Mode","MIDI",{"MIDI","Text","Manual"}),E("Play","Auto",{"Auto","Step"}),T("MIDI File"),T("Sheet Text"),E("Text Format","Auto",{"Auto","Notes","Virtual Piano"}),R("Text BPM",120,30,300),T("Step Key 1","0xC0"),T("Step Key 2","0xDB"),
 B("Loop",false),R("Tempo",100,25,300,5),R("Transpose",0,-24,24),
 E("Direction","Rising",{"Rising","Falling"}),R("Fall Time",2.5,.5,8,.1),R("Lane Length",100,30,100),R("Note Width",86,40,100),R("Min Note",90,20,500,10),
 B("Sound",true),E("Sound Source","Built-in",{"Built-in","Windows MIDI"}),E("Built-in Sound","Piano",{"Piano","Electric Piano","Organ","Music Box"}),R("Instrument",0,0,127),B("Fixed Instrument",true),B("Drums",false),R("Volume",100,0,127),R("Polyphony",64,16,128),R("Audio Buffer",10,3,50),
 B("Keyboard Input",false),R("Base Octave",4,1,7),B("MIDI Input",false),
 E("Note Colors","Single",{"Single","Channel","Rainbow","Octave"}),C("Note","#b9a2ec"),C("Black Note","#8a72c8"),C("Active","#7ee0c8"),C("Next Key","#ffd479"),C("White Key","#f4f1fa"),C("Black Key","#1b1824"),C("Lane Top","#0d0b16"),C("Lane Bottom","#241d3a"),R("Lane Opacity",55,0,100),B("Lane Lines",true),
 B("Glow",true),R("Glow Strength",60,0,100),R("Glow Fade",350,60,2000,10),B("Key Beam",true),B("Sparks",true),R("Spark Amount",8,0,30),
 B("Labels",false),E("Lyrics","MIDI",{"Off","MIDI","Text"}),E("Lyric Position","Top",{"Top","Center","Above Keys"}),T("Lyric Lines"),R("Lyric Delay",3,.2,30,.1),R("Lyric Size",16,10,36),C("Lyric Color","#ffffff"),B("Chat Lyrics",false),R("Chat Interval",3,1,30,.5),B("Show Stats",false)});
localDefs["Weather"]=J::array({E("Mode","Snow",{"Snow","Rain","Lava","Crystal"}),R("Density",65,0,220),R("Speed",1,.1,4,.1),R("Size",1,.3,3,.1),R("Wind",.1,-2,2,.1),C("Color","#d3d9eb"),R("Alpha",60,0,100)});
J modes=J::array();std::set<std::string>done;for(auto it=soundInfo.begin();it!=soundInfo.end();++it){auto k=it.key();auto at=k.rfind("_on");if(at!=std::string::npos){auto n=k.substr(0,at);if(done.insert(n).second)modes.push_back(n);}}localDefs["ToggleSound"]=J::array({E("Mode","click",modes),R("Volume",45,0,100)});
localDefs["Wallpaper"]=J::array({E("Background","Image",{"Image","Galaxy","Black Hole","Space","Starfield","Aurora","Landscape","Gradient","Particles"}),B("Animate",true),R("Background FPS",30,5,60),B("Parallax",true),R("Parallax Strength",35,0,100),R("Speed",100,0,300,5),R("Intensity",100,20,200,5),C("Color A","#7c5cff"),C("Color B","#2bd2ff"),C("Color C","#ff7ac8"),R("Opacity",100,0,100),E("Quality","Balanced",{"Low","Balanced","High"})});
localDefs["Connect"]=J::array({E("Server","ign",{"ign","2b2e"}),B("Custom IP",false),T("IP"),T("Port","19132")});
localDefs["MicrosoftLogin"]=J::array();localDefs["Activity"]=J::array();localDefs["RecoveryLog"]=J::array();localDefs["KillLog"]=J::array();localDefs["TeamMode"]=J::array({T("Team size","2"),T("Bot IDs","")});localDefs["DebugFile"]=J::array();localDefs["ServerForms"]=J::array();localDefs["Wallpaper"]=J::array();
localDefs["TPA"]=J::array({E("Action","Request",{"Request","Accept","Deny"}),T("Player")});
localDefs["PublicChat"]=J::array({T("Message")});localDefs["PrivateChat"]=J::array({T("Player"),T("Message")});
localDefs["KitNow"]=J::array({T("Kit")});localDefs["WorldNow"]=J::array({T("World")});
localDefs["Friendlist"]=J::array({T("MCID")});
localDefs["MidClick"]=J::array({B("Enabled",false),B("Message",false),T("Prefix","[LumisBot]"),
 T("Add Message","Added you to my friends list."),T("Remove Message","Removed you from my friends list.")});localDefs["EnemyList"]=J::array({T("MCID")});
localDefs["GroupCreate"]=J::array({T("Group name")});localDefs["AccountAdd"]=J::array({T("Gamertag"),E("Server","ign",{"ign","2b2e"})});localDefs["AccountEdit"]=J::array({T("Gamertag"),T("Delete confirmation")});
localDefs["Config"]=J::array({T("Name","Lumis")});localDefs["NameTags"]=J::array({C("Friend","#6ed7e7"),C("Enemy","#ed717b"),C("Neutral","#f0e9f8")});
for(auto m:{"HUDMap","HUDHealth","HUDBps","HUDHotbar","HUDPlayers"})localDefs[m]=J::array({R("Width",m==std::string("HUDMap")?300:250,160,700),R("Opacity",80,5,100)});
localDefs["StashHunter"]=J::array({T("From X","0"),T("From Z","0"),T("To X","127"),T("To Z","127"),
 R("Max Distance",2048,16,30000000),R("Clearance",3,1,12),B("AutoElytra",true),
 R("Replace At %",3,1,25),B("Walk Fallback",false),B("Save Progress",true),B("Auto Resume",false),T("Map Players","")});
localDefs["HUDIGNGPT"]=J::array({R("Width",490,320,850),R("Height",350,240,700),R("Opacity",95,20,100),B("Web Search",false)});
localDefs["HUDMap"].push_back(R("Range",128,32,256,16));localDefs["HUDMap"].push_back(R("Y",319,-64,319));
localDefs["HUDMap"].push_back(R("Min Y",-64,-64,319));localDefs["HUDMap"].push_back(R("Height",260,190,700));
for(auto field:{E("Section","Off",{"Off","X","Y","Z"}),R("Section Pos",0,-256,256),B("Section Flip",false),B("Height Color",true),B("Hide Water",false),B("Hide Lava",false),B("Show Players",true),
 B("Show Player Names",true),R("Line Width",1.5,.5,8,.5),R("Tracer Opacity",90,10,100),
 B("Show Distance",true),B("Show Name",true),T("Go X","0"),T("Go Z","0"),
 E("Dimension","Auto",{"Auto","Overworld","Nether","End"}),E("World","Selected Bot",{"Selected Bot"})})localDefs["HUDMap"].push_back(field);
localDefs["HUDMap"].push_back(B("Hide Bedrock",true));
localDefs["HUDMap"].push_back(B("Hide Ceiling",false));
localDefs["HUDMap"].push_back(B("Chunk Borders",true));
localDefs["HUDMap"].push_back(B("Waypoint",true));
localDefs["HUDMap"].push_back(B("Tracer",false));
localDefs["HUDMap"].push_back(E("View","2D",{"2D","3D","4D"}));
localDefs["HUDMap"].push_back(R("Yaw",35,-180,180));
localDefs["HUDMap"].push_back(R("Tilt",50,-89,89));
localOn={{"ClickGUI",true},{"Notification",true},{"Weather",true},{"ToggleSound",true},{"NameTags",true},{"Wallpaper",true}};
}
std::atomic<bool> pilotView{false}; unsigned pilotRevision=0;int pilotHeld=0,pilotRebind=-1;const char* pilotNames[]={"Forward","Back","Left","Right","Jump","Sprint","Sneak"};const int pilotDefaults[]={'W','S','A','D',VK_SPACE,VK_CONTROL,VK_SHIFT};
int pilotSlot=-1;bool pilotInventory=false;bool pilotMouse=false;bool pilotMenu=false,pilotThird=false;int pilotCamera=0;double pilotYaw=0,pilotPitch=0;J pilotScene=J::object();std::string pilotCapture;
std::atomic<bool> offlogView{false}; J offlineAccounts=J::array(); std::vector<std::string> offPages; std::map<std::string,std::pair<std::string,std::string>> offSubmitted; unsigned offPageSerial=0; std::string offlineRealm="2b2e",offlineId;
const std::array<std::string,2> offRealms={"2b2e","IGN"};
std::string offCreateName(const std::string& realm){return realm+" Create Account";}
std::string offCreateRealm(const std::string& page){
 for(const auto& realm:offRealms){
  const auto base=offCreateName(realm);
  if(page==base||page.rfind(base+" ",0)==0)return realm;
 }
 return {};
}

void buildPanels(){panels.clear();if(prefs.contains("positions")&&!prefs["positions"].contains("Control")&&prefs["positions"].contains("Console"))prefs["positions"]["Control"]=prefs["positions"]["Console"];std::map<std::string,std::vector<std::string>>g;for(auto it=catalog.begin();it!=catalog.end();++it)g[it.value().value("group","Misc")].push_back(it.key());
for(auto&[name,list]:g)for(auto it=list.begin();it!=list.end();)if(std::set<std::string>{"AutoTPA","Scaffold","CustomCommand","ChatQueue","Gemini","Greeter","AutoReply","ChatSuffix","Spam","TellSpam","ChatLog"}.count(*it))it=list.erase(it);else++it;
g["Combat"].insert(g["Combat"].end(),{"AnchorAura","AutoCity","AutoTrap"});
g["Control"]={"AdminUser","Connect","Disconnect","Stop","MicrosoftLogin","ServerForms","Xbox Friends","Friendlist","EnemyList","Config","Shortcut","Activity","DebugFile","RecoveryLog","KillLog","GroupCreate"};
localDefs["Xbox Friends"]=J::array({T("Gamertag"),J::array({"Auto Approve","checkbox",false}),J::array({"Auto Join","checkbox",false})});
g["World"].push_back("StashHunter");g["Player"].push_back("MidClick");
g["World"].push_back("AutoBuilder");localDefs["AutoBuilder"]=J::array({T("Copy A"),T("Copy B"),T("Paste XYZ"),T("Scaffold ID","3")});
g["Chat"]={"PublicChat","PrivateChat","Gemini","Greeter","AutoReply","ChatSuffix","Spam","TellSpam","Lyrics","ChatQueue","ChatLog","CustomCommand"};
g["Misc"].insert(g["Misc"].end(),{"KitNow","WorldNow","BackNow","TPA","AutoTPA","ToggleSound","Notification"});
g["GUI"]={"ClickGUI","Weather","NameTags","Wallpaper","FontFile"};g["HUD"]={"HUDMap","HUDHealth","HUDBps","HUDHotbar","HUDPlayers","HUDIGNGPT","Piano"};
auto&exp=g["Exploit"];for(auto&m:exp)if(m!="AutoTPA"&&m!="CustomCommand")g["Movement"].push_back(m);
if(offlogView){
 g["Control"]={"Connect","Disconnect","Stop","Offline Debug","Remove Account"};
 g["Misc"]={"AutoRespawn","SkinStealer","ToggleSound","Notification"};g["Chat"]={"PublicChat","PrivateChat","Greeter","ChatSuffix","CustomCommand"};
 localDefs["ChatSuffix"]=J::array({T("Suffix")});for(const auto& realm:offRealms)localDefs[offCreateName(realm)]=J::array({T("Username"),T("Password"),T("Count","1")});
}
int i=0;for(auto name:{"Account","Control","Combat","Movement","Player","HUD","GUI","World","Chat","Misc"}){if(offlogView && !std::set<std::string>{"Account","Control","GUI","Misc","Chat"}.count(name))continue;Panel p;p.title=name;p.x=(offlogView?32:12)+(i%8)*163;p.y=(offlogView?112:64)+(i>=8?350:0);p.mods=g[name];{std::set<std::string>seen;p.mods.erase(std::remove_if(p.mods.begin(),p.mods.end(),[&](auto&m){return !seen.insert(m).second||(m=="TellSpam"&&!catalog.contains(m));}),p.mods.end());}if(prefs.contains("positions")&&prefs["positions"].contains(name)){auto xy=prefs["positions"][name];if(xy.is_array()&&xy.size()==2&&xy[0].is_number()&&xy[1].is_number()){p.x=std::clamp(xy[0].get<float>(),0.f,2000.f);p.y=std::clamp(xy[1].get<float>(),45.f,1800.f);}}panels.push_back(p);i++;}}
bool customLayout(){return sv("ClickGUI","Layout Mode","Auto")=="Custom";}
std::string layoutStyle(){auto v=sv("ClickGUI","Layout Style","Columns");if(v=="Sidebar"&&!sv("Search","Query").empty())return "Columns";return v;}
float sidebarWidth(){return 150;}
std::string sidebarCategory(){auto c=prefs.value("sidebarCategory",std::string("Combat"));for(auto&p:panels)if(p.title==c)return c;return panels.empty()?"":panels.front().title;}
void layoutCategories(float width,float height){
 if(panels.empty()||width<1||height<1)return;
 const std::string style=layoutStyle();
 const float gap=nv("ClickGUI","Category Spacing",8)*(style=="Compact"?.6f:1.f),top=contentTop()+7;
 for(auto&p:panels)p.hidden=false;
 if(style=="Sidebar"&&!customLayout()){
  // v0.3.49: category tabs on the left, the chosen category as one tall panel
  const auto chosen=sidebarCategory();const float x=gap+sidebarWidth()+gap,w=std::clamp(width-x-gap,170.f,460.f);
  for(auto&p:panels){p.hidden=p.title!=chosen;p.x=x;p.y=top;p.w=w;p.available=height-top-gap;}
  return;
 }
 // Columns (0.3.48 behaviour), Wide (fewer, wider panels), Compact (narrow)
 const float minW=style=="Wide"?200.f:style=="Compact"?118.f:138.f,maxW=style=="Wide"?290.f:style=="Compact"?145.f:170.f;
 const int fitRows=std::max(1,(int)((height-top)/(35+gap)));
 const int minCols=((int)panels.size()+fitRows-1)/fitRows;
 const int cols=std::clamp((int)((width-gap)/(minW+gap)),minCols,(int)panels.size());
 const int rows=((int)panels.size()+cols-1)/cols;
 const float w=std::max(1.f,std::min(maxW,(width-gap*(cols+1))/cols));
 const float h=std::max(30.f,(height-top-gap*rows)/rows);
 for(size_t i=0;i<panels.size();i++){
  auto &panel=panels[i];
  panel.available=customLayout()?0:h;
  panel.w=w;
  const float x=gap+(i%cols)*(w+gap),y=top+(i/cols)*(h+gap);
  if(customLayout()&&dragPanel==(int)i)continue;
  panel.x=x;panel.y=y;
  if(customLayout()){
   const auto xy=prefs.value("positions",J::object()).value(panel.title,J::array());
   if(xy.size()==2&&xy[0].is_number()&&xy[1].is_number()){panel.x=xy[0];panel.y=xy[1];}
  }
 }
}
std::string localConfigSaveError;
void persist(){try{if(panels.empty())return;prefs["values"]=values;prefs["values"].erase("Login");prefs["values"].erase("Pilot");prefs["values"].erase("Create Account");for(const auto& realm:offRealms)prefs["values"].erase(offCreateName(realm));for(auto& page:offPages)prefs["values"].erase(page);J hp=J::object();for(auto&[k,p]:huds)hp[k]=J::array({p.x,p.y});prefs["hud"]=hp;prefs["localEnabled"]=localOn;prefs["format"]="asira-nocturne-config";prefs["version"]=1;auto dest=fs::path(configDir)/(offlogView?L"Offlog.json":L"Last.json");auto tmp=dest.wstring()+L"."+std::to_wstring(GetCurrentProcessId())+L".tmp";std::ofstream f(fs::path(tmp),std::ios::binary);f<<prefs.dump(2);f.close();if(!f)localConfigSaveError="CONFIG_WRITE_FAILED";
else if(!MoveFileExW(tmp.c_str(),dest.c_str(),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH))
 localConfigSaveError="CONFIG_RENAME_FAILED "+std::to_string(GetLastError());
else localConfigSaveError.clear();
}catch(...){localConfigSaveError="CONFIG_SERIALIZE_FAILED";}}
std::string applyAssistantResult(const J&);
#include "microsoft-browser.h"
void accessResult(std::string message="",bool error=false){
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 accessBusy=false;accessStatus=std::move(message);accessError=error;
}
std::string deviceError(const std::string& reason){
 if(reason.find("/web")!=std::string::npos)
  return "接続先に旧版が動いています。Railwayで端末認証の更新を反映してください。";
 if(reason=="Network error / timeout"||reason=="Connect failed"||reason=="Request failed")
  return "Railwayに接続できません。接続先とデプロイ状態を確認してください。";
 if(reason.rfind("HTTP ",0)==0){
  auto detail=reason.find(": ");
  if(detail!=std::string::npos&&reason.size()>detail+2&&static_cast<unsigned char>(reason[detail+2])>=128)
   return reason.substr(detail+2);
  return "Railwayから正常な応答がありません。公開URLとデプロイ状態を確認してください。";
 }
 if(reason.rfind("[json.",0)==0)return "Railwayから正常な応答がありません。公開URLを確認してください。";
 return reason;
}
void checkDeviceServer(){
 if(accessServerReady)return;
 try{
  auto reply=api("/health/device-access",J::object(),false);
  if(reply.value("ok",false)&&reply.value("deviceAccess",0)==2){accessServerReady=true;return;}
 }catch(const std::exception& e){
  std::string reason=e.what();
  if(reason=="Network error / timeout"||reason=="Connect failed"||reason=="Request failed")throw;
 }
 throw std::runtime_error("端末認証の更新が見つかりません。接続先とRailwayのデプロイを確認してください。");
}
fs::path accessServerPath(){
#ifdef ASIRA_ADMIN
 return fs::path(configDir)/L"AdminServer.json";
#else
 return fs::path(configDir)/L"DeviceServer.json";
#endif
}
void setAccessServer(const std::string& server){
 auto dest=accessServerPath();
 auto temp=dest;temp+=L".tmp";
 std::ofstream file(temp,std::ios::binary|std::ios::trunc);
 file<<J{{"server",server}}.dump();file.close();
 if(!file||!MoveFileExW(temp.c_str(),dest.c_str(),MOVEFILE_REPLACE_EXISTING|MOVEFILE_WRITE_THROUGH))
  throw std::runtime_error("接続先を保存できませんでした。");
 {
  std::lock_guard<std::mutex> lock(networkConfigMutex);
  base=server;
 }
 accessServerReady=false;adminKey.clear();deviceBearer.clear();csrf.clear();
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 deviceIdShown.clear();deviceAccount.clear();deviceApproved=false;deviceInvalid=false;
 adminView=J::object();issuedCode.clear();adminPage=0;
}
void finishDeviceLogin(const J& access){
 csrf=access.at("csrf");deviceBearer=access.at("bearer");
 if(ready)return;
 auto c=api("/api/desktop/catalog",{},false), st=api("/api/desktop/state",{},false);
 {std::lock_guard<std::recursive_mutex> lock(dataMutex);catalog=c["catalog"];state=st;values.erase("Login");}
 SetWindowTextW(hwnd,wide("LumisBot · "+access.at("account").get<std::string>()).c_str());ready=true;stage=2;PostMessage(hwnd,WM_APP+1,0,0);toast("ログインしました");
}
bool signInDevice(const J& draft){
 auto record=loadDeviceCredentials();
 if(record.value("server","")!=base)record=J::object();
 if(draft.is_object()&&draft.value("reset",false))record=J::object();
 if(record.empty()){
  if(draft.is_null()||!draft.value("enroll",false)){
   if(draft.is_object())throw std::runtime_error("この接続先に保存済みの端末がありません。先に端末IDを発行してください。");
   return false;
  }
  checkDeviceServer();
  record=api("/api/device/enroll",{{"label",draft.value("label","")}});
  record["server"]=base;
  saveDeviceCredentials(record);
 }
 checkDeviceServer();
 const auto id=record.at("id").get<std::string>();
 {std::lock_guard<std::recursive_mutex> lock(dataMutex);deviceIdShown=id;}
 J data={{"id",id},{"secret",record.at("secret")}};
 if(draft.is_object()&&!draft.value("code","").empty())data["code"]=draft["code"];
 J reply;
 try{reply=api("/api/device/login",data);}
 catch(const std::exception& e){
  if(std::string(e.what()).find("端末登録が無効")!=std::string::npos){
   std::lock_guard<std::recursive_mutex> lock(dataMutex);
   deviceInvalid=true;deviceApproved=false;autoDeviceLogin=false;
   ready=false;stage=0;
  }
  throw;
 }
 {
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  deviceInvalid=false;deviceApproved=reply.value("approved",false);
  deviceAccount=str(reply,"account");
 }
 if(!reply.value("active",false)&&ready){ready=false;stage=0;deviceBearer.clear();csrf.clear();}
 if(reply.value("active",false)){finishDeviceLogin(reply);return true;}
 return false;
}

// The fallback uses the same endpoint as PublicChat and pins playback to one Bot.
void tickLocalLyrics(){
 J payload;
 unsigned generation=0,delay=0;
 {
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  auto& song=localLyrics;
  if(!song.active||GetTickCount64()<song.due)return;
  const auto& bots=arrayMember(state,"bots");
  auto selected=std::find_if(bots.begin(),bots.end(),[&](const J& row){return std::to_string(row.value("id",0))==song.bot;});
  if(!ready||selected==bots.end()||!selected->value("connected",false)||selected->value("dead",false)){
   song.active=false;toast("Lyrics 停止：送信Botが未接続または死亡中",true);return;
  }
  const auto queue=selected->value("chatQueue",J::object());
  if(queue.value("pending",0)>0||queue.value("waitMs",0)>0)return;
  const auto& line=song.lines.at(song.next);
  payload={{"target",song.bot},{"type","public"},{"message",utf(line.text)}};
  generation=song.generation;
  delay=line.delayMs;
 }
 try{
  const auto response=api("/api/desktop/chat",payload);
  const auto result=response.value("result","");
  const bool accepted=response.value("ok",false)&&result.find("未送信")==std::string::npos;
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  if(localLyrics.generation!=generation||!localLyrics.active)return;
  if(!accepted){localLyrics.active=false;toast("Lyrics 停止： "+result,true);return;}
  auto& song=localLyrics;
  song.due=GetTickCount64()+delay;
  if(++song.next==song.lines.size()){song.active=false;toast("Lyrics：全行の送信要求を受付");}
 }catch(const std::exception& error){
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  if(localLyrics.generation==generation){localLyrics.active=false;toast("Lyrics 停止： "+std::string(error.what()),true);}
 }
}
std::set<std::string>formSent;
#include "map-feed.h"
#include "map-render.h"
std::deque<ULONGLONG> mapPaintTimes;
std::string mapApiError,midClickConfigError;
int mapApiFailures=0,mapRenderFailures=0;
bool mapRenderError=false,midClickSaving=false;
// 3D / 4D map state (UI thread, guarded by dataMutex).
MapMeshStore mapMeshes;
MapMesher mapMesher(&mapMeshes);
MapRenderer mapRenderer;
lumismap::OrbitCamera mapOrbit;
double mapOrbitDistance=0,mapOrbitLift=0,mapGroundY=NAN;
bool mapRotate=false,mapMoved=false,mapLifting=false;
float mapDownX=0,mapDownY=0;
J mapSelectedPlayer=J();ULONGLONG mapSelectedAt=0;
int mapSectionAxis=0,mapRecordedChunks=-1,mapRequestRadius=0;
bool mapSectionCameraAbove=false; // camera side when the section was enabled: that half is cut away
double mapSectionAnchor[3]={0,64,0};
std::string mapRenderedWorld;
int mapModeNumber(){const auto m=sv("HUDMap","View","2D");return m=="3D"?3:m=="4D"?4:2;}
lumismap::OrbitCamera mapCurrentOrbit(){
 lumismap::OrbitCamera c;
 const int mode=mapModeNumber();
 c.yaw=nv("HUDMap","Yaw",35);
 c.pitch=std::clamp(nv("HUDMap","Tilt",50),mode==4?-89.:6.,89.);
 c.distance=mapOrbitDistance>0?mapOrbitDistance:std::max(48.,nv("HUDMap","Range",128)*1.15);
 c.tx=mapCamera.x;c.tz=mapCamera.z;
 bool ok=false;const float ground=mapMeshes.groundAt(c.tx,c.tz,ok);
 if(ok)mapGroundY=std::isnan(mapGroundY)||std::abs(mapGroundY-ground)>48?ground:mapGroundY+(ground-mapGroundY)*.35;
 if(std::isnan(mapGroundY))for(const auto&p:arrayMember(mapData,"players"))if(p.value("own",false)&&p.contains("position")){mapGroundY=number(p["position"],"y",64);break;}
 c.ty=(std::isnan(mapGroundY)?64:mapGroundY)+mapOrbitLift;
 return c;
}
lumismap::Params mapMeshParams(){
 lumismap::Params p;
 p.mode=mapModeNumber()==4?4:3;
 p.hideBedrock=bv("HUDMap","Hide Bedrock",true);p.hideCeiling=bv("HUDMap","Hide Ceiling",false);
 p.hideWater=bv("HUDMap","Hide Water",false);p.hideLava=bv("HUDMap","Hide Lava",false);
 p.yLow=(int)nv("HUDMap","Min Y",-64);p.yHigh=(int)nv("HUDMap","Y",319);
 const auto axis=sv("HUDMap","Section","Off");
 p.cutAxis=axis=="X"?1:axis=="Y"?2:axis=="Z"?3:0;
 if(p.cutAxis){
  const double anchor=p.cutAxis==mapSectionAxis?mapSectionAnchor[p.cutAxis-1]:(p.cutAxis==1?mapCamera.x:p.cutAxis==3?mapCamera.z:(std::isnan(mapGroundY)?64:mapGroundY));
  p.cutPos=(int)std::floor(anchor+nv("HUDMap","Section Pos",0));
  // Remove the half facing the camera so the cut face is visible; Section Flip shows the other half.
  p.cutKeepAbove=(p.cutAxis==mapSectionAxis?!mapSectionCameraAbove:false)!=bv("HUDMap","Section Flip",false);
 }
 p.heightColor=bv("HUDMap","Height Color",true);
 return p;
}

void pollHudMap(){
 const auto started=GetTickCount64();
 static J worlds=J::array(),overview=J::object();
 static std::string lastFrame,lastOverview;
 static ULONGLONG lastLookup=0;
 J selected=J::object();
 std::string requestedTarget,worldName,dimensionName;
 double range=128,x=0,z=0,span=128;
 int size=64,mode=2;bool needsImage=false,fit=false;
 double orbitDistance=128;
 lumismap::Params meshParams;
 MapFilter filter{};
 {
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  if(!localOn["HUDMap"]){mapCamera.initialized=false;return;}
  for(const auto&b:arrayMember(state,"bots"))if(selectedBot(b)&&b.value("connected",false)){selected=b;break;}
  requestedTarget=target;
  worldName=sv("HUDMap","World","Selected Bot");
  dimensionName=sv("HUDMap","Dimension","Auto");
  range=nv("HUDMap","Range",128);
  filter={(int)nv("HUDMap","Min Y",-64),(int)nv("HUDMap","Y",319),
   bv("HUDMap","Hide Bedrock",true),bv("HUDMap","Hide Ceiling",false),
   bv("HUDMap","Hide Water",false),bv("HUDMap","Hide Lava",false)};
  mode=mapModeNumber();
  if(mode!=2){meshParams=mapMeshParams();orbitDistance=mapCurrentOrbit().distance;}
 }
 const auto now=GetTickCount64();
 if(worlds.empty()||now-lastLookup>=4000){
  lastLookup=now;
  worlds=arrayMember(api("/api/desktop/maps?summary=1",{},false),"worlds");
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  J options=J::array({"Selected Bot"});
  for(const auto&row:worlds)options.push_back(row.value("host","")+":"+std::to_string(row.value("port",19132)));
  for(auto&setting:localDefs["HUDMap"])if(setting[0]=="World")setting[3]=options;
 }
 const auto endpoint=selected.value("endpoint",J::object());
 const auto selectedEndpoint=endpoint.value("host","")+":"+std::to_string(endpoint.value("port",19132));
 std::string world;
 for(const auto&server:worlds){
  const auto endpointName=server.value("host","")+":"+std::to_string(server.value("port",19132));
  if(endpointName==(worldName=="Selected Bot"?selectedEndpoint:worldName)||world.empty()&&worldName=="Selected Bot"&&selected.empty())
   world=server.value("key","");
 }
 if(world.empty()){
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  mapData=J::object();mapApiError="Map world unavailable";
  return;
 }
 const int dimension=dimensionName=="Auto"?selected.value("dimension",0):dimensionName=="Nether"?1:dimensionName=="End"?2:0;
 {
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  if(target!=requestedTarget||!localOn["HUDMap"]||worldName!=sv("HUDMap","World","Selected Bot"))return;
  const auto pos=selected.value("position",J::object());
  const std::string key=world+":"+std::to_string(dimension)+":"+requestedTarget;
  if(!mapCamera.initialized||mapCamera.key!=key)mapCamera.reset(key,number(pos,"x"),number(pos,"z"));
  if(mapCamera.follow&&worldName=="Selected Bot"&&!selected.empty()){mapCamera.x=number(pos,"x");mapCamera.z=number(pos,"z");}
  x=mapCamera.x;z=mapCamera.z;span=mapCamera.worldSpan(range);size=mapCamera.span(range);
  needsImage=mapData.empty()||mapData.value("overview",false)||!mapData.contains("cells");
  const auto row=std::find_if(worlds.begin(),worlds.end(),[&](const J&entry){return entry.value("key","")==world;});
  const bool recorded=row!=worlds.end()&&std::any_of(arrayMember(*row,"dimensions").begin(),arrayMember(*row,"dimensions").end(),
   [&](const J&d){return d.value("id",-1)==dimension&&d.value("count",0)>0;});
  mapRecordedChunks=0;
  if(row!=worlds.end())for(const auto&d:arrayMember(*row,"dimensions"))if(d.value("id",-1)==dimension)mapRecordedChunks=d.value("count",0);
  if(!recorded&&!selected.empty()&&dimension==selected.value("dimension",0)&&span>145&&!mapFit){
   mapCamera.zoom=range/110;span=mapCamera.worldSpan(range);size=mapCamera.span(range);
  }
  fit=mapFit;
 }
 const int cx=mapChunk(x),cz=mapChunk(z);
 if(fit||(mode==2&&span>145)){
  const int step=1<<std::clamp((int)std::ceil(std::log2(span/416)),0,17);
  const int radius=std::clamp((int)std::ceil(span/(32*step))+2,1,24);
  auto route="/api/desktop/terrain-overview?world="+world+"&dimension="+std::to_string(dimension)+
   "&cx="+std::to_string(cx)+"&cz="+std::to_string(cz)+"&step="+std::to_string(step)+"&radius="+std::to_string(radius);
  auto window=world+":"+std::to_string(dimension)+":"+std::to_string(mapChunk(x/step))+":"+std::to_string(mapChunk(z/step))+":"+std::to_string(step)+":"+std::to_string(radius);
  if(!fit&&window==lastOverview)route+="&rev="+overview.value("rev","");
  auto reply=api(route,{},false);
  if(reply.contains("cells"))overview=reply;
  else overview["players"]=arrayMember(reply,"players");
  lastOverview=window;
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  if(target!=requestedTarget||!localOn["HUDMap"])return;
  mapApiError.clear();
  if(mapFit){
   const auto extent=overview.value("extent",J());
   if(extent.is_object()){
    mapCamera.follow=false;
    mapCamera.x=(number(extent,"minX")+number(extent,"maxX")+1)*8;
    mapCamera.z=(number(extent,"minZ")+number(extent,"maxZ")+1)*8;
    const double scale=std::max(number(extent,"maxX")-number(extent,"minX")+1,number(extent,"maxZ")-number(extent,"minZ")+1)*19;
    mapCamera.zoom=std::clamp(range/scale,.000001,16.);
   }else if(!selected.empty()&&worldName=="Selected Bot"){
    mapCamera.follow=true;mapCamera.zoom=range/104;mapFit=false;
    return;
   }
   mapFit=false;
  }
  mapData=overview;
  mapData["overview"]=true;mapData["world"]=world;mapData["dimension"]=dimension;mapData["pollMs"]=GetTickCount64()-started;
  return;
 }
 // 3D requests up to 6 chunks around the camera target (LOD beyond 3), 4D up to 3 (full detail).
 const int radius=mode==2?std::clamp((size+31)/32,1,3):mode==3?std::clamp((int)std::ceil(orbitDistance*1.4/16),2,6):
  std::clamp((int)std::ceil(orbitDistance*.9/16),1,3);
 const int observer=worldName=="Selected Bot"&&dimension==selected.value("dimension",0)?selected.value("id",0):0;
 const auto data=api(mapFeed.address(world,dimension,cx,cz,radius)+"&bot="+std::to_string(observer),{},false);
 mapFeed.absorb(data);
 if(mode!=2){
  mapMesher.start(hwnd);
  mapMesher.submit(mapFeed.area(cx,cz,radius),meshParams,cx,cz,radius);
 }
 const std::string frame=world+":"+std::to_string(dimension)+":"+std::to_string((int)std::floor(x-size*.5))+":"+
  std::to_string((int)std::floor(z-size*.5))+":"+std::to_string(size)+":"+std::to_string(filter.low)+":"+std::to_string(filter.high)+
  (filter.bedrock?"B":"")+(filter.ceiling?"C":"")+(filter.water?"W":"")+(filter.lava?"L":"")+arrayMember(data,"scopes").dump();
 const bool rebuild=mode==2&&(needsImage||lastFrame!=frame||!arrayMember(data,"chunks").empty());
 auto image=rebuild?mapFeed.image(x,z,size,filter):J();
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 if(target!=requestedTarget||!localOn["HUDMap"]){lastFrame.clear();return;}
 mapRequestRadius=radius;
 if(mode!=2&&mapData.value("overview",false))mapData=J::object();
 if(!image.is_null())mapData=std::move(image);
 else{
  mapData["players"]=arrayMember(data,"players");
  mapData["markers"]=arrayMember(data,"markers");
 }
 mapApiError.clear();
 mapData["status"]=data.value("status",J::object());
 mapData["world"]=world;mapData["dimension"]=dimension;mapData["pollMs"]=GetTickCount64()-started;
 lastFrame=frame;
}

std::thread assistantThread;
std::string assistantStatus;
void streamAssistant(J data,HttpIdentity identity){
 std::string reply,problem;bool complete=false;
 J sources=J::array(),timing=J::object();
 {
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  aiMessages.push_back({{"role","assistant"},{"text",""}});
  while(aiMessages.size()>40)aiMessages.erase(aiMessages.begin());
 }
 try{
  request("/api/desktop/lumis-ai",data,true,&identity,[&](const std::string&line){
   const auto event=J::parse(line,nullptr,false);
   if(event.is_discarded()||!event.is_object())return;
   const auto kind=event.value("type","");
   const auto value=event.value("value",J());
   std::lock_guard<std::recursive_mutex> lock(dataMutex);
   if(kind=="status"&&value.is_string())assistantStatus=value.get<std::string>();
   if(kind=="delta"&&value.is_string()){
    reply+=value.get<std::string>();
    aiMessages.back()["text"]=reply;
   }
   if(kind=="sources"&&value.is_array())sources=value;
   if(kind=="timing"&&value.is_object())timing=value;
   if(kind=="done"&&value.is_string()){reply=value.get<std::string>();complete=true;}
   if(kind=="error"&&value.is_string())problem=value.get<std::string>();
   PostMessage(hwnd,WM_APP+2,0,0);
  });
 }catch(const std::exception&e){problem=e.what();}
 {
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  if(!problem.empty()||!complete)reply+="\n"+(problem.empty()?"回答が中断されました":problem);
  for(const auto&r:sources)if(r.value("url","").rfind("https://",0)==0)reply+="\n"+r.value("title","")+" "+r.value("url","");
  aiMessages.back()["text"]=reply;
  aiBusy=false;
  assistantStatus=timing.contains("totalMs")?"初回 "+std::to_string((int)number(timing,"firstMs"))+"ms / 完了 "+
   std::to_string((int)number(timing,"totalMs"))+"ms":"";
 }
 PostMessage(hwnd,WM_APP+2,0,0);
}
std::mutex kitMutex;
std::deque<J> kitReplies;
void kitReply(const Job &job,J result){
 std::lock_guard<std::mutex> l(kitMutex);
 if(kitReplies.size()>=30)kitReplies.pop_front();
 result["target"]=job.data.at("target");result["op"]=job.data.at("action");kitReplies.push_back(std::move(result));
}
void worker(){ULONGLONG lastPoll=0,lastMap=0,devicePoll=0;while(running){Job job;bool has=false,changed=false;{std::lock_guard<std::mutex>l(jobMutex);if(!jobs.empty()){job=jobs.front();jobs.pop_front();has=true;}}
try{if(has){changed=true;
if(job.kind=="device-server"){
 setAccessServer(job.data.at("server"));
 checkDeviceServer();
 devicePoll=0;
 accessResult("接続先を保存しました。");
}
else if(job.kind=="device-login"){
 devicePoll=GetTickCount64();
 checkDeviceServer();
 const bool active=signInDevice(job.data);
 accessResult(active?"ログインしました。":"");
}
else if(job.kind=="device-logout"){try{api("/api/desktop/logout",J::object());}catch(...){}deviceBearer.clear();csrf.clear();}
else if(job.kind=="admin"){
 devicePoll=GetTickCount64();
 checkDeviceServer();
 const auto key=job.data.value("adminKey","");
 auto reply=api(job.path,job.data);
 adminKey=key;
 if(reply.contains("code")){
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  issuedCode=reply.at("code");
 }
 try{
  auto view=job.path=="/api/device/audit"?std::move(reply):api("/api/device/audit",{{"adminKey",adminKey}});
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  adminView=std::move(view);
 }catch(...){
  accessResult("操作は完了しました。端末一覧は次の更新をお待ちください。");
  continue;
 }
 accessResult(job.path=="/api/device/revoke"?"端末のアクセスを解除しました。":
              job.path=="/api/device/audit"?"管理画面に接続しました。":"コードを発行しました。");
}
else if(job.kind=="off-list"||job.kind=="off-create"){if(job.kind=="off-create")api(job.path,job.data);auto reply=api(job.path,{{"action","offlog"},{"op","list"}});std::lock_guard<std::recursive_mutex> lock(dataMutex);offlineAccounts=reply.at("accounts");
 for(auto it=offPages.begin();it!=offPages.end();){
  auto pending=offSubmitted.find(*it);bool done=false;
  if(pending!=offSubmitted.end())for(auto&a:offlineAccounts)if(str(a,"server")==pending->second.first&&str(a,"id")==pending->second.second&&str(a,"stage")=="ログイン成功"){done=true;break;}
  if(!done){++it;continue;}localDefs.erase(*it);values.erase(*it);offSubmitted.erase(*it);it=offPages.erase(it);
 }}
else if(job.kind=="pilot-use"){auto r=api(job.path,job.data);if(r.value("opened",false)){std::lock_guard<std::recursive_mutex> lock(dataMutex);if(pilotView&&target==job.data["target"]){pilotMouse=false;pilotInventory=true;}}}
else if(job.kind=="inventory-refresh"||job.kind=="inventory-drop"){
 auto result=api(job.path,job.data);
 if(result.contains("bot")){std::lock_guard<std::recursive_mutex> lock(dataMutex);for(auto& b:state["bots"])if(b["id"]==result["bot"]["id"]){b=result["bot"];break;}}
 if(job.kind=="inventory-refresh"&&!result.value("confirmed",false))toast("Showing last inventory; server has not confirmed a refresh");
 else if(job.kind=="inventory-drop")toast(result.value("result","Dropped"));
 lastPoll=0;
}
else if(job.kind=="protocol"){auto result=api(job.path,job.data);toast(result.value("report","Version saved"));lastPoll=0;}
else if(job.kind=="kit"){kitReply(job,api(job.path,job.data));}
else if(job.kind=="builder"){auto result=api(job.path,job.data);MessageBoxW(hwnd,wide(result.value("report","")).c_str(),L"AutoBuilder",MB_OK);}
else if(job.kind=="pilot-input"){auto reply=api(job.path,job.data);std::lock_guard<std::recursive_mutex> lock(dataMutex);if(pilotView&&target==job.data["target"]&&reply.contains("position"))pilotScene["position"]=reply["position"];}
else if(job.kind=="debug"){auto r=api(job.path,job.data);if(!r.contains("report")||!r["report"].is_object())throw std::runtime_error("Update the server to export debug files");std::ofstream file(fs::path(job.savePath),std::ios::binary|std::ios::trunc);if(!file)throw std::runtime_error("Cannot save the debug file here");{
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 const auto now=GetTickCount64();
 const int frames=std::count_if(mapPaintTimes.begin(),mapPaintTimes.end(),[now](auto t){return now-t<1000;});
 r["report"]["client"]={{"version","0.3.49"},{"apiVersion",2},{"width",cw},{"height",ch},{"dpi",GetDpiForWindow(hwnd)},
  {"layout",sv("ClickGUI","Layout Mode","Auto")},{"map",[&]{
   const auto&st=mapRenderer.stats;
   int pending=0,meshes=0;double buildMs=0;std::string meshError;size_t meshQuads=0;
   {std::lock_guard<std::mutex> l(mapMeshes.lock);pending=mapMeshes.pending;meshes=(int)mapMeshes.meshes.size();buildMs=mapMeshes.lastBuildMs;meshError=mapMeshes.error;
    for(const auto&[k,e]:mapMeshes.meshes)if(e.mesh)meshQuads+=e.mesh->quads();}
   const bool gpuMode=sv("HUDMap","View","2D")!="2D";
   return J{{"mode",sv("HUDMap","View","2D")},{"framesLastSecond",frames},{"renderFps",st.fps()},
    {"recordedChunks",mapRecordedChunks},{"renderedChunks",gpuMode?st.renderedChunks:0},{"meshedChunks",meshes},{"meshPending",pending},
    {"meshQuads",meshQuads},{"lastChunkMeshMs",buildMs},{"meshError",meshError},{"cachedColumns",mapFeed.cachedColumns()},
    {"requestRadiusChunks",mapRequestRadius},
    {"playerMarkerCount",mapPlayerHits.size()},{"playersFromApi",arrayMember(mapData,"players").size()},
    {"gpuRenderer",st.renderer},{"gpuCacheBytes",st.cacheBytes},{"gpuCachedChunks",st.cachedChunks},{"gpuQuads",st.quads},
    {"renderMs",st.renderMs},{"uploadMs",st.uploadMs},{"renderErrors",st.errors},{"lastRenderError",st.error},
    {"camera",{{"x",mapOrbit.tx},{"y",mapOrbit.ty},{"z",mapOrbit.tz},{"yaw",mapOrbit.yaw},{"pitch",mapOrbit.pitch},{"distance",mapOrbit.distance}}},
    {"section",sv("HUDMap","Section","Off")},
    {"updateMs",mapData.value("pollMs",0)},{"overview",mapData.value("overview",false)},
    {"apiFailures",mapApiFailures},{"apiError",mapApiError},{"renderFailures",mapRenderFailures},{"gpuFallback",mapRenderError},
    {"terrain",mapData.value("status",J::object())}};
  }()},
  {"piano",pianoStats()},{"render",[&]{J ph=J::object();const double now=pianoNowMs();for(auto&[name,v]:frameStats.phases)ph[name]={{"lastMs",std::round(v.last*100)/100},{"avgMs",std::round(v.avg*100)/100},{"p95Ms",std::round(v.p95()*100)/100},{"maxMs",std::round(v.max*100)/100},{"count",v.count}};
   PROCESS_MEMORY_COUNTERS pmc{};pmc.cb=sizeof(pmc);GetProcessMemoryInfo(GetCurrentProcess(),&pmc,sizeof(pmc));
   return J{{"fps",frameStats.fps(now)},{"worstGapMs",std::round(frameStats.worstGap())},{"phases",ph},{"workingSetMB",(int)(pmc.WorkingSetSize/1048576)},{"gdiObjects",GetGuiResources(GetCurrentProcess(),GR_GDIOBJECTS)},
    {"background",localOn["Wallpaper"]?sv("Wallpaper","Background","Image"):"Off"},{"shader",bv("ClickGUI","Shader",false)?sv("ClickGUI","Shader Mode","Flow"):"Off"},{"layoutStyle",sv("ClickGUI","Layout Style","Columns")},{"customTitleBar",customFrameOn},
    {"note","phases in ms per frame; guiLayer is redrawn only when the GUI changed, piano/overlay every frame"}};}()},{"midClickEnabled",state.value("midClickEnabled",false)},{"midClickConfigSaveError",midClickConfigError},{"localConfigSaveError",localConfigSaveError}};
 }file<<r["report"].dump(2)<<"\n";file.close();if(!file)throw std::runtime_error("Debug file could not be saved completely");toast("Debug file saved");}
else if(job.kind=="readlog"){
 auto reply=api(job.path,job.data);std::lock_guard<std::recursive_mutex>lock(dataMutex);
 if(job.data.value("target","")==target)logReports[job.module]=reply["report"];
}
else if(job.kind=="msbrowser"){auto r=api(job.path,job.data);auto b=r["authentication"]["browser"];if(!b.is_object())throw std::runtime_error("Server update required for browser sign-in");b["target"]=job.data["target"];PostMessage(hwnd,WM_APP+4,0,reinterpret_cast<LPARAM>(new J(std::move(b))));lastPoll=0;}
else if(job.kind=="refresh-catalog"){
 auto reply=api(job.path,{},false);
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 if(reply.contains("catalog")&&reply["catalog"].is_object())catalog=reply["catalog"];
 const bool missing=std::any_of(combatCatalogNames.begin(),combatCatalogNames.end(),combatCatalogMissing);
 toast(missing?"サーバーの更新が未反映です":"機能一覧を更新しました",missing);
 lastPoll=0;changed=true;
}
else if(job.kind=="friend-load"||job.kind=="friend-settings"){
 const auto reply=api(job.path,job.data,job.kind!="friend-load");
 const auto config=reply.at("settings");
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 values["MidClick"]={{"Enabled",config.value("enabled",false)},{"Message",config.value("message",false)},
  {"Prefix",config.value("prefix","[LumisBot]")},{"Add Message",config.value("addMessage","")},{"Remove Message",config.value("removeMessage","")}};
 state["midClickEnabled"]=config.value("enabled",false);
 if(job.kind=="friend-settings"){
  midClickSaving=false;midClickConfigError.clear();persist();
  toast(config.value("enabled",false)?"MidClick ON":"MidClick OFF");
 }
}
else if(job.kind=="friend-marker"){
 const auto result=api(job.path,job.data);
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 for(auto&row:mapData["players"])if(row.value("name","")==job.data.value("name",""))row["relation"]=result.value("added",false)?"friend":"neutral";
 toast(result.value("result","Friend List updated")+(result.value("notification","")=="queued"?" · Message queued":""));
 lastPoll=0;
}
else if(job.kind=="scope"){
 auto r=api(job.path,job.data);
 if(r.value("removed",false))toast("Scope deleted");
 else toast(std::string(r.value("updated",false)?"Scope updated":"Scope saved")+" · "+std::to_string(r.value("scopes",0))+" saved");
 lastPoll=0;
}
else if(job.kind=="survey"){
 auto r=api(job.path,job.data);
 toast(r.value("state","Updated")+" "+r.value("reason",""));
 lastPoll=0;
}
else if(job.kind=="ai-clear"){
 api(job.path,job.data);
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 if(!aiBusy)aiMessages.clear();
}
else if(job.kind=="assistant"){
 if(assistantThread.joinable())assistantThread.join();
 HttpIdentity identity;
 {std::lock_guard<std::mutex> lock(networkConfigMutex);identity={base,deviceBearer,sessionCookie,csrf};}
 {std::lock_guard<std::recursive_mutex> lock(dataMutex);assistantStatus="Thinking";}
 assistantThread=std::thread(streamAssistant,job.data,std::move(identity));
}

else{auto r=api(job.path,job.data);{std::lock_guard<std::recursive_mutex>l(dataMutex);if(r.contains("desktopModules"))state["desktopModules"]=r["desktopModules"];bool newer=false;{std::lock_guard<std::mutex>q(jobMutex);for(auto&j:jobs)if(j.module==job.module)newer=true;}if(!newer&&!job.module.empty()){optimistic.erase(job.module);if(!r.value("ok",true))moduleErrors[job.module]=r.value("result","Action failed").substr(0,300);else moduleErrors.erase(job.module);}}
toast(r.value("ok",true)&&!job.module.empty()?job.module+(job.data.contains("enabled")&&job.data["enabled"].is_boolean()?(job.data["enabled"].get<bool>()?" was enabled":" was disabled"):" was updated"):r.value("result",r.value("ok",true)?"Updated":"Action failed"),!r.value("ok",true));if(job.kind=="inventory-drop"||job.kind=="account"||job.kind=="auth"||job.kind=="form")lastPoll=0;}}
#ifdef ASIRA_ADMIN
if(!adminKey.empty()&&GetTickCount64()-devicePoll>=5000){
 devicePoll=GetTickCount64();changed=true;auto view=api("/api/device/audit",{{"adminKey",adminKey}});
 std::lock_guard<std::recursive_mutex> lock(dataMutex);adminView=std::move(view);changed=true;
}
#else
if(autoDeviceLogin&&GetTickCount64()-devicePoll>=(ready?600000:5000)){
 devicePoll=GetTickCount64();changed=true;const auto wasReady=ready.load();if(signInDevice(nullptr)&&!wasReady)accessResult();
}
#endif

if(ready&&GetTickCount64()-lastPoll>2000){
 changed=true;lastPoll=GetTickCount64();auto r=api("/api/desktop/state",{},false);
 bool refresh=false;
 {
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  state=r;csrf=r.value("csrf",csrf);
  refresh=r.value("combatCatalogReady",false)&&std::any_of(combatCatalogNames.begin(),combatCatalogNames.end(),combatCatalogMissing);
  if(offlogView)enqueue("/api/desktop/control",{{"action","offlog"},{"op","list"}},"off-list");
 }
 if(refresh){
  auto reply=api("/api/desktop/catalog",{},false);
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  if(reply.contains("catalog")&&reply["catalog"].is_object()){catalog=reply["catalog"];loadValues();}
 }
}
if(ready&&!has)tickLocalLyrics();
if(ready&&pilotView&&job.kind!="pilot-input"&&GetTickCount64()-lastMap>500){
 lastMap=GetTickCount64();std::string id;{std::lock_guard<std::recursive_mutex> lock(dataMutex);id=target;}
 auto scene=api("/api/desktop/pilot-scene?packed=1&target="+id,{},false);
 std::lock_guard<std::recursive_mutex> lock(dataMutex);if(pilotView&&target==id){pilotScene=std::move(scene);++pilotRevision;changed=true;}
}
if(ready&&!pilotView&&GetTickCount64()-lastMap>=500){
 lastMap=GetTickCount64();
 try{pollHudMap();}
 catch(const std::exception&e){
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  mapApiFailures++;mapApiError=e.what();
 }
 changed=true;
}
 }catch(std::exception&e){
 if(job.kind=="kit")kitReply(job,{{"error",e.what()}});
 if(job.kind=="friend-settings"){
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  midClickSaving=false;midClickConfigError=e.what();
  values["MidClick"]["Enabled"]=state.value("midClickEnabled",false);
 }
 if(job.kind=="device-login"||job.kind=="admin"||job.kind=="device-server"||!ready){
  accessResult(deviceError(e.what()),true);
  if((job.kind=="admin"||!has)&&std::string(e.what()).find("管理キーが無効")!=std::string::npos){
   adminKey.clear();std::lock_guard<std::recursive_mutex> lock(dataMutex);adminView=J::object();issuedCode.clear();
  }
 }else toast(deviceError(e.what()),true);
 if(job.kind=="form"){std::lock_guard<std::recursive_mutex>l(dataMutex);formSent.erase(job.data.value("token",""));}if(job.kind=="assistant"){std::lock_guard<std::recursive_mutex>l(dataMutex);aiBusy=false;aiAutoScroll=true;aiMessages.push_back({{"role","assistant"},{"text",e.what()}});}if(!job.module.empty()){std::lock_guard<std::recursive_mutex>l(dataMutex);optimistic.erase(job.module);moduleErrors[job.module]=e.what();}if(std::string(e.what()).rfind("HTTP 401",0)==0||std::string(e.what()).find("DESKTOP_LOCKED")!=std::string::npos){ready=false;stage=0;PostMessage(hwnd,WM_APP+1,0,0);}}
if(changed)PostMessage(hwnd,WM_APP+2,0,0);std::this_thread::sleep_for(std::chrono::milliseconds(60));}}
float clipTop=-10000,clipBottom=10000;
void box(Graphics&g,float x,float y,float w,float h,Color c,float radius=4){if(w<=0||h<=0||y+h<clipTop||y>clipBottom)return;radius=std::min(radius,std::min(w,h)/2);if(drawOpacity<1)c=Color((BYTE)(c.GetAlpha()*drawOpacity),c.GetRed(),c.GetGreen(),c.GetBlue());SolidBrush b(c);if(radius<=0){g.FillRectangle(&b,x,y,w,h);return;}GraphicsPath p;p.AddArc(x,y,radius*2,radius*2,180,90);p.AddArc(x+w-radius*2,y,radius*2,radius*2,270,90);p.AddArc(x+w-radius*2,y+h-radius*2,radius*2,radius*2,0,90);p.AddArc(x,y+h-radius*2,radius*2,radius*2,90,90);p.CloseFigure();g.FillPath(&b,&p);}
std::map<std::pair<std::wstring,int>,std::unique_ptr<Font>>fontCache;
bool loadFontFile(const std::wstring& path,bool select){PrivateFontCollection selectedFont;if(selectedFont.AddFontFile(path.c_str())!=Ok||privateFonts->AddFontFile(path.c_str())!=Ok)return false;AddFontResourceExW(path.c_str(),FR_PRIVATE,0);int n=selectedFont.GetFamilyCount(),found=0;if(n<1)return false;auto families=std::make_unique<FontFamily[]>(n);selectedFont.GetFamilies(n,families.get(),&found);wchar_t name[LF_FACESIZE]={};if(!found)return false;families[found-1].GetFamilyName(name);customFontFamily=name;privateFontNames.insert(customFontFamily);for(auto& d:localDefs["ClickGUI"])if(d[0]=="Font"){if(std::find(d[3].begin(),d[3].end(),utf(customFontFamily))==d[3].end())d[3].push_back(utf(customFontFamily));}if(select)values["ClickGUI"]["Font"]=utf(customFontFamily);prefs["fontFile"]=utf(path);fontCache.clear();return true;}
void txt(Graphics&g,std::string text,float x,float y,float w,float h,Color c,float size=12){if(w<=0||h<=0||y+h<clipTop||y>clipBottom)return;float fontScale=(float)std::clamp(nv("ClickGUI","Font Size",12)/12,.75,1.5);size*=fontScale;if(drawOpacity<1)c=Color((BYTE)(c.GetAlpha()*drawOpacity),c.GetRed(),c.GetGreen(),c.GetBlue());auto renderFont=fontName;auto unicode=wide(text);if(fontName==L"Mojangles"&&std::any_of(unicode.begin(),unicode.end(),[](wchar_t c){return c>=0x2e80;}))renderFont=L"Segoe UI";auto key=std::make_pair(renderFont,(int)std::round(size*10));if(fontCache.size()>128)fontCache.clear();auto&f=fontCache[key];if(!f){f=std::make_unique<Font>(renderFont.c_str(),size,FontStyleRegular,UnitPixel,privateFontNames.count(renderFont)?privateFonts.get():nullptr);if(f->GetLastStatus()!=Ok)f=std::make_unique<Font>(L"Segoe UI",size,FontStyleRegular,UnitPixel);}SolidBrush b(c);StringFormat fmt;if(h<=26)fmt.SetFormatFlags(StringFormatFlagsNoWrap);fmt.SetTrimming(StringTrimmingEllipsisCharacter);g.DrawString(unicode.c_str(),(INT)unicode.size(),f.get(),RectF(x,y,w,h),&fmt,&b);}
void txtRight(Graphics&g,const std::string&text,float x,float y,float w,float h,Color c,float size){auto saved=g.Save();auto ws=wide(text);float fs=std::clamp(nv("ClickGUI","Font Size",12)/12,.75,1.5);Font f(fontName.c_str(),size*fs,FontStyleRegular,UnitPixel,privateFontNames.count(fontName)?privateFonts.get():nullptr);StringFormat fmt;fmt.SetFormatFlags(StringFormatFlagsNoWrap);fmt.SetAlignment(StringAlignmentFar);SolidBrush b(c);g.DrawString(ws.c_str(),(INT)ws.size(),&f,RectF(x,y,w,h),&fmt,&b);g.Restore(saved);}

void hit(float x,float y,float w,float h,std::string type,std::string m="",std::string k="",J data=nullptr){float top=std::max(y,clipTop),bottom=std::min(y+h,clipBottom);if(bottom>top)hits.push_back({x,top,w,bottom-top,std::move(type),std::move(m),std::move(k),std::move(data)});}
bool isOpen(std::string m){return std::find(opened.begin(),opened.end(),m)!=opened.end();}
bool hasSettings(const std::string&m){if(combatCatalogModule(m)||!settingsFor(m).empty())return true;static std::set<std::string>extra={"ServerForms","MicrosoftLogin","AccountAdd","AccountEdit","RecoveryLog","KillLog","Friendlist","EnemyList","Config","Activity","ChatQueue","Inventory","Wallpaper"};return extra.count(m);}
void toggleOpen(std::string m){if(!hasSettings(m))return;if(!expansion.count(m))expansion[m]=isOpen(m)?1.f:0.f;auto it=std::find(opened.begin(),opened.end(),m);if(it!=opened.end())opened.erase(it);else{if(opened.size()>=2){auto old=opened.front();if(!expansion.count(old))expansion[old]=1;opened.pop_front();}opened.push_back(m);}tweening=true;tweenTick=GetTickCount64();}
void inlineButton(Graphics&g,std::string text,float x,float y,float w,std::string action,std::string m="",std::string k="",J data=nullptr){if(!ready){bool over=loginPointerX>=x&&loginPointerX<x+w&&loginPointerY>=y&&loginPointerY<y+30;box(g,x,y,w,30,over?Color(255,132,93,167):Color(255,102,73,136),5);Pen edge(Color(over?220:100,192,155,224),1);g.DrawRectangle(&edge,x,y,w,30.f);txt(g,text,x+12,y+7,w-24,22,Color(255,247,240,255),12);hit(x,y,w,30,action,m,k,data);if(!hits.empty())hits.back().caption=text;return;}{const auto style=sv("ClickGUI","Button Style","Filled");const float r=std::min(8.f,(float)nv("ClickGUI","Corner Radius",4)*.75f);if(style=="Outline"){box(g,x,y,w,23,theme("Field",40),r);Pen edge(theme("Accent",170),1);g.DrawRectangle(&edge,x+.5f,y+.5f,w-1,22.f);}else if(style=="Ghost")box(g,x,y,w,23,theme("Accent",34),r);else box(g,x,y,w,23,theme("Field",130),r);}txt(g,text,x+6,y+4,w-10,19,theme("Text"),11);hit(x,y,w,23,action,m,k,data);if(!hits.empty())hits.back().caption=text;}
#include "descriptions-ja.h"
#include "descriptions-detail.h"

std::string hoverDescription(const Hit&h,bool english){
 const auto find=[&](const std::string&id)->std::string{
  const auto item=detailedHelp.find(id);
  if(item==detailedHelp.end())return {};
  return english&&!item->second[1].empty()?item->second[1]:item->second[0];
 };
 if(const auto help=find("@"+h.type+"/"+h.m);!help.empty())return help;
 if(const auto help=find("@"+h.type+"/"+h.k);!help.empty())return help;
 if(const auto help=find("@"+h.type);!help.empty())return help;
 if(const auto help=find(h.m+(h.k.empty()?"":"/"+h.k));!help.empty())return help;
 if(const auto help=find("*/"+h.k);!help.empty())return help;
 return description(h.m,h.k);
}
void drawDescriptions(Graphics&g){
 if(!ready||!bv("ClickGUI","Description",true)||!hoverValid||GetTickCount64()-hoverAt<380||editWnd||picker.open||choice.open)return;
 // v0.3.49: no description boxes over the Piano HUD (they covered the keys); help is the "?" button and the settings
 if(hoverHit.m=="Piano"&&(hoverHit.type=="piano-key"||hoverHit.type=="hud"||hoverHit.type=="piano"||hoverHit.type=="block"))return;
 const bool english=sv("ClickGUI","Language")=="English";
 const auto&m=hoverHit.m;const auto&key=hoverHit.k;
 std::string detail=hoverDescription(hoverHit,english);
 if(detail.empty())return;
 if(!key.empty()&&hoverHit.caption.empty()){
  for(const auto&f:settingsFor(m)){
   if(f.size()<3||f[0]!=key)continue;
   detail+=english?"\nDefault: ":"\n初期値: ";
   detail+=f[2].is_boolean()?(f[2].get<bool>()?"ON":"OFF"):f[2].is_string()?f[2].get<std::string>():f[2].dump();
   if(f[1]=="range"&&f.size()>=5)detail+=(english?" · Range ":" · 範囲 ")+f[3].dump()+"–"+f[4].dump();
   break;
  }
 }
 const auto text=wide((!hoverHit.caption.empty()?hoverHit.caption:key.empty()?label(m):key)+"\n"+detail);
 const Font font(L"Segoe UI",11,FontStyleRegular,UnitPixel);
 RectF bounds;
 g.MeasureString(text.c_str(),(int)text.size(),&font,RectF(0,0,310,178),&bounds);
 const float width=std::clamp(bounds.Width+15,80.f,324.f),height=std::clamp(bounds.Height+14,28.f,192.f);
 const float right=cw/(float)guiScale,bottom=ch/(float)guiScale;
 const float x=std::clamp(hoverX+12,4.f,std::max(4.f,right-width-4)),y=std::clamp(hoverY+17,4.f,std::max(4.f,bottom-height-4));
 box(g,x,y,width,height,theme("Panel",(int)(nv("ClickGUI","Tooltip Opacity",92)*2.55)),5);
 SolidBrush brush(theme("Text"));
 g.DrawString(text.c_str(),(int)text.size(),&font,RectF(x+7,y+6,width-14,height-8),nullptr,&brush);
 hoverShown=true;
}
void drawNotifications(Graphics&g,float W,float H){notificationsVisible=false;if(!ready||!localOn["Notification"])return;float duration=nv("Notification","Duration",3),width=std::min(W-20,(float)nv("Notification","Width",300)),fade=nv("Notification","Fade Out",300)/1000.f;int limit=nv("Notification","Maximum",3);auto now=GetTickCount64();float y=H-14;std::lock_guard<std::mutex>l(toastMutex);while(!noticeQueue.empty()&&now-noticeQueue.front().at>(ULONGLONG)(duration*1000))noticeQueue.pop_front();int count=0;for(auto it=noticeQueue.rbegin();it!=noticeQueue.rend()&&count<limit;++it){if(it->error?!bv("Notification","Errors",true):!bv("Notification","Success",true))continue;float age=(now-it->at)/1000.f;if(age>duration)continue;float alpha=asira::notificationAlpha(age,duration,fade);y-=65;float x=W-width-14;box(g,x,y,width,57,color(sv("Notification","Background","#211d2b"),(int)(nv("Notification","Opacity",95)*2.55*alpha)),3);std::string text=it->text;std::replace(text.begin(),text.end(),'\n',' ');if(text.size()>200)text=text.substr(0,197)+"...";txt(g,text,x+11,y+9,width-22,39,Color((BYTE)(255*alpha),it->error?240:229,it->error?152:224,it->error?157:238),10.5);if(bv("Notification","Progress Bar",true))box(g,x,y+55,width*asira::notificationProgress(age,duration),2,color(sv("Notification","Accent","#ad94d9"),(int)(255*alpha)),0);count++;notificationsVisible=true;}}
float drawField(Graphics&g,std::string m,const J&d,float x,float y,float w){std::string name=d[0],type=d[1];bool multi=name=="Sheet Text"||name=="Lyric Lines"||name=="Join"||name=="Leave"||name=="Chat"||name=="Allowed Players"||name=="Map Players";float h=type=="text"?(multi?78:43):33;if(y+h<clipTop||y>clipBottom)return y+h+4;auto v=m=="MidClick"&&name=="Enabled"?J(state.value("midClickEnabled",false)):value(m,name,d[2]);hit(x,y,w,h,"setting-info",m,name);if(type!="checkbox")txt(g,(m=="Spam"||m=="TellSpam")&&name=="Interval"?"Interval (s)":name,x,y,type=="range"?w-36:w-6,16,theme("Text"),type=="range"?8.5:10.5);
if(type=="checkbox"){bool enabled=v.is_boolean()&&v.get<bool>();if(enabled)box(g,x-3,y,w+6,h-3,theme("On Fill",135),0);txt(g,name,x+3,y+7,w-9,20,theme(enabled?"Text":"Off Text"),11.5);hit(x-3,y,w+6,h,"check",m,name);}

else if(type=="range"){double lo=d[3],hi=d[4],n=v.is_number()?v.get<double>():lo;std::string ntext=std::to_string(n);while(ntext.size()&&ntext.back()=='0')ntext.pop_back();if(ntext.size()&&ntext.back()=='.')ntext.pop_back();if(m=="CrystalAura"&&name=="SelfDamage"&&n>=hi)ntext="MAX";txtRight(g,ntext,x+w-34,y,34,18,theme("Accent"),9);box(g,x,y+22,w,3,theme("Field",180),0);float t=(float)((n-lo)/(hi-lo));box(g,x+std::clamp(t,0.f,1.f)*(w-8),y+18,8,10,theme("Accent"),2);hit(x,y+13,w,20,"range",m,name,d);}
else if(type=="select"){box(g,x,y+15,w,16,theme("Field",(int)(nv("ClickGUI","Field Alpha",20)*2.55)),2);txt(g,v.is_string()?v.get<std::string>():v.dump(),x+3,y+16,w-14,16,theme("Text"),10.5);txt(g,"›",x+w-12,y+14,10,18,theme("Accent"),12);hit(x,y+13,w,20,"select",m,name,d[3]);}
else if(type=="color"){box(g,x+w-23,y,20,15,color(v.is_string()?v.get<std::string>():"#ffffff"),2);hit(x,y,w,h,"color",m,name);}
else{box(g,x,y+17,w,multi?56:21,theme("Field",(int)(nv("ClickGUI","Field Alpha",20)*2.55)),2);std::string text=v.is_string()?v.get<std::string>():v.dump();if((!offCreateRealm(m).empty()||m=="Login")&&(name=="Password"||name=="Confirm"||name=="Admin Key"||name=="Invite or renewal code"))text=std::string(text.size(),'*');if(!(editWnd&&editing.m==m&&editing.k==name))txt(g,text,x+4,y+19,w-8,multi?52:19,theme("Text"),11);hit(x,y+17,w,multi?56:22,"text",m,name);}
return y+h+4;}
std::vector<J*> bots(){std::vector<J*>a;for(auto&b:state["bots"])if(selectedBot(b))a.push_back(&b);return a;}
void drawItem(Graphics&g,const J&item,float x,float y,float size){std::string n=str(item,"name");if(n.rfind("minecraft:",0)==0)n=n.substr(10);auto&items=atlasInfo["items"];if(atlas&&items.contains(n)){int sx=items[n].value("x",0),sy=items[n].value("y",0);g.DrawImage(atlas.get(),RectF(x,y,size,size),(REAL)sx,(REAL)sy,32,32,UnitPixel);}else if(!n.empty())txt(g,n.substr(0,3),x,y,size,size,theme("Off Text"),8);double count=number(item,"count");if(count>1)txt(g,std::to_string((int)count),x+size-13,y+size-11,18,14,Color(255,255,255),9);}
bool inventoryPage=false;J inventoryChoice=J::object();
float drawInventory(Graphics&g,float x,float y,float w,bool hot=false){for(auto* bp:bots()){auto&b=*bp;txt(g,"[BOT"+std::to_string(b.value("id",0))+"] "+str(b,"name"),x,y,w,18,theme("Text"),10);y+=19;auto arr=b.value("inventory",J::array());int count=hot?std::min(9,(int)arr.size()):(int)arr.size();float cell=w/9;for(int i=0;i<count;i++){int row=i/9,col=i%9;box(g,x+col*cell,y+row*(cell+2),cell-1,cell,theme(arr[i].value("selected",false)?"Accent":"Field",90),1);drawItem(g,arr[i],x+col*cell+1,y+row*(cell+2)+1,cell-3);if(arr[i].value("count",0)>0&&b.value("connected",false))hit(x+col*cell,y+row*(cell+2),cell-1,cell,"inventory-pick",std::to_string(b.value("id",0)),"",arr[i]);}y+=std::ceil(count/9.f)*(cell+2)+8;if(!hot){txt(g,"Armor / Offhand",x,y,w,16,theme("Off Text"),10);y+=17;auto gear=b.value("armor",J::array());gear.push_back(b.value("offhand",J::object()));int i=0;for(auto&a:gear){drawItem(g,a,x+(i++)*25,y,23);}y+=27;}}return y;}
bool hiddenShaderSetting(const std::string&k){static const std::set<std::string>hidden={"Shader Border","Shader Border Alpha","Shader Border Width","Outline Core","Outline Smooth","Inner Edges","Rainbow","Gradient","Shader Spacing","Shader Width"};return hidden.count(k);}

#include "server-forms-ui.h"
#include "nuke-status-ui.h"
#include "piano-hud.h"
float drawSettings(Graphics&g,std::string m,float x,float y,float w){
if(m!="Lyrics"&&combatCatalogMissing(m)){
 txt(g,"サーバー側にこの機能がありません。更新を反映してください。",x,y,w,64,Color(255,236,150,156),10);
 inlineButton(g,"機能一覧を再取得",x,y+66,w,"refresh-catalog");
 return y+94;
}
if(m=="ServerForms")return y+drawServerForms(&g,x,y,w);uiPhase="module-settings";const J& ds=settingsFor(m);for(auto&d:ds){std::string k=d[0];if(m=="ClickGUI"&&hiddenShaderSetting(k))continue;y=drawField(g,m,d,x,y,w);}
if(!offCreateRealm(m).empty()){
 inlineButton(g,"Create",x,y,w,"off-submit",m);y+=29;
 if(m==offCreateName(offCreateRealm(m))){inlineButton(g,"Save Numbered IDs",x,y,w,"off-profiles",m);y+=29;}
 else{inlineButton(g,"Close Page",x,y,w,"off-close",m);y+=29;}
 std::string status="入力待ち";for(auto& a:offlineAccounts)if(str(a,"server")==offCreateRealm(m)&&str(a,"id")==sv(m,"Username"))status=str(a,"stage","待機中");
 txt(g,status,x,y,w,48,theme("Text"),10);y+=50;
}
if(m=="NukerPlus"||m=="StairsNuker"){for(auto op:{"Start","Stop","Stats"}){inlineButton(g,op,x,y,w,"mining-job",m+"|"+op);y+=28;}}
if(m=="Nuke"||m=="NukerPlus"||m=="StairsNuker"){inlineButton(g,"TeamMode",x,y,w,"module","TeamMode");y+=28;if(localOn["TeamMode"])y=drawSettings(g,"TeamMode",x,y,w);inlineButton(g,"Nuke Debug Log",x,y,w,"module","NukeDebug");y+=28;y+=drawNukeStatus(&g,x,y,w);}
auto btn=[&](std::string text,std::string a,std::string k="",J d=nullptr){inlineButton(g,text,x,y,w,a,m,k,d);y+=28;};
if(m=="Friendlist"||m=="EnemyList"){btn("+ Add MCID","relation","add");for(auto&n:arrayMember(state,m=="Friendlist"?"friends":"enemies")){txt(g,n.get<std::string>(),x,y,w-22,22,theme("Text"),11);inlineButton(g,"×",x+w-22,y,22,"relation",m,"remove",n);y+=26;}}

if(m=="Connect")btn("Save server","server");
if(m=="TeamMode"){
 btn("Create team","teamcreate");
 for(const auto&team:arrayMember(state,"miningTeams")){
  std::string members;for(const auto&id:arrayMember(team,"members"))members+=(members.empty()?"":", ")+id.dump();
  txt(g,"Bots "+members,x,y,w-28,23,theme("Text"),10);
  inlineButton(g,"X",x+w-26,y,26,"teamdelete",m,str(team,"id"));y+=28;
 }
}
if(m=="RecoveryLog"||m=="KillLog"){
 btn("Refresh","module",m);
 if(m=="RecoveryLog")btn("Export JSON","exportrecovery");
 auto report=logReports.value(m,J::object());
 int rendered=0;
 for(const auto&entry:arrayMember(report,"rows")){
  if(rendered++>=35)break;
  txt(g,entry.get<std::string>(),x,y,w,53,theme("Text"),10);y+=55;
 }
 if(!rendered){txt(g,"No events",x,y,w,22,theme("Off Text"),10);y+=25;}
}
if(m=="GroupCreate"){for(auto&b:arrayMember(state,"bots")){int id=b.value("id",0);btn(std::string(groupDraft.count(id)?"[x] ":"[ ] ")+str(b,"name"),"groupmember",std::to_string(id));}btn("Create group","groupcreate");}
if(m=="AccountAdd")btn("+ Add account","accountadd");
if(m=="AccountEdit"){btn("Change account","rename");btn("Microsoft login","auth");btn("Delete account","delete");}
if(m=="Config"){txt(g,"Drop JSON anywhere to import",x,y,w,32,theme("Off Text"),10);y+=34;btn("Save","export");btn("Load","import");btn("New","newconfig");btn("Open config folder","configfolder");}
if(m=="MicrosoftLogin"){for(auto*bp:bots()){auto&b=*bp;txt(g,str(b,"name"),x,y,w,18,theme("Text"),10);y+=20;const auto auth=b.find("authentication");if(auth!=b.end()&&auth->is_object()&&auth->contains("code")&&(*auth)["code"].is_object()){auto code=str((*auth)["code"],"value");txt(g,code.empty()?"Waiting for sign-in code":code,x,y,w,36,theme("Accent"),14);y+=38;inlineButton(g,"Copy code",x,y,w,"mscopy",code);y+=28;inlineButton(g,"Open Microsoft sign-in",x,y,w,"mslink",code,std::to_string(b.value("id",0)));y+=28;}else{txt(g,auth!=b.end()&&auth->is_object()?str(*auth,"state","Waiting for sign-in code"):"Waiting for sign-in code",x,y,w,32,theme("Off Text"),10);y+=34;}if(auth!=b.end()&&auth->is_object()){txt(g,"Verified: "+str(*auth,"profile","not yet verified"),x,y,w,34,theme("Off Text"),10);y+=36;auto conn=auth->find("connection");if(conn!=auth->end()&&conn->is_object()){txt(g,str(*conn,"phase","Not connected"),x,y,w,38,theme("Off Text"),10);y+=40;auto error=str(*conn,"error",str(*auth,"error"));if(!error.empty()){txt(g,error,x,y,w,90,Color(255,239,150,156),10);y+=92;}}}}inlineButton(g,"Fresh Microsoft login",x,y,w,"refreshauth");y+=28;inlineButton(g,"Email code sign-in",x,y,w,"msbrowser");y+=28;}
if(m=="Activity"){for(auto* bp:bots())if(auto&b=*bp;b.contains("authentication")&&b["authentication"].contains("code")&&b["authentication"]["code"].is_object()){txt(g,"BOT"+std::to_string(b.value("id",0))+" Code: "+str(b["authentication"]["code"],"value"),x,y,w,32,theme("Text"),11);y+=34;inlineButton(g,"Open Microsoft link",x,y,w,"mslink",str(b["authentication"]["code"],"value"),std::to_string(b.value("id",0)));y+=28;}std::lock_guard<std::mutex>hl(toastMutex);int i=0;for(auto it=history.rbegin();it!=history.rend()&&i<12;++it,++i){txt(g,*it,x,y,w,30,theme("Off Text"),9);y+=33;}}
if(m=="ChatQueue"){btn("Clear queue","queueclear");for(auto* bp:bots()){auto&b=*bp;txt(g,"BOT"+std::to_string(b.value("id",0))+"  waiting "+std::to_string(b.value("chatQueue",J::object()).value("pending",0)),x,y,w,18,theme("Text"),11);y+=21;}}
if(m=="Xbox Friends"){
 auto social=state.value("xboxFriends",J::object()).value(target,J::object());
 auto status=str(social,"status");
 txt(g,status,x,y,w,42,theme("Text"),10);y+=44;
 inlineButton(g,"Save",x,y,w,"xbox-friends","save");y+=28;
 txt(g,"Xbox: "+str(social,"presence","Unknown"),x,y,w,20,theme("Off Text"),10);y+=22;
 inlineButton(g,"Refresh Worlds",x,y,w,"xbox-friends","refresh");y+=28;
 for(const auto& world:arrayMember(social,"worlds")){
  txt(g,str(world,"host")+" / "+str(world,"relation"),x,y,w,22,theme("Off Text"),10);y+=24;
  inlineButton(g,str(world,"name","Minecraft World"),x,y,w,"xbox-friends","join",str(world,"id"));y+=28;
 }
 inlineButton(g,"Join World",x,y,w,"xbox-friends","join");y+=28;
}
if(m=="Lyrics"){
 if(localLyricsMode()||localLyrics.active){
  auto progress=localLyrics.active?("Bot"+localLyrics.bot+" • "+std::to_string(localLyrics.next)+"/"+std::to_string(localLyrics.lines.size())):"PCから順番に送信";
  txt(g,progress,x,y,w,22,theme("Off Text"),10);y+=26;
 }
 inlineButton(g,"Start",x,y,w,"lyrics","Start");y+=28;
 inlineButton(g,"Stop",x,y,w,"lyrics","Stop");y+=28;
}
if(m=="ClickGUI"){inlineButton(g,"Reset Layout",x,y,w,"layout-reset");y+=28;}
if(m=="FastCrossbow"){
 std::string line="Select a connected bot",counts="Sent 0  Confirmed 0  Arrows 0  Hits 0",rate="";
 for(auto &row:state["desktopModules"])if(target=="all"||target==std::to_string(row.value("id",0))){
  auto s=row.value("bow",J::object());
  line="Bot "+std::to_string(row.value("id",0))+"   "+str(s,"phase","idle");
  // v0.3.48: shots sent / shots confirmed by an owned arrow / all arrows / hurt notices, and the best second
  counts="Sent "+std::to_string(s.value("requests",0))+"  Confirmed "+std::to_string(s.value("confirmed",0))+"  Arrows "+std::to_string(s.value("arrows",0))+"  Hits "+std::to_string(s.value("hits",0));
  rate="Now "+std::to_string(s.value("perSecond",0))+"/s   Best "+std::to_string(s.value("best",0))+"/s (confirmed)";break;
 }
 txt(g,line,x+5,y,w-10,20,theme("Text"),10);y+=21;txt(g,counts,x+5,y,w-10,20,theme("Off Text"),10);y+=21;txt(g,rate,x+5,y,w-10,20,theme("Off Text"),10);y+=21;
}
if(m=="AutoCreateKit"){inlineButton(g,"Open Kit Studio",x,y,w,"kit-open","open");y+=28;}
if(m=="Piano"){y=pianoSettingsButtons(g,x,y,w);}
if(m=="HUDMap"){inlineButton(g,"Go to Coordinates",x,y,w,"map-go");y+=28;}
if(m=="MidClick"){inlineButton(g,"Save MidClick",x,y,w,"midclick-save");y+=28;}
if(m=="AdminUser"){inlineButton(g,"Save",x,y,w,"save-admin","AdminUser");y+=28;}
if(m=="StashHunter"){
 const auto selected=bots();
 const auto auth=selected.size()==1?selected[0]->value("stashAuthorization",J::object()):J::object();
 if(selected.size()==1&&selected[0]->contains("elytra")&&(*selected[0])["elytra"].is_object()){
  const auto&flight=(*selected[0])["elytra"];
  const auto&hp=flight["durability"];
  auto text=str(flight,"state")+"\nElytra "+(hp.is_number()?std::to_string((int)hp.get<double>())+"%":"—")+
   " / Rockets "+std::to_string(flight.value("rockets",0));
  txt(g,text,x,y,w,42,theme("Text"),10);
 }else txt(g,auth.value("reason","Select one connected bot.")+(auth.contains("warning")?"\n"+auth.value("warning",""):""),x,y,w,60,theme("Off Text"),10);
 y+=62;
 inlineButton(g,"Save Scope",x,y,w*.49f,"scope-edit","save");
 inlineButton(g,"Delete Scope",x+w*.51f,y,w*.49f,"scope-edit","delete");y+=28;
 inlineButton(g,"Start",x,y,w*.49f,"elytra-survey","start");
 inlineButton(g,"Stop",x+w*.51f,y,w*.49f,"elytra-survey","stop");
 y+=28;
}
if(m=="AutoBuilder"){if(state.contains("builderStatus")){txt(g,str(state["builderStatus"],target),x,y,w,42,theme("Text"),10);y+=44;}for(auto op:{"Copy","Start","Stop","Status"}){inlineButton(g,op,x,y,w,"builder",op);y+=28;}}
if(m=="Inventory"){inlineButton(g,"Open Inventory",x,y,w,"inventory-page");y+=29;y=drawInventory(g,x,y,w);}
if(m=="Wallpaper")btn("Choose image","wallpaper");if(moduleErrors.count(m)){txt(g,moduleErrors[m],x,y,w,58,Color(255,236,150,156),10);y+=62;}
return y;}
float settingsHeight(std::string m,float w){if(m!="Lyrics"&&combatCatalogMissing(m))return 100;if(m=="ServerForms")return drawServerForms(nullptr,0,0,w)+6;float h=!offCreateRealm(m).empty()?108:(m=="Nuke"||m=="NukerPlus"||m=="StairsNuker")?(m=="Nuke"?0:84)+56+drawNukeStatus(nullptr,0,0,w)+(localOn["TeamMode"]?settingsHeight("TeamMode",w):0):0;const J& ds=settingsFor(m);for(auto&d:ds){std::string k=d[0];if(m=="ClickGUI"&&hiddenShaderSetting(k))continue;h+=(d[1]=="text"?(d[0]=="Messages"||d[0]=="Join"||d[0]=="Leave"||d[0]=="Chat"||d[0]=="Allowed Players"||d[0]=="Map Players"?78:43):33)+4;}
if(m=="Friendlist"||m=="EnemyList")h+=28+arrayMember(state,m=="Friendlist"?"friends":"enemies").size()*26;
if(m=="TeamMode")h+=28*(1+arrayMember(state,"miningTeams").size());
if(m=="RecoveryLog"||m=="KillLog")h+=28*(m=="RecoveryLog"?2:1)+std::max(25.f,55.f*(float)std::min<size_t>(35,arrayMember(logReports.value(m,J::object()),"rows").size()));
if(m=="AutoBuilder")h+=156;
if(m=="StashHunter")h+=118;
if(m=="AdminUser"||m=="ClickGUI"||m=="HUDMap"||m=="MidClick")h+=28;if(m=="FastCrossbow")h+=63;if(m=="AutoCreateKit")h+=28;if(m=="Piano")h+=pianoSettingsButtonsHeight();
if(m=="Lyrics")h+=56+(localLyricsMode()||localLyrics.active?26:0);
if(m=="Xbox Friends")h+=150+52*arrayMember(state.value("xboxFriends",J::object()).value(target,J::object()),"worlds").size();
if(m=="GroupCreate")h+=28*(1+arrayMember(state,"bots").size());
if(m=="Connect"||m=="AccountAdd"||m=="Wallpaper")h+=28;
if(m=="MicrosoftLogin")h+=bots().size()*310+28;if(m=="AccountEdit")h+=84;if(m=="Config")h+=146;if(m=="Activity"){for(auto* bp:bots())if((*bp).contains("authentication")&&(*bp)["authentication"].contains("code")&&(*bp)["authentication"]["code"].is_object())h+=62;std::lock_guard<std::mutex>hl(toastMutex);h+=std::min((size_t)12,history.size())*33;}if(m=="ChatQueue")h+=28+bots().size()*21;if(m=="Inventory")h+=bots().size()*(19+4*(w/9+2)+52);if(moduleErrors.count(m))h+=62;return h+6;}
float reveal(std::string m){if(!expansion.count(m))return isOpen(m)?1.f:0.f;float v=expansion[m];return v*v*(3-2*v);}
float expandedHeight(std::string m,float w){if(!hasSettings(m))return 0;float v=reveal(m);auto style=sv("ClickGUI","Animation","Fade");return settingsHeight(m,w)*(style=="None"?(isOpen(m)?1.f:0.f):style=="Fade"?(v>0?1.f:0.f):v);}

double wrapMotion(double,double);Color hsv(float,float,float);
void drawPanelBase(Graphics&g,const Panel&p){int alpha=(int)(nv("ClickGUI","Panel Alpha",80)*2.55);if(p.hud)alpha=nv(p.title,"Opacity",80)*2.55;box(g,p.x,p.y,p.w,p.h,theme("Panel",alpha),(float)nv("ClickGUI","Corner Radius",4));Pen separator(theme("Accent",55),.6);g.DrawRectangle(&separator,p.x,p.y,p.w,p.h);}
std::map<std::string,backdrop::Cache> panelBackdrops;
bool proceduralShader(const std::string& mode){return mode=="Galaxy"||mode=="Aurora"||mode=="Starfield"||mode=="Particles"||mode=="Space";}
// v0.3.49 panel shaders drawn by backdrop.h: light parts only, over the panel colour.
void drawPanelProcedural(Graphics&g,const Panel&p,double time,const std::string& mode){
 const int div=backdrop::divisor(sv("ClickGUI","Shader Quality","Balanced"));
 const int w=std::max(4,(int)(p.w/div)),h=std::max(4,(int)(p.h/div));
 static std::vector<uint32_t> px;px.resize((size_t)w*h);
 backdrop::Params bp;bp.mode=mode;bp.time=time*nv("ClickGUI","Shader Speed",12)/12;bp.transparent=true;bp.parallax=0;
 bp.a=hexColor(sv("ClickGUI","Shader Color","#ad94d9"),0xad94d9);bp.b=hexColor(sv("ClickGUI","Gradient Color","#5c79c9"),0x5c79c9);bp.c=hexColor(sv("ClickGUI","Outline Color","#ad94d9"),0xad94d9);
 uint32_t seed=17;for(char c:p.title)seed=seed*31+(unsigned char)c;bp.seed=seed;
 backdrop::render(px.data(),w,h,w,bp,panelBackdrops[p.title]);
 Bitmap bmp(w,h,w*4,PixelFormat32bppPARGB,(BYTE*)px.data());
 const float alpha=(float)std::clamp(nv("ClickGUI","Shader Alpha",10)/24.0,0.,1.);
 ColorMatrix matrix={1,0,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0,0,alpha,0,0,0,0,0,1};ImageAttributes attr;attr.SetColorMatrix(&matrix);attr.SetWrapMode(WrapModeTileFlipXY);
 auto mode0=g.GetInterpolationMode();g.SetInterpolationMode(InterpolationModeBilinear);
 g.DrawImage(&bmp,RectF(p.x,p.y,p.w,p.h),0,0,(REAL)w,(REAL)h,UnitPixel,&attr);
 g.SetInterpolationMode(mode0);
}
void renderPanelBackground(Graphics&g,const Panel&p,double sampleTime=-1,bool layerOnly=false){if(!layerOnly)drawPanelBase(g,p);if(!bv("ClickGUI","Shader",false))return;double time=sampleTime>=0?sampleTime:(GetTickCount64()-animationEpoch)*.001,t=time*nv("ClickGUI","Shader Speed",12),angle=nv("ClickGUI","Shader Direction",90)*3.14159265/180;float vx=std::cos(angle),vy=std::sin(angle),span=std::hypot(p.w,p.h),gap=std::max((float)nv("ClickGUI","Shader Spacing",32),span/12);int fillAlpha=nv("ClickGUI","Shader Alpha",10)*2.55;auto base=bv("ClickGUI","Rainbow",false)?hsv(std::fmod(time*12,360.),.5,1):color(sv("ClickGUI","Shader Color","#ad94d9"));auto second=bv("ClickGUI","Gradient",true)?color(sv("ClickGUI","Gradient Color","#5c79c9")):base;auto c=Color(fillAlpha,base.GetRed(),base.GetGreen(),base.GetBlue());auto oc=bv("ClickGUI","Rainbow",false)?base:color(sv("ClickGUI","Outline Color","#ad94d9"));int oa=nv("ClickGUI","Outline Core",70)*2.55*nv("ClickGUI","Shader Border Alpha",70)/100;float width=std::max(.1f,(float)(nv("ClickGUI","Outline Width",1)*nv("ClickGUI","Shader Border Width",1)));auto saved=g.Save();g.SetSmoothingMode(bv("ClickGUI","Outline Smooth",true)?SmoothingModeAntiAlias:SmoothingModeNone);if(bv("ClickGUI","Shader Outline",true)&&bv("ClickGUI","Shader Border",true)){if(bv("ClickGUI","Glow",true)){float radius=nv("ClickGUI","Glow Radius",4);for(int i=1;i>=1;i--){Pen glow(Color((BYTE)(nv("ClickGUI","Glow Intensity",25)*2.55/(i*3)),oc.GetRed(),oc.GetGreen(),oc.GetBlue()),width+radius*i/2);g.DrawRectangle(&glow,p.x,p.y,p.w,p.h);}}LinearGradientBrush light(PointF(p.x+std::fmod(t,50.)*vx,p.y+std::fmod(t,50.)*vy),PointF(p.x+(std::fmod(t,50.)+50)*vx,p.y+(std::fmod(t,50.)+50)*vy),Color(oa,oc.GetRed(),oc.GetGreen(),oc.GetBlue()),Color(oa/3,second.GetRed(),second.GetGreen(),second.GetBlue()));Pen outline(&light,width);g.DrawRectangle(&outline,p.x,p.y,p.w,p.h);}
g.SetClip(RectF(p.x,p.y,p.w,p.h),CombineModeIntersect);if(bv("ClickGUI","Inner Edges",false)){Pen edge(Color(oa/3,oc.GetRed(),oc.GetGreen(),oc.GetBlue()),.6);g.DrawRectangle(&edge,p.x+3,p.y+3,std::max(1.f,p.w-6),std::max(1.f,p.h-6));}if(!bv("ClickGUI","Shader Fill",true)){g.Restore(saved);return;}auto mode=sv("ClickGUI","Shader Mode","Flow");if(proceduralShader(mode)){drawPanelProcedural(g,p,time,mode);g.Restore(saved);return;}if(mode=="Gradient"){float phase=std::fmod(t,(double)(span*2));LinearGradientBrush grad(PointF(p.x+phase*vx,p.y+phase*vy),PointF(p.x+(phase+span)*vx,p.y+(phase+span)*vy),c,Color(fillAlpha,second.GetRed(),second.GetGreen(),second.GetBlue()));grad.SetWrapMode(WrapModeTileFlipXY);g.FillRectangle(&grad,p.x,p.y,p.w,p.h);}else if(mode=="Galaxy"||mode=="Purple Galaxy"||mode=="Nebula"){for(int i=0;i<(mode=="Nebula"?0:16);i++){float x=p.x+wrapMotion(i*53.17+t*vx*.5,p.w),y=p.y+wrapMotion(i*89.71+t*vy*.5,p.h);float r=i%9==0?1.4f:.65f;SolidBrush star(Color((BYTE)(std::min(180,fillAlpha*2)),base.GetRed(),base.GetGreen(),base.GetBlue()));g.FillEllipse(&star,x,y,r,r);}if(mode!="Galaxy"){for(int i=0;i<1;i++){float x=p.x+wrapMotion(i*89.+t*vx*.3,p.w)-p.w*.6,y=p.y+wrapMotion(i*137.+t*vy*.3,p.h)-70;GraphicsPath path;path.AddEllipse(x,y,p.w*1.3f,140.f);PathGradientBrush glow(&path);glow.SetCenterColor(c);Color clear(0,base.GetRed(),base.GetGreen(),base.GetBlue());int n=1;glow.SetSurroundColors(&clear,&n);g.FillPath(&glow,&path);}}}else{Pen lines(c,std::max(.3f,(float)nv("ClickGUI","Shader Width",1)));for(int i=-(int)(span/gap)-2;i<(int)(span/gap)+2;i++){float off=std::fmod(t,(double)gap)+i*gap;if(mode=="Wave"||mode=="Lava"||mode=="Water"){GraphicsPath path;float px=p.x,py=p.y+i*gap+std::fmod(t*vy,(double)gap)+std::sin(-t*vx/32)*6;for(float x=5;x<=p.w+5;x+=5){float nx=p.x+x,ny=p.y+i*gap+std::fmod(t*vy,(double)gap)+(mode=="Lava"?(std::sin((x-t*vx)/19)+.35*std::sin((x-t*vx)/7))*9:std::sin((x-t*vx)/(mode=="Water"?48:32))*(mode=="Water"?3:6));path.AddLine(px,py,nx,ny);px=nx;py=ny;}g.DrawPath(&lines,&path);}else{float x=p.x+off*vx,y=p.y+off*vy;g.DrawLine(&lines,x-vy*span,y+vx*span,x+vy*span,y-vx*span);}}}g.Restore(saved);}
struct PanelTexture {std::unique_ptr<Bitmap> previous,next;std::string key;ULONGLONG at=0;};
std::map<std::string,PanelTexture> panelTextures;
std::string frameShaderKey;
void panelBackground(Graphics&g,const Panel&p){
 drawPanelBase(g,p);if(!bv("ClickGUI","Shader",false))return;
 auto&c=panelTextures[p.title];auto now=GetTickCount64();constexpr ULONGLONG step=80;
 std::string key=std::to_string((int)p.w)+":"+std::to_string((int)p.h)+":"+frameShaderKey;
 int w=(int)std::ceil(p.w)+14,h=(int)std::ceil(p.h)+14;
 if(w<=0||h<=0||w>4096||h>4096)return;
 auto render=[&](std::unique_ptr<Bitmap>&image,ULONGLONG at){if(!image||image->GetWidth()!=(UINT)w||image->GetHeight()!=(UINT)h)image=std::make_unique<Bitmap>(w,h,PixelFormat32bppPARGB);Graphics cg(image.get());cg.Clear(Color(0,0,0,0));Panel local=p;local.x=7;local.y=7;float top=clipTop,bottom=clipBottom;clipTop=-100;clipBottom=h+100;renderPanelBackground(cg,local,(at-animationEpoch)*.001,true);clipTop=top;clipBottom=bottom;};
 if(!c.previous||c.key!=key){c.at=now;render(c.previous,now);render(c.next,now+step);c.key=key;}
 else if(now>=c.at+step){c.previous.swap(c.next);c.at+=step;if(now>=c.at+step){c.at=now;render(c.previous,now);}render(c.next,c.at+step);}
 float t=asira::shaderBlend(now-c.at,step);
 auto blend=[&](Bitmap*image,float alpha){if(alpha<=0)return;ColorMatrix matrix={1,0,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0,0,alpha,0,0,0,0,0,1};ImageAttributes attr;attr.SetColorMatrix(&matrix);g.DrawImage(image,RectF(p.x-7,p.y-7,(float)w,(float)h),0,0,(float)w,(float)h,UnitPixel,&attr);};
 blend(c.previous.get(),1-t);blend(c.next.get(),t);
}



void drawSidebar(Graphics&g,float H){
 if(layoutStyle()!="Sidebar"||customLayout()||panels.empty())return;
 const float gap=nv("ClickGUI","Category Spacing",8),top=contentTop()+7,w=sidebarWidth(),row=nv("ClickGUI","Row Height",26)+6;
 const float r=(float)nv("ClickGUI","Corner Radius",4);
 const float h=std::min(H-top-gap,row*panels.size()+12);
 box(g,gap,top,w,h,theme("Panel",(int)(nv("ClickGUI","Panel Alpha",80)*2.55)),r);
 const auto chosen=sidebarCategory();float y=top+6;
 for(auto&p:panels){
  const bool on=p.title==chosen;
  if(on){box(g,gap+4,y,w-8,row-2,theme("On Fill",150),std::max(0.f,r-1));box(g,gap+4,y+4,3,row-10,theme("Accent"),1);}
  else if(hoverModule=="sidebar:"+p.title&&bv("ClickGUI","Hover Highlight",true))box(g,gap+4,y,w-8,row-2,theme("Accent",28),std::max(0.f,r-1));
  txt(g,p.title,gap+16,y+(row-2-18)/2,w-24,20,theme(on?"Text":"Off Text"),12.5f);
  hit(gap+4,y,w-8,row-2,"sidebar",p.title);y+=row;
 }
}
bool moduleVisible(std::string m){std::string q=sv("Search","Query"),name=label(m);std::transform(q.begin(),q.end(),q.begin(),::tolower);std::transform(name.begin(),name.end(),name.begin(),::tolower);return q.empty()||name.find(q)!=std::string::npos;}
void drawPanel(Graphics&g,int index){uiPhase="panel-layout";auto&p=panels[index];p.x=std::clamp(p.x,0.f,std::max(0.f,cw/(float)guiScale-p.w));p.y=std::clamp(p.y,contentTop()+3,std::max(contentTop()+3,ch/(float)guiScale-65));float row=nv("ClickGUI","Row Height",26),cap=28,total=0;if(offlogView&&p.title=="Account"){total=(6+offlineAccounts.size()+offPages.size())*row;for(const auto& realm:offRealms)total+=expandedHeight(offCreateName(realm),p.w-16);for(auto& page:offPages)total+=expandedHeight(page,p.w-16);}else if(p.title=="Account"){total=(3+arrayMember(state,"botGroups").size()+arrayMember(state,"bots").size())*row;if(reveal("AccountAdd")>0)total+=expandedHeight("AccountAdd",p.w-16);if(reveal("AccountEdit")>0)total+=expandedHeight("AccountEdit",p.w-16);}else for(auto&m:p.mods)if(moduleVisible(m))total+=row+expandedHeight(m,p.w-16);

float maxh=p.available>0?p.available:std::max(32.f,(float)ch/(float)guiScale-p.y-12);p.h=std::min(maxh,cap+total+6);p.scroll=std::clamp(p.scroll,0.f,std::max(0.f,total-p.h+cap+6));panelBackground(g,p);hit(p.x,p.y,p.w,p.h,"block");const float pad=(float)nv("ClickGUI","Panel Padding",9);if(bv("ClickGUI","Header Gradient",true)){LinearGradientBrush hb(PointF(p.x,p.y),PointF(p.x+p.w,p.y),theme("Accent",70),theme("Accent",8));g.FillRectangle(&hb,p.x+1,p.y+1,p.w-2,cap-1);}else box(g,p.x,p.y,p.w,cap,theme("Accent",20),std::max(0.f,(float)nv("ClickGUI","Corner Radius",4)-1));txt(g,p.title,p.x+pad,p.y+6,p.w-pad*2,22,theme("Text"),13);hit(p.x,p.y,p.w,cap,"panel",p.title,"",index);
auto save=g.Save();g.SetClip(RectF(p.x,p.y+cap,p.w,p.h-cap));clipTop=p.y+cap;clipBottom=p.y+p.h;float y=p.y+cap-p.scroll;
auto mod=[&](std::string m){bool enabled=on(m)||(pressedUntil.count(m)&&GetTickCount64()<pressedUntil[m]);if(enabled){box(g,p.x,y,p.w,row,theme("On Fill",110),0);if(bv("ClickGUI","Enabled Marker",true)){auto marker=sv("ClickGUI","Marker","Bar");if(marker=="Bar")box(g,p.x,y,2,row,theme("Accent"),0);else txt(g,marker=="Check"?"✓":"•",p.x+p.w-(hasSettings(m)?28:15),y+5,12,row,theme("Accent"),11);}}if(!enabled&&hoverModule==m&&bv("ClickGUI","Hover Highlight",true))box(g,p.x,y,p.w,row,theme("Accent",26),0);txt(g,label(m),p.x+pad,y+5,p.w-pad-12,row-3,theme(enabled?"Text":"Off Text"),12);if(hasSettings(m))txt(g,isOpen(m)?"⌄":"›",p.x+p.w-13,y+3,12,row,theme("Accent"),12);if(bv("ClickGUI","Separators",true))box(g,p.x,y+row-1,p.w,1,theme("Accent",(int)(nv("ClickGUI","Separator Alpha",30)*2.55)),0);hit(p.x,y,p.w,row,"module",m);y+=row;float height=expandedHeight(m,p.w-16);if(height>0){auto st=g.Save();float oldBottom=clipBottom;clipBottom=std::min(clipBottom,y+height);g.SetClip(RectF(p.x,y,p.w,height),CombineModeIntersect);drawOpacity=sv("ClickGUI","Animation","Fade")=="Fade"?reveal(m):1;drawSettings(g,m,p.x+8,y+4,p.w-16);drawOpacity=1;g.Restore(st);clipBottom=oldBottom;y+=height;}};
if(offlogView && p.title=="Account"){
 for(const auto& realm:offRealms){
 mod(offCreateName(realm));inlineButton(g,"+ "+realm+" Create Page",p.x,y,p.w,"off-add",realm);y+=row;
 for(const auto& page:offPages)if(offCreateRealm(page)==realm)mod(page);
 auto line=[&](std::string id){if(offlineRealm==realm&&offlineId==id)box(g,p.x,y,p.w,row,theme("On Fill",110),0);txt(g,id.empty()?realm:"  "+id,p.x+8,y+5,p.w-16,row,theme("Text"),12);hit(p.x,y,p.w,row,"off-select",realm,id);y+=row;};
 line("");for(auto& account:offlineAccounts)if(str(account,"server")==realm)line(str(account,"id"));
 }
}else if(p.title=="Account"){if(isOpen("AccountAdd"))y=drawSettings(g,"AccountAdd",p.x+8,y+3,p.w-16);int i=0;for(std::string t:{"all","ign","2b2e"}){if(target==t)box(g,p.x,y,p.w,row,theme("On Fill",110),0);txt(g,i==0?"All Bots":i==1?"IGN PvP":"2b2e",p.x+8,y+5,p.w-16,row,theme("Text"),12);hit(p.x,y,p.w,row,"account",t);y+=row;i++;if(t=="ign")for(auto&group:arrayMember(state,"botGroups")){auto id=str(group,"id");if(target==id)box(g,p.x,y,p.w,row,theme("On Fill",110),0);txt(g,str(group,"name"),p.x+8,y+5,p.w-16,row,theme("Text"),12);hit(p.x,y,p.w,row,"account",id);y+=row;}}for(auto&b:arrayMember(state,"bots")){std::string id=std::to_string(b.value("id",0));if(target==id)box(g,p.x,y,p.w,row,theme("On Fill",110),0);txt(g,str(b,"name"),p.x+8,y+5,p.w-18,row,theme("Text"),12);box(g,p.x+p.w-8,y+10,3,3,b.value("connected",false)?Color(255,127,202,166):Color(255,111,105,118),1);hit(p.x,y,p.w,row,"account",id,"",J{{"name",str(b,"name")}});y+=row;if(isOpen("AccountEdit")&&target==id)y=drawSettings(g,"AccountEdit",p.x+8,y+3,p.w-16);}}
else for(auto&m:p.mods)if(moduleVisible(m))mod(m);
g.Restore(save);clipTop=-10000;clipBottom=10000;if(total>p.h-cap){float track=p.h-cap-6,thumb=std::max(18.f,track*(p.h-cap)/total),offset=p.scroll/std::max(1.f,total-p.h+cap+6)*(track-thumb);box(g,p.x+p.w-3,p.y+cap+3+offset,2,thumb,theme("Accent",140),0);}}
Color terrain(std::string n){
 // Vanilla-like average block colours shared with the 3D/4D mesher.
 const auto& info=lumismap::registry().info(lumismap::registry().id(n));
 return Color(255,(BYTE)((info.rgb>>16)&255),(BYTE)((info.rgb>>8)&255),(BYTE)(info.rgb&255));
}
Color mapRelationColor(const J&player){
 if(player.value("own",false))return Color(255,109,228,231);
 const auto relation=player.value("relation","");
 return relation=="friend"?Color(255,118,231,189):relation=="enemy"?Color(255,237,113,123):theme("Accent");
}
bool mapPlayerVisible(const J&player){
 // Never draw a player reported for another dimension than the one shown.
 return !player.contains("dimension")||!player["dimension"].is_number()||player["dimension"].get<int>()==mapData.value("dimension",0);
}
void drawMapSelection(Graphics&g,float x,float y,float w,float h){
 if(!mapSelectedPlayer.is_object()||GetTickCount64()-mapSelectedAt>15000)return;
 const auto name=mapSelectedPlayer.value("name","");
 J live=J();
 for(const auto&p:arrayMember(mapData,"players"))if(p.value("name","")==name){live=p;break;}
 if(!live.is_object()){txt(g,name+" · not visible now",x+6,y+h-36,w-12,16,theme("Off Text"),9);return;}
 const auto pos=live.value("position",J::object());
 std::string text=name+"  X "+std::to_string((int)std::floor(number(pos,"x")))+"  Y "+std::to_string((int)std::floor(number(pos,"y")))+
  "  Z "+std::to_string((int)std::floor(number(pos,"z")));
 text+=live.value("own",false)?"  · Bot":live.value("relation","")=="friend"?"  · Friend":live.value("relation","")=="enemy"?"  · Enemy":"  · Neutral";
 for(const auto&p:arrayMember(mapData,"players"))if(p.value("own",false)&&!live.value("own",false)&&p.contains("position")){
  const auto&o=p["position"];
  text+="  · "+std::to_string((int)std::hypot(number(pos,"x")-number(o,"x"),number(pos,"y")-number(o,"y"),number(pos,"z")-number(o,"z")))+" m";break;
 }
 if(live.contains("seen")&&live["seen"].is_number()){
  const double age=std::max(0.,(double)std::time(nullptr)*1000-live["seen"].get<double>())/1000;
  if(age<3600)text+="  · seen "+std::to_string((int)age)+" s ago";
 }
 box(g,x+4,y+h-40,w-8,20,Color(215,14,16,22),4);
 txt(g,text,x+9,y+h-38,w-18,17,theme("Text"),9);
}
void drawMap2D(Graphics&g,float x,float y,float w,float h,const std::string&note);
void drawMap3D(Graphics&g,float x,float y,float w,float h,int mode){
 auto cam=mapCurrentOrbit();
 const auto axisName=sv("HUDMap","Section","Off");
 const int axis=axisName=="X"?1:axisName=="Y"?2:axisName=="Z"?3:0;
 if(axis!=mapSectionAxis){
  // Anchor a newly enabled section plane at the current view centre.
  mapSectionAnchor[0]=cam.tx;mapSectionAnchor[1]=cam.ty;mapSectionAnchor[2]=cam.tz;mapSectionAxis=axis;
  const auto eye=cam.eye();
  mapSectionCameraAbove=axis==1?eye.x>cam.tx:axis==2?eye.y>cam.ty:axis==3?eye.z>cam.tz:false;
 }
 auto params=mapMeshParams();
 mapMesher.reparam(params);
 mapOrbit=cam;
 MapRenderer::Section section;
 int pending=0;std::string mesherError;size_t meshes=0;
 {
  std::lock_guard<std::mutex> l(mapMeshes.lock);
  pending=mapMeshes.pending;mesherError=mapMeshes.error;meshes=mapMeshes.meshes.size();
  bool first=true;
  for(const auto&[k,e]:mapMeshes.meshes){
   const double x0=k.first*16.,z0=k.second*16.;
   if(first){section.x0=x0;section.z0=z0;section.x1=x0+16;section.z1=z0+16;first=false;}
   section.x0=std::min(section.x0,x0);section.z0=std::min(section.z0,z0);
   section.x1=std::max(section.x1,x0+16);section.z1=std::max(section.z1,z0+16);
  }
 }
 section.axis=params.cutAxis;section.pos=params.cutPos;section.keepAbove=params.cutKeepAbove;
 section.minY=std::max(-64,std::min(params.yLow,params.yHigh));section.maxY=std::min(319,std::max(params.yLow,params.yHigh));
 auto saved=g.Save();
 g.SetClip(RectF(x,y,w,h));
 bool ok=false;
 try{ok=mapRenderer.draw(g,hwnd,x,y,w,h,(float)guiScale,cam,mapMeshes,mode,section);}
 catch(const std::exception&e){mapRenderer.stats.errors++;mapRenderer.stats.error=e.what();}
 if(!ok){
  if(!mapRenderError)mapRenderFailures++;
  mapRenderError=true;
  g.Restore(saved);
  drawMap2D(g,x,y,w,h,"GPU unavailable: "+mapRenderer.stats.error+" · showing 2D");
  return;
 }
 mapRenderError=false;
 auto project=[&](double wx,double wy,double wz,PointF&out){return mapRenderer.project(wx,wy,wz,x,y,w,h,out);};
 PointF origin;J originPos=J::object();bool hasOrigin=false;
 for(const auto&p:arrayMember(mapData,"players"))if(p.value("own",false)&&p.contains("position")&&mapPlayerVisible(p)){
  const auto&q=p["position"];hasOrigin=project(number(q,"x"),number(q,"y"),number(q,"z"),origin);originPos=q;break;
 }
 // Markers and tracers.
 static const std::map<std::string,std::string> markerColors={{"Chest","#f5a24c"},{"Trapped Chest","#ffde59"},
 {"Ender Chest","#bf91ef"},{"Shulker Box","#f39ccf"},{"Barrel","#ae7958"},{"Hopper","#aeb8c6"},{"Waypoint","#68e4ff"}};
 for(const auto&m:arrayMember(mapData,"markers")){
  const auto type=m.value("type","Waypoint");
  if(type=="Waypoint"&&!bv("HUDMap","Waypoint",true))continue;
  PointF pixel;
  if(!project(number(m,"x")+.5,number(m,"y")+.5,number(m,"z")+.5,pixel))continue;
  const auto it=markerColors.find(type);
  const Color shade=it==markerColors.end()?theme("Accent"):color(it->second,(int)(nv("HUDMap","Tracer Opacity",90)*2.55));
  if(bv("HUDMap","Tracer",false)&&hasOrigin){Pen pen(shade,(float)nv("HUDMap","Line Width",1.5));g.DrawLine(&pen,origin,pixel);}
  SolidBrush icon(shade);g.FillRectangle(&icon,pixel.X-3,pixel.Y-3,6.f,6.f);
  std::string text=bv("HUDMap","Show Name",true)?str(m,"name"):"";
  if(hasOrigin&&bv("HUDMap","Show Distance",true))
   text+=" "+std::to_string((int)std::hypot(number(m,"x")-number(originPos,"x"),number(m,"y")-number(originPos,"y"),number(m,"z")-number(originPos,"z")))+" m";
  if(!text.empty())txt(g,text,pixel.X+6,pixel.Y-9,118,18,theme("Text"),10);
 }
 // Player markers: a pin from the feet to head height, coloured by relation.
 int drawn=0;
 for(const auto&p:arrayMember(mapData,"players")){
  if(!bv("HUDMap","Show Players",true)||!p.contains("position")||!mapPlayerVisible(p))continue;
  const auto&q=p["position"];
  PointF feet,head;
  if(!project(number(q,"x"),number(q,"y"),number(q,"z"),feet)||!project(number(q,"x"),number(q,"y")+2.2,number(q,"z"),head))continue;
  if(head.X<x-20||head.X>x+w+20||head.Y<y-20||head.Y>y+h+20)continue;
  const Color c=mapRelationColor(p);
  Pen stem(Color(230,c.GetR(),c.GetG(),c.GetB()),2.f);g.DrawLine(&stem,feet,head);
  SolidBrush dot(c);g.FillEllipse(&dot,head.X-4,head.Y-4,8.f,8.f);
  Pen ring(Color(200,10,12,18),1.f);g.DrawEllipse(&ring,head.X-4,head.Y-4,8.f,8.f);
  if(mapSelectedPlayer.is_object()&&mapSelectedPlayer.value("name","")==p.value("name","")){Pen sel(Color(255,255,255,255),1.5f);g.DrawEllipse(&sel,head.X-7,head.Y-7,14.f,14.f);}
  if(bv("HUDMap","Show Player Names",true))txt(g,str(p,"name"),head.X+7,head.Y-15,140,17,theme("Text"),10);
  mapPlayerHits.push_back({{"x",head.X},{"y",head.Y},{"player",p},{"own",p.value("own",false)}});
  drawn++;
 }
 const auto&st=mapRenderer.stats;
 std::string header=mode==4?"4D":"3D";
 if(mode==4&&params.cutAxis)header+=std::string(" · Section ")+"XYZ"[params.cutAxis-1]+" "+std::to_string(params.cutPos);
 if(mode==4)header+=" · Y "+std::to_string((int)section.minY)+"…"+std::to_string((int)section.maxY);
 txt(g,header,x+6,y+3,w-12,18,Color(235,240,244,250),10);
 const auto diagnostic=mapData.value("status",J::object());
 std::string line="Chunks "+std::to_string(st.renderedChunks)+"/"+std::to_string(meshes)+
  " · Live "+std::to_string(diagnostic.value("liveChunks",0))+" / Saved "+std::to_string(diagnostic.value("archivedChunks",0));
 if(pending>0)line+=" · Building "+std::to_string(pending);
 else if(meshes==0)line+=diagnostic.value("packets",0)?" · No decoded terrain here":" · Waiting for terrain";
 if(!diagnostic.value("scopeConfigured",false))line+=" · Recording not configured";
 if(!mesherError.empty())line+=" · Mesh error";
 box(g,x+3,y+h-19,w-6,17,Color(150,10,12,18),3);
 txt(g,line,x+7,y+h-18,w-14,16,Color(230,225,230,240),9);
 drawMapSelection(g,x,y,w,h-2);
 (void)drawn;
 g.Restore(saved);
}
void drawMap(Graphics&g,float x,float y,float w,float h){
 box(g,x,y,w,h,Color(225,19,23,28),2);
 mapLeft=x;mapTop=y;mapWidth=w;mapHeight=h;
 const auto now=GetTickCount64();
 while(!mapPaintTimes.empty()&&now-mapPaintTimes.front()>=1000)mapPaintTimes.pop_front();
 mapPaintTimes.push_back(now);
 mapPlayerHits=J::array();
 hit(x,y,w,h,"map-pan");
 const int mode=mapModeNumber();
 if(mode!=2&&!mapData.value("overview",false)){drawMap3D(g,x,y,w,h,mode);return;}
 drawMap2D(g,x,y,w,h,"");
}
void drawMap2D(Graphics&g,float x,float y,float w,float h,const std::string&note){
 const float shown=mapCamera.worldSpan(nv("HUDMap","Range",128)),sc0=std::min(w,h)/shown;
 auto flat=[&](double wx,double wz){
  return PointF(x+w/2+(wx-mapCamera.x)*sc0,y+h/2+(wz-mapCamera.z)*sc0);
 };
 auto paintPlayer=[&](const J& player,PointF pixel){
  if(!bv("HUDMap","Show Players",true)||!mapPlayerVisible(player)||pixel.X<x||pixel.X>x+w||pixel.Y<y||pixel.Y>y+h)return;
  SolidBrush brush(mapRelationColor(player));
  g.FillEllipse(&brush,pixel.X-3,pixel.Y-3,6.f,6.f);
  if(mapSelectedPlayer.is_object()&&mapSelectedPlayer.value("name","")==player.value("name","")){Pen sel(Color(255,255,255,255),1.5f);g.DrawEllipse(&sel,pixel.X-6,pixel.Y-6,12.f,12.f);}
  if(bv("HUDMap","Show Player Names",true))txt(g,str(player,"name"),pixel.X+5,pixel.Y-13,130,17,theme("Text"),10);
  mapPlayerHits.push_back({{"x",pixel.X},{"y",pixel.Y},{"player",player},{"own",player.value("own",false)}});
 };
 if(mapData.value("overview",false)){
  auto clip=g.Save();g.SetClip(RectF(x,y,w,h));
  const float step=16*mapData.value("step",1)*sc0;
  for(const auto& cell:arrayMember(mapData,"cells")){
   const auto pixel=flat(cell[0].get<double>()*16,cell[1].get<double>()*16);
   SolidBrush brush(Color(150,105,165,185));g.FillRectangle(&brush,pixel.X,pixel.Y,step,step);
  }
  for(const auto&player:arrayMember(mapData,"players")){
   const auto&pos=player["position"];paintPlayer(player,flat(number(pos,"x"),number(pos,"z")));
  }
  txt(g,std::to_string(mapData.value("total",0))+" recorded chunks · Overview",x+6,y+3,w-12,18,theme("Text"),10);
  drawMapSelection(g,x,y,w,h);
  g.Restore(clip);return;
 }
 if(!mapApiError.empty()){txt(g,"Map API: "+mapApiError,x+8,y+6,w-16,52,theme("Off Text"),10);}
 if(!mapData.contains("cells")){txt(g,note.empty()?"Waiting for terrain":note,x+10,y+12,w-20,40,theme("Off Text"),11);return;}
 auto&v=mapData;
 const int size=v.value("size",64),mx=v.value("x",0),mz=v.value("z",0);
 const float sc=sc0;const auto top=flat(mx,mz);const float ox=top.X,oy=top.Y;
 auto saved=g.Save();
 g.SetClip(RectF(x,y,w,h));
 const long long version=(long long)number(v,"at");
 if(!mapTexture||mapVersion!=version){
  mapTexture=std::make_unique<Bitmap>(size,size,PixelFormat32bppARGB);
  Graphics mg(mapTexture.get());mg.Clear(Color(255,19,23,28));
  const auto&cells=v["cells"];const auto&heights=v["heights"];
  for(int dz=0;dz<size;dz++)for(int dx=0;dx<size;dx++){
   int idx=dz*size+dx,id=cells[idx].get<int>();
   if(id<1||id>=(int)v["palette"].size())continue;
   Color c=terrain(v["palette"][id]);
   // Vanilla map shading: brighter when higher than the block to the north, darker when lower.
   float shade=.86f;
   if(dz>0&&heights[idx-size].is_number()&&heights[idx].is_number())
    shade=heights[idx]<heights[idx-size]?.71f:heights[idx]>heights[idx-size]?1.f:.86f;
   SolidBrush brush(Color(255,(int)(shade*c.GetR()),(int)(shade*c.GetG()),(int)(shade*c.GetB())));
   mg.FillRectangle(&brush,dx,dz,1,1);
  }
  mapVersion=version;
 }
 g.SetInterpolationMode(InterpolationModeNearestNeighbor);
 g.DrawImage(mapTexture.get(),RectF(ox,oy,size*sc,size*sc));
 auto point=[&](double wx,double,double wz){return PointF(ox+(wx-mx)*sc,oy+(wz-mz)*sc);};
 if(bv("HUDMap","Chunk Borders",true)){
  Pen grid(Color(45,225,225,235),.5);
  for(int i=0;i<=size;i++){
   if((mx+i)%16==0)g.DrawLine(&grid,point(mx+i,0,mz),point(mx+i,0,mz+size));
   if((mz+i)%16==0)g.DrawLine(&grid,point(mx,0,mz+i),point(mx+size,0,mz+i));
  }
 }
 PointF origin;J originPos=J::object();bool hasOrigin=false;
 for(const auto&p:arrayMember(v,"players")){
  const auto q=p.value("position",J::object());
  auto pixel=point(number(q,"x"),number(q,"y"),number(q,"z"));
  if(p.value("own",false)&&!hasOrigin&&mapPlayerVisible(p)){origin=pixel;originPos=q;hasOrigin=true;}
  paintPlayer(p,pixel);
 }
 static const std::map<std::string,std::string> markerColors={{"Chest","#f5a24c"},{"Trapped Chest","#ffde59"},
 {"Ender Chest","#bf91ef"},{"Shulker Box","#f39ccf"},{"Barrel","#ae7958"},{"Hopper","#aeb8c6"},{"Waypoint","#68e4ff"}};
 for(const auto&m:arrayMember(v,"markers")){
  const auto type=m.value("type","Waypoint");
  if(type=="Waypoint"&&!bv("HUDMap","Waypoint",true))continue;
  const auto it=markerColors.find(type);
  const Color shade=it==markerColors.end()?theme("Accent"):color(it->second,(int)(nv("HUDMap","Tracer Opacity",90)*2.55));
  auto pixel=point(number(m,"x"),number(m,"y"),number(m,"z"));
  if(bv("HUDMap","Tracer",false)&&hasOrigin){Pen pen(shade,(float)nv("HUDMap","Line Width",1.5));g.DrawLine(&pen,origin,pixel);}
  SolidBrush icon(shade);g.FillRectangle(&icon,pixel.X-2,pixel.Y-2,4.f,4.f);
  std::string text=bv("HUDMap","Show Name",true)?str(m,"name"):"";
  if(hasOrigin&&bv("HUDMap","Show Distance",true)){
   const double distance=std::hypot(number(m,"x")-number(originPos,"x"),number(m,"y")-number(originPos,"y"),number(m,"z")-number(originPos,"z"));
   text+=" "+std::to_string((int)distance)+" m";
  }
  txt(g,text,pixel.X+6,pixel.Y-9,118,18,theme("Text"),10);
 }
 txt(g,note.empty()?"2D":note,x+6,y+3,w-12,32,note.empty()?theme("Text"):theme("Off Text"),10);
 const auto diagnostic=v.value("status",J::object());
 auto terrainStatus="Live "+std::to_string(diagnostic.value("liveChunks",0))+" / Saved "+std::to_string(diagnostic.value("archivedChunks",0));
 if(diagnostic.value("pending",0)>0)terrainStatus+=" · Loading";
 else if(diagnostic.value("decodeFailures",0)>0&&diagnostic.value("liveChunks",0)==0)terrainStatus+=" · Decode error";
 else if(diagnostic.value("archiveReadFailures",0)>0)terrainStatus+=" · Archive read error";
 else if(std::none_of(v["cells"].begin(),v["cells"].end(),[](const J&id){return id.is_number_integer()&&id.get<int>()>0;}))
  terrainStatus+=diagnostic.value("liveChunks",0)?" · Check Y and filters":diagnostic.value("packets",0)?" · No decoded terrain here":" · Waiting for terrain packets";
 if(!diagnostic.value("scopeConfigured",false))terrainStatus+=" · Recording not configured";
 txt(g,terrainStatus,x+6,y+h-17,w-12,16,theme("Off Text"),9);
 drawMapSelection(g,x,y,w,h-18);
 g.Restore(saved);
}

#include "pilot-view.h"
#include "topbar-layout.h"
#include "window-frame.h"
void heart(Graphics&g,float x,float y,float size,Color c){GraphicsPath p;p.AddBezier(x+size*.5,y+size*.3,x,y-size*.2,x-size*.25,y+size*.45,x+size*.5,y+size);p.AddBezier(x+size*.5,y+size,x+size*1.25,y+size*.45,x+size,y-size*.2,x+size*.5,y+size*.3);SolidBrush b(c);g.FillPath(&b,&p);}
void drawAssistant(Graphics&g,Panel&p){
 const auto savedFont=fontName;
 fontName=L"Yu Gothic UI";
 const int alpha=(int)(nv("HUDIGNGPT","Opacity",95)*2.55);
 box(g,p.x,p.y,p.w,p.h,Color(alpha,23,25,30),8);
 hit(p.x,p.y,p.w,p.h,"block");
 hit(p.x,p.y,p.w,30,"hud","HUDIGNGPT");
 txt(g,"LumisAI",p.x+10,p.y+5,86,23,theme("Text"),14);
 txt(g,assistantStatus,p.x+94,p.y+6,p.w-225,20,theme(aiBusy?"Accent":"Off Text"),9);
 inlineButton(g,bv("HUDIGNGPT","Web Search",false)?"Web ON":"Web OFF",p.x+p.w-129,p.y+4,64,"aiweb");
 inlineButton(g,"Clear",p.x+p.w-60,p.y+4,54,"aiclear");
 auto clip=g.Save();
 const float previousTop=clipTop,previousBottom=clipBottom;
 clipTop=p.y+32;clipBottom=p.y+p.h-40;
 g.SetClip(RectF(p.x+6,clipTop,p.w-12,clipBottom-clipTop),CombineModeIntersect);
 std::vector<float> heights;
 float content=0;
 const Font font(L"Yu Gothic UI",12,FontStyleRegular,UnitPixel);
 const float bubble=p.w*.88f;
 std::vector<float> widths;
 for(const auto&message:aiMessages){
  auto text=wide(message.value("text",""));
  RectF layout;
  g.MeasureString(text.c_str(),(int)text.size(),&font,RectF(0,0,bubble-19,1200),&layout);
  const bool mine=message.value("role","")=="user";
  widths.push_back(std::clamp(layout.Width+18,mine?32.f:55.f,bubble));
  const float height=std::clamp(layout.Height+(mine?12:22),24.f,1200.f);
  heights.push_back(height);content+=height+5;
 }
 const float maximum=std::max(0.f,content-(clipBottom-clipTop));
 if(aiAutoScroll)p.scroll=maximum;
 if(!aiBusy)aiAutoScroll=false;
 p.scroll=std::clamp(p.scroll,0.f,maximum);
 float y=clipTop-p.scroll;
 for(size_t i=0;i<aiMessages.size();i++){
  const auto&message=aiMessages[i];
  const bool mine=message.value("role","")=="user";
  const float bubble=widths[i],x=mine?p.x+p.w-bubble-7:p.x+7,height=heights[i];
  box(g,x,y,bubble,height,theme(mine?"Field":"Panel",mine?220:185),8);
  if(!mine)box(g,x,y+5,2,height-10,theme("Accent",155),0);
  txt(g,message.value("text",""),x+8,y+6,bubble-16,height-(mine?6:16),theme("Text"),12);
  if(!mine&&!message.value("text","").empty()){
   txt(g,"Copy",x+bubble-53,y+height-19,48,17,theme("Off Text"),9);
   hit(x+bubble-57,y+height-21,56,21,"ai-copy-message","","",i);
  }
  y+=height+5;
 }
 if(aiMessages.empty())txt(g,"Ask about modules, settings, or operating your bots.",p.x+12,clipTop+10,p.w-24,38,theme("Off Text"),11);
 g.Restore(clip);clipTop=previousTop;clipBottom=previousBottom;
 const float line=p.y+p.h-34;
 box(g,p.x+7,line,p.w-52,27,theme("Field",235),6);
 if(!(editWnd&&editing.m=="HUDIGNGPT")){
  auto value=sv("HUDIGNGPT","Message");
  txt(g,value.empty()?"Ask LumisAI":value,p.x+13,line+4,p.w-64,22,theme("Text"),11);
 }
 hit(p.x+8,line,p.w-54,27,"text","HUDIGNGPT","Message");
 inlineButton(g,aiBusy?"…":"Send",p.x+p.w-42,line,34,"aisend");
 fontName=savedFont;
}

void drawHUD(Graphics&g,std::string m){if(!localOn[m])return;if(!huds.count(m)){Panel p;p.title=m;p.x=20+(huds.size()%3)*270;p.y=520+(huds.size()/3)*120;p.w=250;p.hud=true;if(prefs.contains("hud")&&prefs["hud"].contains(m)){auto xy=prefs["hud"][m];if(xy.is_array()&&xy.size()==2&&xy[0].is_number()&&xy[1].is_number()){p.x=xy[0];p.y=xy[1];}}huds[m]=p;}auto&p=huds[m];const double hudScale=nv("ClickGUI","HUD Scale",100)/100;p.w=std::min(cw/guiScale-8,nv(m,"Width",250)*hudScale);p.h=m=="Piano"?(float)(nv(m,"Height",240)*hudScale):m=="HUDIGNGPT"?(float)(nv(m,"Height",350)*hudScale):m=="HUDMap"?(float)(nv("HUDMap","Height",260)*hudScale):std::min(340.f,30.f+bots().size()*(m=="HUDHotbar"?55.f:42.f));p.h=std::min(p.h,std::max(85.f,ch/(float)guiScale-50));p.x=std::clamp(p.x,0.f,std::max(0.f,cw/(float)guiScale-p.w));p.y=std::clamp(p.y,contentTop(),std::max(contentTop(),ch/(float)guiScale-p.h));if(m=="Piano"){
 panelBackground(g,p);txt(g,"Piano",p.x+7,p.y+5,60,22,theme("Text"),11);hit(p.x,p.y,p.w,p.h,"block");hit(p.x,p.y,p.w,26,"hud",m);
 drawPiano(g,p);
 hit(p.x+p.w-12,p.y+p.h-12,12,12,"hud-resize",m);
 return;
}if(m=="HUDIGNGPT"){
 drawAssistant(g,p);
 hit(p.x+p.w-12,p.y+p.h-12,12,12,"hud-resize",m);
 return;
}panelBackground(g,p);txt(g,label(m),p.x+7,p.y+5,p.w-14,22,theme("Text"),11);hit(p.x,p.y,p.w,p.h,"block");hit(p.x,p.y,p.w,26,"hud",m);auto saved=g.Save();g.SetClip(RectF(p.x+2,p.y+26,p.w-4,p.h-28));float y=p.y+29-p.scroll;
if(m=="HUDMap"){
 const auto mode=sv("HUDMap","View","2D");
 // 4D shows the section position slider directly above the view.
 const bool sectionOn=mode=="4D"&&sv("HUDMap","Section","Off")!="Off";
 const float sliceHeight=sectionOn?37.f:0.f;
 if(sliceHeight)for(const auto&field:settingsFor("HUDMap"))if(field[0]=="Section Pos")drawField(g,"HUDMap",field,p.x+7,y+25,p.w-14);
 try{drawMap(g,p.x+5,y+22+sliceHeight,p.w-10,p.h-58-sliceHeight);}
 catch(const std::exception&){mapRenderFailures++;mapRenderError=true;txt(g,"Map renderer error",p.x+7,y+44,p.w-15,23,theme("Off Text"),10);}
 inlineButton(g,sv("HUDMap","View","2D"),p.x+6,y,p.w*.25f,"map-mode");
 inlineButton(g,"Home",p.x+p.w*.27f,y,p.w*.20f,"map-home");
 inlineButton(g,"World Map",p.x+p.w*.49f,y,p.w*.25f,"map-world");
 inlineButton(g,"StashHunter",p.x+p.w*.76f,y,p.w*.22f,"map-survey");
 hit(p.x+p.w-12,p.y+p.h-12,12,12,"hud-resize",m);
}
else if(m=="HUDHotbar"){float oldTop=clipTop,oldBottom=clipBottom;clipTop=p.y+26;clipBottom=p.y+p.h;drawInventory(g,p.x+7,y,p.w-14,true);clipTop=oldTop;clipBottom=oldBottom;}
else for(auto* bp:bots()){auto&b=*bp;txt(g,"[BOT"+std::to_string(b.value("id",0))+"] "+str(b,"name"),p.x+8,y,p.w-16,17,theme("Text"),11);y+=18;if(m=="HUDHealth"){if(!b["health"].is_number())txt(g,"HP unknown",p.x+8,y,p.w-16,16,theme("Off Text"),10);else{int hp=(int)number(b,"health");for(int i=0;i<10;i++)heart(g,p.x+8+i*11,y+1,8,i*2<hp?Color(255,228,104,117):Color(255,84,79,91));txt(g,std::to_string(hp)+"/20",p.x+124,y,80,16,theme("Off Text"),10);int abs=(int)number(b,"absorption");for(int i=0;i<std::min(10,(abs+1)/2);i++)heart(g,p.x+8+i*10,y+12,7,Color(255,224,187,100));}y+=25;}if(m=="HUDBps"){txt(g,std::to_string(number(b,"bps")).substr(0,4)+" BPS",p.x+8,y,p.w-16,18,theme("Text"),11);y+=24;}if(m=="HUDPlayers"){std::string names;for(auto&n:b.value("onlinePlayers",J::array()))names+=n.get<std::string>()+" · ";txt(g,names,p.x+8,y,p.w-16,27,theme("Off Text"),10);y+=30;}}
g.Restore(saved);}
double wrapMotion(double x,double span){return asira::wrappedPosition(x,span);}
void drawWeather(Graphics&g){if(!localOn["Weather"])return;static std::vector<PointF>a;static std::mt19937 rng(86);if(a.empty())for(int i=0;i<220;i++)a.emplace_back((rng()%10000)/10000.f,(rng()%10000)/10000.f);auto mode=sv("Weather","Mode","Snow");double t=(GetTickCount64()-animationEpoch)*.001*nv("Weather","Speed",1),sz=nv("Weather","Size",1),wind=nv("Weather","Wind",.1),W=cw/guiScale,H=ch/guiScale;int alpha=nv("Weather","Alpha",60)*2.55,n=nv("Weather","Density",65);for(int i=0;i<std::min(220,n);i++){float x=wrapMotion(a[i].X*W+t*wind*18,W),y=wrapMotion(a[i].Y*H+t*(mode=="Rain"?110:mode=="Lava"?-(20+i%12):13+i%10),H);Color c=mode=="Lava"?Color(alpha,246,(BYTE)(113+i%70),48):color(sv("Weather","Color","#d3d9eb"),alpha);SolidBrush b(c);Pen pen(c,.9);if(mode=="Rain")g.DrawLine(&pen,x,y,x+sz*wind*2,y+sz*10);else if(mode=="Crystal"){float r=sz*2.5;PointF p[4]={{x,y-r},{x+r*.6f,y},{x,y+r},{x-r*.6f,y}};g.FillPolygon(&b,p,4);g.DrawPolygon(&pen,p,4);}else if(mode=="Lava"){SolidBrush glow(Color(alpha/6,255,139,53));g.FillEllipse(&glow,x-sz*3,y-sz*3,(REAL)sz*6,(REAL)sz*6);g.FillEllipse(&b,x,y,(REAL)sz*(2+i%2),(REAL)sz*(3+i%2));}else g.FillEllipse(&b,x,y,(REAL)sz*1.5,(REAL)sz*1.5);}}

struct BackBuffer{HDC dc=nullptr;HBITMAP bmp=nullptr;HGDIOBJ old=nullptr;int w=0,h=0;void clear(){if(dc&&old)SelectObject(dc,old);if(bmp)DeleteObject(bmp);if(dc)DeleteDC(dc);dc=nullptr;bmp=nullptr;old=nullptr;w=h=0;}bool resize(HDC source,int x,int y){if(dc&&w==x&&h==y)return true;clear();dc=CreateCompatibleDC(source);bmp=CreateCompatibleBitmap(source,x,y);if(!dc||!bmp){clear();return false;}old=SelectObject(dc,bmp);w=x;h=y;return true;}~BackBuffer(){clear();}}backBuffer,backgroundBuffer;
Image* cachedBackgroundSource=nullptr;int cachedBlur=-1,cachedDim=-1;std::string cachedBackgroundMode;
BackBuffer guiLayer;std::vector<Hit> layerHits;double layerScale=0;
// v0.3.49: procedural background (backdrop.h), rendered small and scaled up
struct ProceduralBackground { backdrop::Cache cache; std::vector<uint32_t> px; double lastAt=0,clock=0,clockAt=0; float x=0,y=0,drawnX=0,drawnY=0; } procBg;
double proceduralFps(){return std::clamp(nv("Wallpaper","Background FPS",30),5.,60.);}
bool proceduralSelected(){return ready&&localOn["Wallpaper"]&&backdrop::isMode(sv("Wallpaper","Background","Image"));}
// Mouse parallax: the scene follows the cursor smoothly.
void proceduralParallaxStep(){
 float mx,my;if(!bv("Wallpaper","Parallax",true)||!cursorLogical(mx,my)){procBg.x=procBg.y=0;return;}
 const float W=cw/(float)guiScale,H=ch/(float)guiScale;
 const float tx=std::clamp(mx/std::max(1.f,W)*2-1,-1.f,1.f),ty=std::clamp(my/std::max(1.f,H)*2-1,-1.f,1.f);
 procBg.x+=(tx-procBg.x)*.18f;procBg.y+=(ty-procBg.y)*.18f;
}
bool proceduralAnimating(){
 if(!proceduralSelected())return false;
 if(bv("Wallpaper","Animate",true))return true;
 proceduralParallaxStep();return std::fabs(procBg.x-procBg.drawnX)+std::fabs(procBg.y-procBg.drawnY)>.004f;
}
bool proceduralBackgroundDue(){
 const double now=pianoNowMs();
 if(now-procBg.lastAt<1000.0/proceduralFps()-2)return false;
 proceduralParallaxStep();
 return bv("Wallpaper","Animate",true)||std::fabs(procBg.x-procBg.drawnX)+std::fabs(procBg.y-procBg.drawnY)>.004f||procBg.lastAt==0;
}
void drawProceduralBackground(Graphics& bg,const std::string& mode,int dim){
 const double now=pianoNowMs();
 if(bv("Wallpaper","Animate",true))procBg.clock+=std::min(250.0,procBg.clockAt>0?now-procBg.clockAt:0)*nv("Wallpaper","Speed",100)/100.0;
 procBg.clockAt=now;
 const int div=backdrop::divisor(sv("Wallpaper","Quality","Balanced"));
 const int w=std::max(8,cw/div),h=std::max(8,ch/div);procBg.px.resize((size_t)w*h);
 backdrop::Params p;p.mode=mode;p.time=procBg.clock/1000.0;p.intensity=(float)(nv("Wallpaper","Intensity",100)/100);
 p.a=hexColor(sv("Wallpaper","Color A","#7c5cff"),0x7c5cff);p.b=hexColor(sv("Wallpaper","Color B","#2bd2ff"),0x2bd2ff);p.c=hexColor(sv("Wallpaper","Color C","#ff7ac8"),0xff7ac8);
 p.px=procBg.x;p.py=procBg.y;p.parallax=bv("Wallpaper","Parallax",true)?(float)(nv("Wallpaper","Parallax Strength",35)/100):0.f;p.seed=7;
 backdrop::render(procBg.px.data(),w,h,w,p,procBg.cache);
 Bitmap bmp(w,h,w*4,PixelFormat32bppPARGB,(BYTE*)procBg.px.data());
 bg.SetInterpolationMode(InterpolationModeBilinear);bg.SetPixelOffsetMode(PixelOffsetModeHalf);
 ImageAttributes attr;attr.SetWrapMode(WrapModeTileFlipXY);
 const float alpha=(float)std::clamp(nv("Wallpaper","Opacity",100)/100,0.,1.);
 ColorMatrix matrix={1,0,0,0,0,0,1,0,0,0,0,0,1,0,0,0,0,0,alpha,0,0,0,0,0,1};if(alpha<1)attr.SetColorMatrix(&matrix);
 bg.DrawImage(&bmp,Rect(0,0,cw,ch),0,0,w,h,UnitPixel,&attr);
 bg.SetPixelOffsetMode(PixelOffsetModeDefault);
 // Background Dim applies at half strength: the scenes are already dark
 SolidBrush shade(Color((BYTE)std::clamp((int)(dim*2.55*.5),0,255),12,11,19));bg.FillRectangle(&shade,0,0,cw,ch);
 procBg.lastAt=now;procBg.drawnX=procBg.x;procBg.drawnY=procBg.y;
}
struct PaintEnd{HWND w;PAINTSTRUCT*ps;~PaintEnd(){EndPaint(w,ps);}};
void drawPicker(Graphics&);void drawChoices(Graphics&);void drawDescriptions(Graphics&);void drawNotifications(Graphics&,float,float);void drawAssistant(Graphics&,Panel&);
void drawLoginSnow(Graphics&g,float W,float H){double time=GetTickCount64()*.001;SolidBrush snow(Color(115,225,219,244));for(int i=0;i<56;i++){float size=.8f+(i%3)*.55f;float x=wrapMotion(i*137.31+time*(3+i%4)+std::sin(time*.23+i)*8,W);float y=wrapMotion(i*67.73+time*(9+i%7*2),H);g.FillEllipse(&snow,x,y,size*2,size*2);}}
void drawLoginTap(Graphics&g){if(!loginTap.at)return;float t=(GetTickCount64()-loginTap.at)/320.f;if(t>=1)return;auto saved=g.Save();g.SetClip(RectF(loginTap.x,loginTap.y,loginTap.w,loginTap.h),CombineModeIntersect);float radius=std::hypot(loginTap.w,loginTap.h)*t;SolidBrush ripple(Color((BYTE)(70*(1-t)),236,213,255));g.FillEllipse(&ripple,loginTap.cx-radius,loginTap.cy-radius,radius*2,radius*2);g.Restore(saved);}
void drawInventoryPage(Graphics&g,float W,float H){
 if(!inventoryPage)return;
 box(g,0,0,W,H,Color(210,12,11,19),0);hit(0,0,W,H,"block");
 float width=std::min(760.f,W-30),cell=std::min((width-30)/9.f,std::max(20.f,(H-190)/4.f)),height=4*(cell+3)+132;
 float x=(W-width)/2,y=(H-height)/2;
 box(g,x,y,width,height,theme("Panel",255),8);txt(g,"Inventory",x+15,y+9,width-100,26,theme("Text"),18);inlineButton(g,"Refresh",x+width-160,y+9,72,"inventory-refresh");inlineButton(g,"Close",x+width-80,y+9,65,"inventory-close");
 J* bot=nullptr;for(auto&b:state["bots"])if(str(inventoryChoice,"target")==std::to_string(b.value("id",0)))bot=&b;
 if(!bot){auto chosen=bots();if(chosen.size()==1)bot=chosen[0];}
 if(!bot){txt(g,"Select one bot first",x+15,y+50,width-30,30,theme("Text"),12);return;}
 txt(g,str(*bot,"name")+"   /   Tap an item to select",x+15,y+37,width-30,22,theme("Off Text"),11);
 auto arr=bot->value("inventory",J::array());auto id=std::to_string(bot->value("id",0));
 if(inventoryChoice.contains("slot")){int slot=inventoryChoice.value("slot",-1);if(slot>=0&&slot<(int)arr.size()&&arr[slot].is_object()&&str(arr[slot],"token")==str(inventoryChoice,"token")){inventoryChoice=arr[slot];inventoryChoice["target"]=id;}else inventoryChoice=J{{"target",id}};}
 for(int i=0;i<std::min(36,(int)arr.size());++i){float xx=x+15+(i%9)*cell,yy=y+62+(i/9)*(cell+3);bool chosen=str(inventoryChoice,"target")==id&&inventoryChoice.value("slot",-1)==i;
  box(g,xx,yy,cell-3,cell,theme(chosen?"Accent":"Field",160),3);drawItem(g,arr[i],xx+5,yy+3,cell-12);
  if(arr[i].value("count",0)>0&&bot->value("connected",false))hit(xx,yy,cell-3,cell,"inventory-pick",id,"",arr[i]);}
 float bottom=y+65+4*(cell+3);if(!inventoryChoice.is_object()||inventoryChoice.value("count",0)<1)return;
 txt(g,str(inventoryChoice,"name")+" x"+std::to_string(inventoryChoice.value("count",0)),x+15,bottom,width-30,20,theme("Text"),11);
 inlineButton(g,"Drop 1",x+15,bottom+23,90,"inventory-drop","1");inlineButton(g,"Drop all",x+115,bottom+23,100,"inventory-drop","all");
}
#include "device-access-ui.h"
// v0.3.49: two passes. The GUI layer (background, bar, panels, HUDs except
// the Piano) is redrawn only after something called InvalidateRect (see the
// macro at the top); frames requested only by the Piano animation reuse it and
// redraw just the Piano and the overlays (pickers, tooltips, notifications).
void paint(HWND w){uiPhase="paint-start";PAINTSTRUCT ps;auto dc=BeginPaint(w,&ps);PaintEnd finish{w,&ps};if(cw<1||ch<1||IsIconic(w))return;if(!backBuffer.resize(dc,cw,ch))return;auto mem=backBuffer.dc;{
const double frameStart=pianoNowMs();
std::lock_guard<std::recursive_mutex>lock(dataMutex);prepareFrameStates();frameShaderKey=values.contains("ClickGUI")?values["ClickGUI"].dump():"";drawingFrame=true;struct FrameDone{~FrameDone(){drawingFrame=false;}} frameDone;
if(!ready)guiScale=std::clamp(std::min(cw/850.0,ch/690.0),.55,1.0);else if(!(ranging&&activeRange.m=="ClickGUI"&&activeRange.k=="Scale"))guiScale=std::clamp(nv("ClickGUI","Scale",100)/100,.65,1.4)*std::max(96u,GetDpiForWindow(w))/96.;inputScale=guiScale;fontName=wide(sv("ClickGUI","Font","Segoe UI"));float W=cw/guiScale,H=ch/guiScale;
const bool layered=guiLayer.resize(dc,cw,ch);
const bool rebuild=!layered||guiDirty||layerScale!=guiScale||!ready;
const HDC layerDc=layered?guiLayer.dc:mem;
if(rebuild){
 guiDirty=false;layerScale=guiScale;hits.clear();
 Graphics g(layerDc);g.SetSmoothingMode(SmoothingModeAntiAlias);g.SetInterpolationMode(InterpolationModeNearestNeighbor);g.Clear(Color(255,18,17,25));g.ScaleTransform(guiScale,guiScale);
int level=(int)nv("ClickGUI","Background Blur",0),dim=(int)nv("ClickGUI","Background Dim",45);
// v0.3.49: background source - image file (as before), a procedural scene (backdrop.h) or nothing
const std::string bgMode=!ready?"Image":!localOn["Wallpaper"]?"Off":sv("Wallpaper","Background","Image");
const bool procedural=backdrop::isMode(bgMode);
bool rebuildBackground=backgroundBuffer.w!=cw||backgroundBuffer.h!=ch||cachedBackgroundSource!=wallpaper.get()||cachedBlur!=level||cachedDim!=dim||cachedBackgroundMode!=bgMode||(procedural&&proceduralBackgroundDue());
if(backgroundBuffer.resize(dc,cw,ch)){
if(rebuildBackground){const double bt0=pianoNowMs();Graphics bg(backgroundBuffer.dc);bg.Clear(Color(255,18,17,25));
if(procedural)drawProceduralBackground(bg,bgMode,dim);
else if(bgMode=="Image"&&wallpaper&&wallpaper->GetLastStatus()==Ok){Image*src=wallpaper.get();if(level>0){int bw=std::max(16,cw/(level+1)),bh=std::max(16,ch/(level+1));blurred=std::make_unique<Bitmap>(bw,bh,PixelFormat32bppARGB);{Graphics small(blurred.get());small.SetInterpolationMode(InterpolationModeHighQualityBilinear);small.DrawImage(src,0,0,bw,bh);}src=blurred.get();}bg.SetInterpolationMode(InterpolationModeHighQualityBilinear);ImageAttributes edges;edges.SetWrapMode(WrapModeTileFlipXY);bg.DrawImage(src,Rect(0,0,cw,ch),0,0,src->GetWidth(),src->GetHeight(),UnitPixel,&edges);SolidBrush shade(Color((BYTE)std::clamp((int)(dim*2.55),0,255),12,11,19));bg.FillRectangle(&shade,0,0,cw,ch);}
cachedBackgroundSource=wallpaper.get();cachedBlur=level;cachedDim=dim;cachedBackgroundMode=bgMode;frameStats.add("background",pianoNowMs()-bt0);}
g.Flush(FlushIntentionSync);BitBlt(layerDc,0,0,cw,ch,backgroundBuffer.dc,0,0,SRCCOPY);
}

uiPhase="paint-panels";if(ready){if(!pilotView)drawWeather(g);
 // v0.3.49: one bar for the window caption and the old "Lumis" row (window-frame.h).
 drawTitleBarBase(g,W);const float barH=titleBarHeight(),by=std::round((barH-23)/2);
 // v0.3.47: responsive top bar (topbar-layout.h); same controls, nothing overlaps at any width.
 const auto bar=topbar::compute(W-windowButtonsWidth(),offlogView,pilotView);
 if(bar.subtitle.show)txt(g,"NOCTURNE  /  CLICKGUI",bar.subtitle.x,by+6,bar.subtitle.w,20,Color(255,189,183,203),10);
 localDefs["Search"]=J::array({T("Query")});
 if(bar.search.show){box(g,bar.search.x,by+1,bar.search.w,23,theme("Field",100),2);if(!(editWnd&&editing.m=="Search"))txt(g,sv("Search","Query").empty()?"Search modules  /":sv("Search","Query"),bar.search.x+5,by+5,bar.search.w-10,20,Color(255,189,183,203),11);hit(bar.search.x,by+1,bar.search.w,23,"text","Search","Query");}
 inlineButton(g,bar.compact?(offlogView?"Offlog":"Normal"):(offlogView?"ToggleMode: Offlog":"ToggleMode: Normal"),bar.toggle.x,by,bar.toggle.w,"toggle-mode");
 inlineButton(g,"ログアウト",bar.logout.x,by,bar.logout.w,"logout");
 if(bar.profile.show)txt(g,str(state.value("profile",J::object()),"name"),bar.profile.x,by+4,bar.profile.w,20,theme("Text"),11);
 if(!offlogView){
 inlineButton(g,bar.compact?(pilotView?"Close":"Pilot"):(pilotView?"Close Pilot":"Launch Pilot"),bar.pilot.x,by,bar.pilot.w,"pilot-toggle");
 if(bar.inventory.show)inlineButton(g,bar.compact?"Inv":"Inventory",bar.inventory.x,by,bar.inventory.w,"inventory-page");
 if(bar.protocolA.show){
  auto version=str(state.value("protocolSelections",J::object()),target);
  inlineButton(g,"1.21.2",bar.protocolA.x,by,78,"protocol-select","1.21.2");
  inlineButton(g,"Latest",bar.protocolB.x,by,78,"protocol-select","Latest");
  if(!version.empty())box(g,version=="latest"?bar.protocolB.x:bar.protocolA.x,by+22,78,2,theme("Accent"),0);
 }
}if(pilotView)drawPilot(g,W,H);else if(guiHidden){txt(g,"ClickGUI hidden  -  press "+pilotBinding("clickgui"),12,contentTop()+6,400,20,theme("Off Text"),10);}else{layoutCategories(W,H);drawSidebar(g,H);for(int i=0;i<panels.size();i++)if(!panels[i].hidden)drawPanel(g,i);}if(!offlogView&&!pilotView)for(auto m:{"HUDMap","HUDHealth","HUDBps","HUDHotbar","HUDPlayers","HUDIGNGPT"})drawHUD(g,m);}
else drawDeviceAccess(g,W,H);
 g.Flush(FlushIntentionSync);layerHits=hits;frameStats.add("guiLayer",pianoNowMs()-frameStart);
}else hits=layerHits;
if(layered)BitBlt(mem,0,0,cw,ch,guiLayer.dc,0,0,SRCCOPY);
{Graphics g(mem);g.SetSmoothingMode(SmoothingModeAntiAlias);g.SetInterpolationMode(InterpolationModeNearestNeighbor);g.ScaleTransform(guiScale,guiScale);
const double pianoStart=pianoNowMs();
if(ready&&!offlogView)drawHUD(g,"Piano");
const double overlayStart=pianoNowMs();frameStats.add("piano",overlayStart-pianoStart);
if(editWnd&&!editSuggestions.empty()){float sx=editing.x,sy=editing.y+editing.h+2,sw=std::max(editing.w,180.f);for(auto&name:editSuggestions){box(g,sx,sy,sw,23,theme("Panel",250),0);txt(g,name,sx+5,sy+4,sw-10,19,theme("Text"),11);hit(sx,sy,sw,23,"suggest",editing.m,editing.k,name);sy+=23;}}
drawChoices(g);drawPicker(g);drawDescriptions(g);if(ready&&!pilotView)drawInventoryPage(g,W,H);if(ready)drawNotifications(g,W,H);drawWindowButtons(g,W,titleBarHeight());
if(ready&&bv("ClickGUI","Show FPS",false)){char b[160];const double now=pianoNowMs();auto& ph=frameStats.phases;snprintf(b,sizeof b,"%.0f fps  frame %.1f ms  layer %.1f  piano %.1f  bg %.1f  worst gap %.0f ms",frameStats.fps(now),ph["frame"].avg,ph["guiLayer"].avg,ph["piano"].avg,ph["background"].avg,frameStats.worstGap());txt(g,b,W-560,H-20,420,18,theme("Off Text"),9);}
frameStats.add("overlay",pianoNowMs()-overlayStart);}
frameStats.add("frame",pianoNowMs()-frameStart);frameStats.frame(pianoNowMs());}

BitBlt(dc,0,0,cw,ch,mem,0,0,SRCCOPY);uiPhase="idle";}
std::wstring chooseFile(bool jsonOnly=false){wchar_t f[32768]={};OPENFILENAMEW o{};o.lStructSize=sizeof(o);o.hwndOwner=hwnd;o.lpstrFile=f;o.nMaxFile=32768;o.lpstrFilter=jsonOnly?L"JSON\0*.json\0":L"Images\0*.png;*.jpg;*.jpeg;*.bmp;*.gif;*.webp;*.tif;*.tiff\0";o.Flags=OFN_FILEMUSTEXIST|OFN_PATHMUSTEXIST;if(jsonOnly)o.lpstrInitialDir=configDir.c_str();return GetOpenFileNameW(&o)?f:L"";}
void readConfig(std::wstring path){if(fs::file_size(path)>1048576)throw std::runtime_error("Config limit 1MB");std::ifstream f{fs::path(path)};J j;f>>j;if(j.value("format","")!="asira-nocturne-config"&&j.value("format","")!="lumis-config")throw std::runtime_error("Invalid config");J next=values,all=j.value("values",J::object());for(auto it=all.begin();it!=all.end();++it){auto m=it.key();if(m=="Login")continue;
if(m=="Survey")m="StashHunter";const J& ds=settingsFor(m);for(auto&d:ds){std::string k=d[0],t=d[1];if(!it.value().contains(k))continue;auto v=it.value()[k];bool ok=t=="range"?(v.is_number()&&v.get<double>()>=d[3].get<double>()&&v.get<double>()<=d[4].get<double>()):t=="checkbox"?v.is_boolean():t=="select"?std::find(d[3].begin(),d[3].end(),v)!=d[3].end():v.is_string()&&v.get<std::string>().size()<4000;if(!ok)throw std::runtime_error("Invalid setting "+m+"/"+k);next[m][k]=v;}}
values=next;migrateSurveySettings();themeCache.clear();for(auto&p:panels)if(j.contains("positions")&&j["positions"].contains(p.title)){auto a=j["positions"][p.title];if(a.is_array()&&a.size()==2&&a[0].is_number()&&a[1].is_number()){p.x=std::clamp(a[0].get<float>(),0.f,2000.f);p.y=std::clamp(a[1].get<float>(),45.f,1800.f);}}if(j.contains("hud")&&j["hud"].is_object()){J clean=J::object();for(auto it=j["hud"].begin();it!=j["hud"].end();++it)if(it.key().rfind("HUD",0)==0&&it.value().is_array()&&it.value().size()==2&&it.value()[0].is_number()&&it.value()[1].is_number())clean[it.key()]=it.value();prefs["hud"]=clean;}huds.clear();values["Config"]["Name"]=utf(fs::path(path).stem().wstring());persist();toast("Config loaded; Bot toggles unchanged");}
void exportConfig(){persist();J j=prefs;j["values"].erase("Login");j.erase("server");j["format"]="lumis-config";auto name=sv("Config","Name","Lumis");for(auto&c:name)if(!isalnum((unsigned char)c)&&c!='-'&&c!='_')c='_';if(name.empty())name="Lumis";if(name=="Last"||name=="last")name="Profile-Last";std::ofstream f{fs::path(configDir+L"\\Lumis-Config-"+wide(name)+L".json")};f<<j.dump(2);toast("Saved Lumis-Config-"+name+".json");}
void shortcut(){IShellLinkW*l=0;if(FAILED(CoCreateInstance(CLSID_ShellLink,0,CLSCTX_INPROC_SERVER,IID_IShellLinkW,(void**)&l)))throw std::runtime_error("Shortcut failed");l->SetPath(exePath.c_str());l->SetIconLocation(exePath.c_str(),0);IPersistFile*p=0;l->QueryInterface(IID_IPersistFile,(void**)&p);wchar_t desk[MAX_PATH];SHGetFolderPathW(0,CSIDL_DESKTOPDIRECTORY,0,SHGFP_TYPE_CURRENT,desk);auto file=std::wstring(desk)+L"\\Asira Native.lnk";auto h=p->Save(file.c_str(),TRUE);p->Release();l->Release();if(FAILED(h))throw std::runtime_error("Shortcut failed");toast("Desktop shortcut created");}
void change(std::string m,std::string k,J v){if(m=="Xbox Friends"){xboxFriendDrafts[target][k]=v;return;}if(values.contains(m)&&values[m].contains(k)&&values[m][k]==v)return;values[m][k]=v;if(m=="ClickGUI"&&k=="Custom Title Bar"&&v.is_boolean())applyFrameSetting(hwnd,v.get<bool>());
if(m=="ClickGUI"&&k=="Theme Preset"&&v.is_string()){static const std::map<std::string,std::array<const char*,7>> presets={
 {"Lumis",{"#211d2b","#e5e1ed","#ad94d9","#74578b","#b9b1c5","#282330","#1a1b26"}},{"Midnight",{"#12141f","#dfe6ff","#6c8cff","#2c3a78","#9aa4c4","#1b1f30","#0d0f18"}},
 {"Ocean",{"#0f2230","#dff6ff","#3cc8e6","#145a6e","#9cc4d2","#15303f","#0b1a24"}},{"Sakura",{"#2a1a24","#ffe9f2","#ff8fbf","#8a3b62","#d9b3c6","#33202c","#22141c"}},
 {"Mint",{"#142520","#e3fff4","#5fe0b0","#1f6b52","#a8d4c4","#1a302a","#0f1d19"}},{"Mono",{"#1a1a1a","#f0f0f0","#bdbdbd","#4a4a4a","#a8a8a8","#262626","#121212"}}};
 auto it=presets.find(v.get<std::string>());if(it!=presets.end()){const char* keys[7]={"Panel","Text","Accent","On Fill","Off Text","Field","Title Bar"};for(int i=0;i<7;++i)values["ClickGUI"][keys[i]]=it->second[i];themeCache.clear();}}moduleErrors.erase(m);if(m=="ClickGUI"&&(k=="Panel"||k=="Text"||k=="Accent"||k=="On Fill"||k=="Off Text"||k=="Field"))themeCache.clear();if(!offlogView&&catalog.contains(m)&&(!catalog[m].value("action",false)||m=="ChatQueue"))dirty[m]=GetTickCount64()+120;}
std::string applyAssistantResult(const J&r){
 std::string reply=r.value("reply","");
 for(const auto&source:arrayMember(r,"sources")){
  auto url=source.value("url","");
  if(url.rfind("https://",0)==0)reply+="\n"+source.value("title","Source")+" "+url;
 }
 return reply;
}
void commitEdit(bool focusParent=true){if(!editWnd)return;int n=GetWindowTextLengthW(editWnd);std::wstring t(n+1,0);GetWindowTextW(editWnd,t.data(),n+1);t.resize(n);auto h=editWnd;editWnd=0;editSuggestions.clear();change(editing.m,editing.k,utf(t));DestroyWindow(h);if(editFont){DeleteObject(editFont);editFont=nullptr;}if(focusParent)SetFocus(hwnd);uiDirty=true;}
static bool editComposing=false;
static ULONGLONG editCompositionEnd=0;
void moveImeWindow(HWND control){
 const auto context=ImmGetContext(control);
 if(!context)return;
 DWORD start=0,end=0;
 SendMessageW(control,EM_GETSEL,(WPARAM)&start,(LPARAM)&end);
 const LRESULT packed=SendMessageW(control,EM_POSFROMCHAR,end,0);
 POINT point{GET_X_LPARAM(packed),GET_Y_LPARAM(packed)};
 if(packed==-1)GetCaretPos(&point);
 LOGFONTW logFont{};
 const auto currentFont=(HFONT)SendMessageW(control,WM_GETFONT,0,0);
 if(currentFont&&GetObjectW(currentFont,sizeof(logFont),&logFont))
  ImmSetCompositionFontW(context,&logFont);
 COMPOSITIONFORM composition{CFS_POINT,point,{}};
 ImmSetCompositionWindow(context,&composition);
 const int height=std::max(18,std::abs((int)logFont.lfHeight));
 CANDIDATEFORM candidate{0,CFS_EXCLUDE,{point.x,point.y+height},{point.x,point.y,point.x+2,point.y+height}};
 ImmSetCandidateWindow(context,&candidate);
 ImmReleaseContext(control,context);
}
LRESULT CALLBACK imeEdit(HWND control,UINT message,WPARAM wp,LPARAM lp,UINT_PTR id,DWORD_PTR){
 if(message==WM_IME_STARTCOMPOSITION){editComposing=true;moveImeWindow(control);}
 if(message==WM_IME_ENDCOMPOSITION){editComposing=false;editCompositionEnd=GetTickCount64();}
 if(message==WM_NCDESTROY){editComposing=false;RemoveWindowSubclass(control,imeEdit,id);}
 auto result=DefSubclassProc(control,message,wp,lp);
 if(message==WM_IME_NOTIFY&&(wp==IMN_OPENCANDIDATE||wp==IMN_CHANGECANDIDATE))moveImeWindow(control);
 return result;
}
bool imeOwnsEnter(HWND control){
 if(editComposing||GetTickCount64()-editCompositionEnd<60)return true;
 auto context=ImmGetContext(control);
 if(!context)return false;
 const bool inProgress=ImmGetCompositionStringW(context,GCS_COMPSTR,nullptr,0)>0;
 ImmReleaseContext(control,context);
 return inProgress;
}
void startEdit(Hit h){commitEdit();editing=h;DWORD s=WS_CHILD|WS_VISIBLE|WS_TABSTOP;if(h.h>30&&h.m!="Login")s|=ES_MULTILINE|ES_AUTOVSCROLL|WS_VSCROLL;else s|=ES_AUTOHSCROLL;if((!offCreateRealm(h.m).empty()||h.m=="Login")&&(h.k=="Password"||h.k=="Confirm"||h.k=="Admin Key"||h.k=="Invite or renewal code"))s|=ES_PASSWORD;editWnd=CreateWindowExW(0,L"EDIT",wide(sv(h.m,h.k)).c_str(),s,h.x*guiScale,h.y*guiScale,h.w*guiScale,h.h*guiScale,hwnd,(HMENU)1000,instance,0);editFont=CreateFontW(-int(nv("ClickGUI","Font Size",12)*guiScale),0,0,0,FW_NORMAL,0,0,0,DEFAULT_CHARSET,0,0,CLEARTYPE_QUALITY,0,(h.m=="HUDIGNGPT"?L"Yu Gothic UI":fontName.c_str()));if(h.m=="HUDIGNGPT"){editCompositionEnd=0;SetWindowSubclass(editWnd,imeEdit,1,0);}SendMessage(editWnd,WM_SETFONT,(WPARAM)editFont,TRUE);SetFocus(editWnd);SendMessage(editWnd,EM_SETSEL,0,-1);}
Color hsv(float hue,float saturation,float v){float c=v*saturation,h=hue/60,x=c*(1-std::abs(std::fmod(h,2.f)-1)),m=v-c;float r=0,g=0,b=0;if(h<1){r=c;g=x;}else if(h<2){r=x;g=c;}else if(h<3){g=c;b=x;}else if(h<4){g=x;b=c;}else if(h<5){r=x;b=c;}else{r=c;b=x;}return Color(255,(BYTE)((r+m)*255),(BYTE)((g+m)*255),(BYTE)((b+m)*255));}
void pickerFromColor(Color c){float r=c.GetRed()/255.f,g=c.GetGreen()/255.f,b=c.GetBlue()/255.f,mn=std::min({r,g,b}),mx=std::max({r,g,b}),d=mx-mn;picker.val=mx;picker.sat=mx?d/mx:0;picker.hue=d==0?0:mx==r?60*std::fmod((g-b)/d+6,6.f):mx==g?60*((b-r)/d+2):60*((r-g)/d+4);}
void pickerPoint(float x,float y){if(pickerDrag=="sv"){picker.sat=std::clamp((x-picker.x-12)/196,0.f,1.f);picker.val=1-std::clamp((y-picker.y-30)/116,0.f,1.f);}else picker.hue=std::clamp((x-picker.x-12)/196,0.f,.9999f)*360;auto c=hsv(picker.hue,picker.sat,picker.val);char hex[8];snprintf(hex,8,"#%02x%02x%02x",c.GetRed(),c.GetGreen(),c.GetBlue());change(picker.m,picker.k,std::string(hex));}
void drawPicker(Graphics&g){if(!picker.open)return;float x=picker.x,y=picker.y;box(g,x,y,220,220,Color(253,30,28,40),5);hit(x,y,220,220,"block");txt(g,picker.k,x+12,y+8,178,20,theme("Text"),12);inlineButton(g,"×",x+195,y+4,20,"pickerclose");auto full=hsv(picker.hue,1,1);LinearGradientBrush base(PointF(x+12,y+30),PointF(x+208,y+30),Color(255,255,255),full);g.FillRectangle(&base,x+12,y+30,196.f,116.f);LinearGradientBrush shade(PointF(x+12,y+30),PointF(x+12,y+146),Color(0,0,0,0),Color(255,0,0,0));g.FillRectangle(&shade,x+12,y+30,196.f,116.f);Pen cross(Color(255,255,255),1.5);g.DrawEllipse(&cross,x+12+picker.sat*196-3,y+30+(1-picker.val)*116-3,6.f,6.f);hit(x+12,y+30,196,116,"picksv");for(int i=0;i<6;i++){LinearGradientBrush segment(PointF(x+12+i*196/6.f,y+158),PointF(x+12+(i+1)*196/6.f,y+158),hsv(i*60,1,1),hsv((i+1)*60%360,1,1));g.FillRectangle(&segment,x+12+i*196/6.f,y+158,196/6.f+1,13.f);}box(g,x+12+picker.hue/360*196-1,y+155,2,19,Color(255,255,255),0);hit(x+12,y+155,196,20,"pickhue");auto c=color(sv(picker.m,picker.k));box(g,x+12,y+186,32,20,c,2);if(!(editWnd&&editing.m==picker.m&&editing.k==picker.k))txt(g,sv(picker.m,picker.k),x+54,y+188,145,20,theme("Text"),12);hit(x+50,y+184,154,24,"text",picker.m,picker.k);}
void drawChoices(Graphics&g){if(!choice.open)return;int count=std::min(8,(int)choice.options.size()),maxScroll=std::max(0,(int)choice.options.size()-count);choice.scroll=std::clamp(choice.scroll,0,maxScroll);choice.y=std::min(choice.y,(float)ch/(float)guiScale-count*25-8);box(g,choice.x,choice.y,choice.w,count*25+4,Color(253,30,28,40),3);hit(choice.x,choice.y,choice.w,count*25+4,"block");for(int i=0;i<count;i++){auto v=choice.options[choice.scroll+i];float y=choice.y+2+i*25;if(v==value(choice.m,choice.k))box(g,choice.x+2,y,choice.w-4,25,theme("On Fill",170),0);txt(g,v.is_string()?v.get<std::string>():v.dump(),choice.x+8,y+4,choice.w-16,20,theme("Text"),11);hit(choice.x+2,y,choice.w-4,25,"choice",choice.m,choice.k,v);}}
void refreshInventoryPage(){
 auto chosen=bots();
 if(chosen.size()==1&&chosen[0]->value("connected",false))enqueue("/api/desktop/inventory",{{"target",std::to_string(chosen[0]->value("id",0))},{"action","refresh"}},"inventory-refresh");
}
#include "kit-window.h"
void invoke(Hit h){auto m=h.m,k=h.k;
if(h.type=="sidebar"){prefs["sidebarCategory"]=h.m;persist();return;}
if(h.type=="win-min"){ShowWindow(hwnd,SW_MINIMIZE);return;}if(h.type=="win-max"){ShowWindow(hwnd,IsZoomed(hwnd)?SW_RESTORE:SW_MAXIMIZE);return;}if(h.type=="win-close"){PostMessageW(hwnd,WM_CLOSE,0,0);return;}
if(h.type=="kit-open"||(m=="AutoCreateKit"&&(h.type=="module"||h.type=="setting-info"))){
 auto selected=bots();if(selected.size()!=1){toast("Select one bot for Kit Studio",true);return;}
 KitWindow::open(std::to_string(selected[0]->value("id",0)));return;
}
if(h.type=="inventory-refresh"){refreshInventoryPage();return;}
if(h.type=="inventory-page"||(m=="Inventory"&&(h.type=="module"||h.type=="setting-info"))){choice.open=false;picker.open=false;refreshInventoryPage();inventoryChoice=J::object();inventoryPage=true;return;}
if(h.type=="inventory-close"){inventoryPage=false;inventoryChoice=J::object();return;}
if(h.type=="inventory-pick"){inventoryChoice=h.data;inventoryChoice["target"]=m;inventoryPage=true;return;}
if(h.type=="inventory-drop"){
 if(!inventoryChoice.is_object()||inventoryChoice.value("count",0)<1)return;
 int count=m=="all"?inventoryChoice.value("count",0):1;
 auto d=J{{"target",str(inventoryChoice,"target")},{"action","drop"},{"from",inventoryChoice.value("slot",-1)},{"fromToken",str(inventoryChoice,"token")},{"count",count}};
 if(MessageBoxW(hwnd,wide("Drop "+std::to_string(count)+" x "+str(inventoryChoice,"name")+"?").c_str(),L"Inventory",MB_YESNO|MB_ICONQUESTION)==IDYES){enqueue("/api/desktop/inventory",d,"inventory-drop");inventoryChoice=J{{"target",d["target"]}};}return;
}
if(h.type=="xbox-friends"){
 if(bots().size()!=1||target=="all")throw std::runtime_error("Select one bot");
 enqueue("/api/desktop/control",{{"target",target},{"action","xbox-friends"},{"op",m},{"worldId",k},
  {"tag",sv("Xbox Friends","Gamertag")},{"approve",bv("Xbox Friends","Auto Approve")},{"join",bv("Xbox Friends","Auto Join")}});
 return;
}
if(h.type=="mining-job"){auto pos=m.find('|');auto name=m.substr(0,pos),op=m.substr(pos+1);if(op=="Stats"){long long total=0,session=0;int running=0;for(auto*b:bots()){const auto counts=b->value("miningTotals",J::object());total+=(long long)number(counts,"total");session+=(long long)number(counts,"session");if(str(*b,"mode")=="running")running++;}MessageBoxW(hwnd,wide("Total: "+std::to_string(total)+"\nSession: "+std::to_string(session)+"\nRunning: "+std::to_string(running)).c_str(),L"Mining Stats",MB_OK);}else sendModule(name,op=="Start");return;}
if(h.type=="refresh-catalog"){enqueue("/api/desktop/catalog",nullptr,"refresh-catalog");return;}
if(h.type=="lyrics"){
 if(!localLyricsMode()&&!localLyrics.active){dirty.erase("Lyrics");sendModule("Lyrics",m=="Start");return;}
 if(m=="Stop"){localLyrics.active=false;++localLyrics.generation;toast("Lyrics を停止しました");return;}
 auto lines=lyrics::parse(wide(sv("Lyrics","Messages")),nv("Lyrics","Default Delay",5));
 const auto chosen=bots();
 auto bot=std::find_if(chosen.begin(),chosen.end(),[](const J* row){return row->value("connected",false)&&!row->value("dead",false);});
 if(bot==chosen.end())throw std::runtime_error("接続中のBotを選んでください");
 localLyrics={std::move(lines),std::to_string((*bot)->value("id",0)),0,GetTickCount64(),localLyrics.generation+1,true};
 return;
}
if(h.type=="layout-reset"){prefs.erase("positions");persist();return;}
if(h.type=="midclick-toggle"||(h.type=="module"&&m=="MidClick")){
 if(!midClickSaving){
  midClickSaving=true;
  enqueue("/api/desktop/friends",{{"action","settings"},{"enabled",!state.value("midClickEnabled",false)}},"friend-settings");
 }
 return;
}
if(h.type=="midclick-save"){
 if(midClickSaving)return;
 midClickSaving=true;
 enqueue("/api/desktop/friends",{{"action","settings"},{"message",bv("MidClick","Message")},
  {"prefix",sv("MidClick","Prefix")},{"addMessage",sv("MidClick","Add Message")},{"removeMessage",sv("MidClick","Remove Message")}},"friend-settings");
 return;
}
if(h.type=="save-admin"){sendModule("AdminUser",true);return;}
if(h.type=="map-mode"){
 const auto mode=sv("HUDMap","View","2D");
 change("HUDMap","View",mode=="2D"?"3D":mode=="3D"?"4D":"2D");persist();return;
}
if(h.type=="map-world"){mapFit=true;mapCamera.follow=false;return;}
if(h.type=="map-go"){
 mapCamera.follow=false;
 mapCamera.x=std::clamp(nv("HUDMap","Go X"),-29999920.,29999920.);
 mapCamera.z=std::clamp(nv("HUDMap","Go Z"),-29999920.,29999920.);
 return;
}
if(h.type=="map-home"){
 // Restore the original terrain view: follow the bot, default zoom/angle, no section plane.
 mapCamera.follow=true;mapCamera.zoom=1;mapOrbitDistance=0;mapOrbitLift=0;mapGroundY=NAN;
 change("HUDMap","Yaw",35);change("HUDMap","Tilt",50);change("HUDMap","Section","Off");change("HUDMap","Section Pos",0);
 mapSelectedPlayer=J();persist();return;
}
if(h.type=="map-survey"){if(!isOpen("StashHunter"))toggleOpen("StashHunter");return;}
if(h.type=="scope-edit"){
 // Owner-only: save/delete an approved area for the server+dimension the selected bot is in.
 const auto chosen=bots();
 if(chosen.size()!=1||!chosen[0]->value("connected",false))throw std::runtime_error("Select one connected bot (the scope uses its server and dimension)");
 auto coordinate=[](const char* key){
  const auto value=sv("StashHunter",key);
  size_t end=0;int result=0;
  try{result=std::stoi(value,&end);}catch(...){throw std::runtime_error(std::string(key)+" must be a whole number");}
  if(end!=value.size()||result< -30000000||result>30000000)throw std::runtime_error(std::string(key)+" must be a whole number within ±30000000");
  return result;
 };
 J data={{"target",std::to_string(chosen[0]->value("id",0))},{"action",m},{"x1",coordinate("From X")},{"z1",coordinate("From Z")},
  {"x2",coordinate("To X")},{"z2",coordinate("To Z")},{"players",sv("StashHunter","Map Players","")}};
 enqueue("/api/desktop/scopes",data,"scope");
 return;
}
if(h.type=="elytra-survey"){
 const auto chosen=bots();
 if(chosen.size()!=1||!chosen[0]->value("connected",false))throw std::runtime_error("Select a connected bot");
 J data={{"target",std::to_string(chosen[0]->value("id",0))},{"action",m}};
 if(m=="start"){
  const auto auth=chosen[0]->value("stashAuthorization",J::object());
  if(auth.contains("code")&&auth.value("code","")!="authorized")throw std::runtime_error(auth.value("reason","Scope is not authorized"));
  auto coordinate=[](const char* key){
   const auto value=sv("StashHunter",key);
   size_t end=0;int result=std::stoi(value,&end);
   if(end!=value.size()||result< -30000000||result>30000000)throw std::runtime_error("Invalid survey coordinate");
   return result;
  };
  data.update(J{{"flight",true},{"x1",coordinate("From X")},{"z1",coordinate("From Z")},
   {"x2",coordinate("To X")},{"z2",coordinate("To Z")},{"maxDistance",nv("StashHunter","Max Distance",2048)},
   {"flightHeight",nv("StashHunter","Clearance",3)},{"autoElytra",bv("StashHunter","AutoElytra",true)},
   {"replaceAt",nv("StashHunter","Replace At %",3)},{"autoWalk",bv("StashHunter","Walk Fallback",false)},
   {"saveProgress",bv("StashHunter","Save Progress",true)},{"autoResume",bv("StashHunter","Auto Resume",false)}});
 }
 enqueue("/api/desktop/stash-hunter",data,"survey");
 return;
}
if(h.type=="builder"){if(bots().size()!=1)throw std::runtime_error("Select one bot");enqueue("/api/desktop/builder",{{"target",target},{"op",m},{"a",sv("AutoBuilder","Copy A")},{"b",sv("AutoBuilder","Copy B")},{"at",sv("AutoBuilder","Paste XYZ")},{"scaffold",sv("AutoBuilder","Scaffold ID")}},"builder");return;}
if(h.type=="protocol-select"){auto chosen=bots();if(chosen.size()!=1||target=="all")throw std::runtime_error("Select one bot");enqueue("/api/desktop/builder",{{"target",target},{"op","Version"},{"version",m}},"protocol");return;}
if(h.type=="piano-key"){if(h.data.is_number_integer())pianoMouseDown(h.data.get<int>());return;}
if(h.type=="piano"){pianoInvoke(h.m);return;}
if(h.type=="pilot-toggle"){pilotInventory=false;pilotSlot=-1;if(!pilotView){auto chosen=bots();if(chosen.size()!=1||!chosen[0]->value("connected",false))throw std::runtime_error("Select one connected bot");pilotScene=J::object();}pilotView=!pilotView;pilotMenu=false;pilotCapture.clear();return;}
if(h.type=="pilot-send"){pilotChat();return;}
if(h.type=="pilot-take"||h.type=="pilot-store"){if(pilotScene.contains("container")&&pilotScene["container"].is_array())enqueue("/api/desktop/pilot-action",{{"target",target},{"op",h.type=="pilot-take"?"take":"store"},{"slot",std::stoi(m)}});return;}
if(h.type=="pilot-control"){pilotRebind=std::stoi(h.m);return;}
if(h.type=="pilot-bind"){pilotCapture=m;return;}
if(h.type=="pilot-module"){if(catalog.contains(m))sendModule(m,!on(m));return;}
if(h.type=="pilot-walk"){
 auto chosen=bots();if(chosen.size()!=1||!chosen[0]->value("connected",false))return;
 auto& b=*chosen[0];int dim=b.value("dimension",0),size=mapData.value("size",0);
 if(!size)return;
 int step=mapData.value("step",1),x=mapData.value("x",0)+std::clamp((int)((loginPointerX-h.x)*size/h.w),0,size-1)*step,z=mapData.value("z",0)+std::clamp((int)((loginPointerY-h.y)*size/h.h),0,size-1)*step;
 int y=(int)std::floor(number(b["position"],"y"));
 enqueue("/api/desktop/command",{{"target",target},{"command",std::string("goto walk ")+(dim==1?"nether":dim==2?"end":"overworld")+" "+std::to_string(x)+" "+std::to_string(y)+" "+std::to_string(z)}});return;}

if(h.type=="form-toggle"){auto it=formDrafts.find(m);auto index=std::stoi(k);if(!formSent.count(m)&&it!=formDrafts.end()&&index>=0&&index<it->second.size()&&it->second[index].is_boolean())it->second[index]=!it->second[index].get<bool>();return;}
if(offlogView&&h.type=="module"&&m=="AutoRespawn"){
 bool any=false,all=true;for(auto&a:offlineAccounts)if(str(a,"server")==offlineRealm&&(offlineId.empty()||str(a,"id")==offlineId)){any=true;all=all&&a.value("respawn",false);}
 if(any)enqueue("/api/desktop/control",{{"action","offlog"},{"op","respawn"},{"server",offlineRealm},{"id",offlineId},{"enabled",!all}});
 return;}
if(offlogView&&h.type=="module"&&(m=="SkinStealer"||m=="Greeter")){
 enqueue("/api/desktop/control",{{"action","offlog"},{"op","appearance"},{"kind",m},{"id",offlineId},{"server",offlineRealm},{"player",sv(m,m=="Greeter"?"Players":"Player")},{"message",sv(m,"Join","Hello @player")}});return;}
if(offlogView&&h.type=="off-profiles"){
 auto n=std::stoi(sv(m,"Count","1"));
 enqueue("/api/desktop/control",{{"action","offlog"},{"op","profiles"},{"count",n},{"server",offCreateRealm(m)},{"id",sv(m,"Username")},{"password",sv(m,"Password")}},"off-create");
 values[m].erase("Password");return;
}
if(offlogView&&h.type=="off-add"){
 auto page=offCreateName(m)+" "+std::to_string(++offPageSerial);
 offPages.push_back(page);localDefs[page]=J::array({T("Username"),T("Password")});toggleOpen(page);return;
}
if(offlogView&&h.type=="off-close"){offPages.erase(std::remove(offPages.begin(),offPages.end(),m),offPages.end());opened.erase(std::remove(opened.begin(),opened.end(),m),opened.end());localDefs.erase(m);values.erase(m);offSubmitted.erase(m);return;}
if(offlogView&&h.type=="off-submit"){
 auto realm=offCreateRealm(m),name=sv(m,"Username"),password=sv(m,"Password");
 if(name.empty()||password.empty())throw std::runtime_error("Username and Password are required");
 if(m!=offCreateName(realm))offSubmitted[m]={realm,name};
 enqueue("/api/desktop/control",{{"action","offlog"},{"op","create"},{"id",name},{"server",realm},{"password",password}},"off-create");
 offlineRealm=realm;offlineId=name;values[m].erase("Password");return;
}
if(offlogView&&h.type=="send"&&(m=="PublicChat"||m=="PrivateChat"||m=="CustomCommand")){enqueue("/api/desktop/control",{{"action","offlog"},{"op","send"},{"server",offlineRealm},{"id",offlineId},{"kind",m},{"message",sv(m,m=="CustomCommand"?"Command":"Message")},{"player",sv(m,"Player")},{"suffix",localOn["ChatSuffix"]?sv("ChatSuffix","Suffix"):""}});return;}
if(offlogView&&h.type=="module"&&(!offCreateRealm(m).empty()||m=="CustomCommand")){toggleOpen(m);return;}
if(offlogView&&h.type=="module"&&m=="Remove Account"){if(offlineId.empty())throw std::runtime_error("Select an account");if(MessageBoxW(hwnd,wide(offlineRealm+" / "+offlineId+" - remove from this list?").c_str(),L"Confirm removal",MB_YESNO|MB_DEFBUTTON2)==IDYES){enqueue("/api/desktop/control",{{"action","offlog"},{"op","remove"},{"id",offlineId},{"server",offlineRealm}},"off-create");offlineId.clear();}return;}
if(h.type=="off-select"){offlineRealm=m;offlineId=k;return;}
if(h.type=="toggle-mode"){pilotView=false;if(!offlogView)enqueue("/api/desktop/control",{{"action","offlog"},{"op","list"}},"off-list");persist(); static J normalPrefs,normalValues; static decltype(localOn) normalOn;
 if(!offlogView){normalPrefs=prefs;normalValues=values;normalOn=localOn; prefs=J::object();std::ifstream f{fs::path(configDir+L"\\Offlog.json")};if(f){try{f>>prefs;}catch(...){prefs=J::object();}}values=prefs.value("values",J::object());migrateSurveySettings();localOn=prefs.value("localEnabled",decltype(localOn){{"ClickGUI",true},{"ToggleSound",true},{"Notification",true}});}
 else{prefs=normalPrefs;values=normalValues;localOn=normalOn;localDefs.erase("ChatSuffix");}
 offlogView=!offlogView;dirty.clear();opened.clear();expansion.clear();themeCache.clear();buildPanels();return;}
if(h.type=="form-submit"){auto token=h.data.value("token","");if(formSent.count(token))return;formSent.insert(token);enqueue("/api/desktop/control",h.data,"form");return;}

if(h.type=="logincode"){loginCodeMode=!loginCodeMode;return;}if(h.type=="aisend"){if(aiBusy||!ready)return;auto message=sv("HUDIGNGPT","Message");if(message.empty())return;
enqueue("/api/desktop/lumis-ai",{{"question",message},{"web",bv("HUDIGNGPT","Web Search",false)}},"assistant");aiMessages.push_back({{"role","user"},{"text",message}});values["HUDIGNGPT"]["Message"]="";aiBusy=true;aiAutoScroll=true;return;}
if(h.type=="msbrowser"){if(target=="all"||target=="ign"||target=="2b2e")throw std::runtime_error("Select one bot");enqueue("/api/desktop/auth",{{"target",target},{"method","browser"}},"msbrowser");return;}
if(h.type=="mscopy"){auto text=h.m;if(OpenClipboard(hwnd)){auto ws=wide(text);HGLOBAL memory=GlobalAlloc(GMEM_MOVEABLE,(ws.size()+1)*sizeof(wchar_t));if(memory){auto p=GlobalLock(memory);if(p){memcpy(p,ws.c_str(),(ws.size()+1)*sizeof(wchar_t));GlobalUnlock(memory);EmptyClipboard();if(!SetClipboardData(CF_UNICODETEXT,memory))GlobalFree(memory);}else GlobalFree(memory);}CloseClipboard();}return;}
if(h.type=="aiclear"){
 if(!aiBusy)enqueue("/api/desktop/lumis-ai",{{"clear",true}},"ai-clear");
 return;
}
if(h.type=="aiweb"){change("HUDIGNGPT","Web Search",!bv("HUDIGNGPT","Web Search",false));persist();return;}
if(h.type=="ai-copy-message"||h.type=="aicopy"){std::string text;
 if(h.type=="ai-copy-message"&&h.data.is_number_unsigned()){
  size_t idx=h.data.get<size_t>();if(idx<aiMessages.size())text=aiMessages[idx].value("text","");
 }
 if(text.empty())for(auto it=aiMessages.rbegin();it!=aiMessages.rend();++it)if(it->value("role","")=="assistant"){text=it->value("text","");break;}if(!text.empty()&&OpenClipboard(hwnd)){EmptyClipboard();auto w=wide(text);HGLOBAL memory=GlobalAlloc(GMEM_MOVEABLE,(w.size()+1)*sizeof(wchar_t));if(memory){auto p=GlobalLock(memory);if(p){memcpy(p,w.c_str(),(w.size()+1)*sizeof(wchar_t));GlobalUnlock(memory);if(!SetClipboardData(CF_UNICODETEXT,memory))GlobalFree(memory);}else GlobalFree(memory);}CloseClipboard();}return;}
if(h.type=="text"){if(m=="Login"&&k=="Server URL"&&!values["Login"].contains(k)){std::lock_guard<std::mutex> lock(networkConfigMutex);values["Login"][k]=base;}startEdit(h);return;}if(h.type=="check"){
 if(m=="MidClick"&&k=="Enabled"){invoke(Hit{0,0,0,0,"midclick-toggle"});return;}
 change(m,k,!bv(m,k));return;
}
if(h.type=="range"){activeRange=h;ranging=true;SetCapture(hwnd);return;}
if(h.type=="select"){choice={true,m,k,h.x,h.y+h.h,std::max(150.f,h.w),0,h.data};picker.open=false;return;}
if(h.type=="choice"){choice.open=false;auto next=h.data;if(m=="ClickGUI"&&k=="Font"&&next=="Mojangles"){FontFamily family(L"Mojangles");if(family.GetLastStatus()!=Ok&&!privateFontNames.count(L"Mojangles")){invoke(Hit{0,0,0,0,"module","FontFile"});return;}}change(m,k,next);return;}
if(h.type=="color"){picker.open=true;choice.open=false;picker.m=m;picker.k=k;picker.x=std::clamp(h.x+h.w+6,4.f,std::max(4.f,cw/(float)guiScale-224));picker.y=std::clamp(h.y,46.f,std::max(46.f,ch/(float)guiScale-224));pickerFromColor(color(sv(m,k)));return;}
if(h.type=="picksv"||h.type=="pickhue"){pickerDrag=h.type=="picksv"?"sv":"hue";POINT p;GetCursorPos(&p);ScreenToClient(hwnd,&p);pickerPoint(p.x/inputScale,p.y/inputScale);SetCapture(hwnd);return;}
if(h.type=="pickerclose"){picker.open=false;return;}

if(h.type=="suggest"){change(h.m,h.k,h.data);editSuggestions.clear();return;}if(h.type=="account"){target=m;mapData=J::object();mapCamera.initialized=false;logReports.clear();loadValues();return;}
if(h.type=="module"||h.type=="exportrecovery"){pressedUntil[m]=GetTickCount64()+180;playToggle(true);
if(m=="Lyrics"||combatCatalogMissing(m)){if(!isOpen(m))toggleOpen(m);return;}
if(m=="CustomCommand"){sendModule(m,true);return;}
if(m=="KitNow"||m=="WorldNow"){invoke(Hit{0,0,0,0,"send",m});return;}
if(m=="TPA"||m=="PublicChat"||m=="PrivateChat"){invoke(Hit{0,0,0,0,"send",m});return;}
if(m=="FontFile"){wchar_t f[32768]={};OPENFILENAMEW o{};o.lStructSize=sizeof(o);o.hwndOwner=hwnd;o.lpstrFile=f;o.nMaxFile=32768;o.lpstrFilter=L"Font files\0*.ttf;*.otf\0";o.Flags=OFN_FILEMUSTEXIST;if(GetOpenFileNameW(&o)){if(!loadFontFile(f,true))throw std::runtime_error("Font file could not be loaded");persist();}return;}
if((m=="RecoveryLog"||m=="KillLog")&&h.type=="module"){
 if(!isOpen(m))toggleOpen(m);
 enqueue("/api/desktop/control",{{"action",m=="KillLog"?"kill-log":"recovery-log"},{"target",target}},"readlog",m);return;
}
if((m=="GroupCreate"||m=="StashHunter")&&h.type=="module"){
 toggleOpen(m);

 return;
}
if(m=="TeamMode"&&h.type=="module"){localOn[m]=!localOn[m];return;}
if(m=="Offline Debug"||m=="DebugFile"||m=="NukeDebug"||h.type=="exportrecovery"){if(!ready)throw std::runtime_error("Sign in first");wchar_t f[32768]={};SYSTEMTIME now;GetLocalTime(&now);wsprintfW(f,L"Lumis-Debug-%04d%02d%02d-%02d%02d%02d.json",now.wYear,now.wMonth,now.wDay,now.wHour,now.wMinute,now.wSecond);auto folder=fs::path(exePath).parent_path().wstring();OPENFILENAMEW o{};o.lStructSize=sizeof(o);o.hwndOwner=hwnd;o.lpstrFile=f;o.nMaxFile=32768;o.lpstrFilter=L"Debug JSON\0*.json\0";o.lpstrDefExt=L"json";o.lpstrInitialDir=folder.c_str();o.lpstrTitle=L"Save Lumis debug report";o.Flags=OFN_OVERWRITEPROMPT|OFN_PATHMUSTEXIST|OFN_NOCHANGEDIR;if(GetSaveFileNameW(&o)){std::lock_guard<std::mutex>l(jobMutex);jobs.push_back({"/api/desktop/control",m=="Offline Debug"?J{{"action","offlog"},{"op","debug"}}:J{{"action",h.type=="exportrecovery"?"recovery-log":m=="NukeDebug"?"nuke-log":"debug-export"},{"target",target}},"debug","",f});}return;}
if(offlogView&&(m=="Connect"||m=="Disconnect"||m=="Stop")){
 J data={{"action","offlog"},{"server",offlineRealm},{"id",offlineId},{"op",m=="Connect"?"connect":m=="Disconnect"?"disconnect":"stop"}};
 enqueue("/api/desktop/control",data,"account");return;
}
if(m=="Connect"){if(target=="all"||target=="ign"||target=="2b2e")enqueue("/api/desktop/command",{{"target",target},{"command","connect"}});else enqueue("/api/desktop/control",{{"action","connect-route"},{"target",target},{"realm",sv("Connect","Server","ign")},{"custom",bv("Connect","Custom IP")},{"host",sv("Connect","IP")},{"port",(int)nv("Connect","Port",19132)}},"account");return;}
if(m=="Disconnect"||m=="Stop"||m=="BackNow"){enqueue("/api/desktop/command",{{"target",target},{"command",m=="Disconnect"?"disconnect":m=="Stop"?"stop":m=="BackNow"?"back":"connect"}});return;}
if(m=="MicrosoftLogin"){if(target=="all"||target=="ign"||target=="2b2e")throw std::runtime_error("Select one bot");enqueue("/api/desktop/auth",{{"target",target}},"auth");if(!isOpen("MicrosoftLogin"))toggleOpen("MicrosoftLogin");return;}
if(m=="Shortcut"){shortcut();return;}
if(m=="Wallpaper"){auto f=chooseFile();if(!f.empty()){cachedBackgroundSource=nullptr;cachedBlur=-1;auto next=readWallpaper(f);if(!next)throw std::runtime_error("Image cannot be decoded. Choose PNG/JPG, or install the Windows WebP decoder.");wallpaper=std::move(next);prefs["wallpaper"]=utf(f);persist();InvalidateRect(hwnd,0,FALSE);}return;}
static std::set<std::string>a={"ServerForms","Config","Friendlist","EnemyList","Activity","PublicChat","PrivateChat","KitNow","WorldNow","TPA","ChatQueue","CustomCommand","Inventory","ClickGUI"};if(m=="Inventory"){refreshInventoryPage();inventoryChoice=J::object();inventoryPage=true;return;}if(a.count(m)){toggleOpen(m);return;}
if(catalog.contains(m)&&!catalog[m].value("action",false)){bool active=on(m);
 if(!optimistic.count(m)&&!active)for(const auto&row:arrayMember(state,"desktopModules"))for(const auto&bot:arrayMember(state,"bots")){
  if(row.value("id",0)==bot.value("id",0)&&selectedBot(bot)&&row.value("states",J::object()).value(m,false))active=true;
 }
 sendModule(m,!active);return;}
if(localDefs.count(m)){localOn[m]=!localOn[m];playToggle(localOn[m]);return;}toggleOpen(m);return;}
if(h.type=="access-tab"||h.type=="access-page"){
 if(h.type=="access-tab"){adminTab=m=="audit";adminPage=0;}
 else adminPage=std::max(0,adminPage+(m=="next"?1:-1));
 return;
}
if(h.type=="device-copy"||h.type=="access-copy-code"){
 const auto text=wide(h.type=="device-copy"?deviceIdShown:issuedCode);
 if(text.empty())return;
 if(!OpenClipboard(hwnd)){accessResult("クリップボードを開けませんでした。",true);return;}
 HGLOBAL mem=GlobalAlloc(GMEM_MOVEABLE,(text.size()+1)*sizeof(wchar_t));
 bool copied=false;
 if(mem){if(auto ptr=GlobalLock(mem)){memcpy(ptr,text.c_str(),(text.size()+1)*sizeof(wchar_t));GlobalUnlock(mem);EmptyClipboard();copied=SetClipboardData(CF_UNICODETEXT,mem)!=nullptr;}if(!copied)GlobalFree(mem);}
 CloseClipboard();
 accessResult(copied?"コピーしました。":"コピーできませんでした。",!copied);
 return;
}
if(h.type=="access-select"){
 values["Login"]["Device ID F"]=str(h.data,"id");
 const auto account=str(h.data,"account",str(h.data,"approvedFor"));
 if(!account.empty())values["Login"]["Account ID F"]=account;
 return;
}
if(h.type=="access-server"){
 if(accessBusy)return;
 auto server=sv("Login","Server URL",base);
 while(!server.empty()&&(server.back()=='/'||std::isspace((unsigned char)server.back())))server.pop_back();
 const auto begin=server.find_first_not_of(" \t\r\n");
 if(begin!=std::string::npos)server.erase(0,begin);
 if(!std::regex_match(server,std::regex(R"(^https://[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+(:[0-9]{1,5})?$)"))){
  accessResult("Railwayの公開URLを https:// から入力してください。",true);return;
 }
 if(server!=base&&MessageBoxW(hwnd,L"接続先を変更しますか？",L"LumisBot",MB_YESNO|MB_ICONQUESTION)!=IDYES)return;
 values["Login"].erase("Server URL");values["Login"].erase("Admin Key");values["Login"].erase("Invite or renewal code");
 accessBusy=true;accessStatus="接続先を確認中…";accessError=false;autoDeviceLogin=true;
 enqueue("",{{"server",server}},"device-server");return;
}
if(h.type=="device-admin"){
 if(accessBusy)return;
 auto key=sv("Login","Admin Key");
 if(!std::regex_match(key,std::regex("^[A-Za-z0-9_-]{43}$"))){accessResult("Railwayに設定した43文字の管理キーを入力してください。",true);return;}
 auto account=sv("Login","Account ID F"),id=sv("Login","Device ID F");
 if((m=="register"||m=="renew")&&!std::regex_match(account,std::regex("^[A-Za-z][A-Za-z0-9_]{0,23}$"))){accessResult("ユーザーIDは半角英字で始め、半角英数字と _ で24文字以内にしてください。",true);return;}
 if((m=="register"||m=="revoke")&&!std::regex_match(id,std::regex("^[a-fA-F0-9-]{36}$"))){accessResult("端末一覧を選ぶか、端末IDを入力してください。",true);return;}
 if(m=="revoke"&&MessageBoxW(hwnd,wide("この端末のアクセスを解除しますか？\n"+id).c_str(),L"アクセス解除",MB_YESNO|MB_ICONWARNING)!=IDYES)return;
 accessBusy=true;accessStatus="処理中…";accessError=false;
 if(m=="register"||m=="renew")issuedCode.clear();
 enqueue("/api/device/"+m,{{"adminKey",key},{"account",account},{"id",id}},"admin");return;
}
if(h.type=="device-enroll"||h.type=="device-enroll-named"||h.type=="device-retry"||h.type=="device-redeem"){
 if(accessBusy)return;
 const auto code=h.type=="device-redeem"?sv("Login","Invite or renewal code"):"";
 if(h.type=="device-redeem"&&code.empty()){accessResult("管理者から受け取ったコードを入力してください。",true);return;}
 if(deviceInvalid&&h.type!="device-retry"&&MessageBoxW(hwnd,L"新しい端末IDを発行しますか？",L"端末の再申請",MB_YESNO|MB_ICONQUESTION)!=IDYES)return;
 auto label=sv("Login","PC Label (optional)");
 if(h.type=="device-enroll-named"){
  wchar_t pcName[MAX_COMPUTERNAME_LENGTH+1];DWORD chars=std::size(pcName);
  if(!GetComputerNameW(pcName,&chars)){accessResult("PC名を取得できませんでした。",true);return;}
  label=utf(std::wstring(pcName,chars));
 }
 const bool enroll=h.type=="device-enroll"||h.type=="device-enroll-named";
 accessBusy=true;accessStatus="サーバーに接続中…";accessError=false;autoDeviceLogin=true;
 enqueue("/api/device/login",{{"enroll",enroll},{"reset",enroll&&deviceInvalid},{"label",label},{"code",code}},"device-login");
 return;
}
if(h.type=="logout"){pilotView=false;autoDeviceLogin=false;accessStatus="ログアウトしました。";accessError=false;SetWindowTextW(hwnd,L"LumisBot · ログイン");enqueue("/api/desktop/logout",J::object(),"device-logout");ready=false;stage=0;return;}
if(h.type=="relation"){enqueue("/api/desktop/control",{{"action","relation"},{"kind",m=="Friendlist"?"friend":"enemy"},{"operation",k},{"target",target},{"name",k=="remove"?h.data.get<std::string>():sv(m,"MCID")}});return;}
if(h.type=="send"&&m=="PublicChat"&&runBindCommand(sv("PublicChat","Message"))){values["PublicChat"]["Message"]="";return;}
if(h.type=="send"){if(m=="CustomCommand"){sendModule(m,true);return;}if(m=="KitNow"||m=="WorldNow"){enqueue("/api/desktop/control",{{"action","instant"},{"target",target},{"kind",m=="KitNow"?"kit":"world"},{"value",sv(m,m=="KitNow"?"Kit":"World")}});return;}if(m=="TPA"){auto a=sv(m,"Action");enqueue("/api/desktop/control",{{"action","tpa"},{"target",target},{"kind",a=="Request"?"request":a=="Accept"?"accept":"deny"},{"player",sv(m,"Player")}});return;}enqueue("/api/desktop/chat",{{"target",target},{"type",m=="PrivateChat"?"whisper":"public"},{"recipient",sv(m,"Player")},{"message",sv(m,"Message")}});return;}
if(h.type=="server"){enqueue("/api/desktop/control",{{"action","endpoint"},{"target",target},{"realm",sv(m,"Server","ign")},{"custom",bv(m,"Custom IP")},{"host",sv(m,"IP")},{"port",(int)nv(m,"Port",19132)}});return;}
if(h.type=="teamcreate"){
 std::string ids=sv("TeamMode","Bot IDs");std::replace(ids.begin(),ids.end(),',',' ');
 std::istringstream input(ids);J members=J::array();int id;
 while(input>>id)members.push_back(id);
 if(!input.eof())throw std::runtime_error("Enter Bot numbers separated by spaces");
 enqueue("/api/desktop/control",{{"action","save-mining-team"},{"size",std::stoi(sv("TeamMode","Team size","2"))},{"members",members}},"account");return;
}
if(h.type=="teamdelete"){enqueue("/api/desktop/control",{{"action","delete-mining-team"},{"id",k}},"account");return;}
if(h.type=="groupmember"){int id=std::stoi(h.k);if(!groupDraft.erase(id))groupDraft.insert(id);return;}
if(h.type=="groupcreate"){enqueue("/api/desktop/control",{{"action","create-group"},{"name",sv("GroupCreate","Group name")},{"members",groupDraft}},"account");return;}
if(h.type=="accountadd"){enqueue("/api/desktop/control",{{"action","add"},{"name",sv(m,"Gamertag")},{"realm",sv(m,"Server","ign")}},"account");return;}
if(h.type=="rename"){enqueue("/api/desktop/control",{{"action","rename"},{"target",target},{"name",sv(m,"Gamertag")}},"account");return;}
if(h.type=="refreshauth"){enqueue("/api/desktop/auth",{{"target",target},{"fresh",true}},"auth");return;}
if(h.type=="auth"){enqueue("/api/desktop/auth",{{"target",target}},"auth");if(!isOpen("MicrosoftLogin"))toggleOpen("MicrosoftLogin");return;}
if(h.type=="delete"){std::string n;for(auto&b:arrayMember(state,"bots"))if(std::to_string(b.value("id",0))==target)n=str(b,"name");if(n.empty()||sv(m,"Delete confirmation")!=n)throw std::runtime_error("Type the exact gamertag");enqueue("/api/desktop/control",{{"action","remove"},{"target",target},{"confirm",true}},"account");target="all";return;}
if(h.type=="newconfig"){for(auto&[m,ds]:localDefs)if(m!="Login"&&m!="Search")values.erase(m);localSchemas();themeCache.clear();huds.clear();prefs["positions"]=J::object();prefs["hud"]=J::object();buildPanels();std::string name="New-"+std::to_string(GetTickCount64());values["Config"]["Name"]=name;exportConfig();toast("New config created: "+name+" (Bot state unchanged)");return;}if(h.type=="import"){auto f=chooseFile(true);if(!f.empty())readConfig(f);return;}
if(h.type=="export"){exportConfig();return;}
if(h.type=="queueclear"){enqueue("/api/desktop/control",{{"action","queue-clear"},{"target",target}});return;}if(h.type=="mslink"){std::string code;auto nowMs=std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();{std::lock_guard<std::recursive_mutex> lock(dataMutex);for(auto*bp:bots()){auto&b=*bp;if(std::to_string(b.value("id",0))!=h.k)continue;if(!b.contains("authentication")||!b["authentication"].contains("code")||!b["authentication"]["code"].is_object())continue;const auto&c=b["authentication"]["code"];if(str(c,"value")==h.m&&number(c,"expires")>nowMs)code=h.m;}}if(code.size()<2||code.size()>40||!std::all_of(code.begin(),code.end(),[](unsigned char c){return (c>='A'&&c<='Z')||(c>='a'&&c<='z')||(c>='0'&&c<='9')||c=='-';}))throw std::runtime_error("This sign-in code changed or expired. Open the current bot code.");auto url=wide("https://www.microsoft.com/link?otc="+code);ShellExecuteW(hwnd,L"open",url.c_str(),0,0,SW_SHOWNORMAL);return;}if(h.type=="configfolder"){ShellExecuteW(hwnd,L"open",configDir.c_str(),0,0,SW_SHOWNORMAL);return;}
if(h.type=="wallpaper"){auto f=chooseFile();if(!f.empty()){cachedBackgroundSource=nullptr;cachedBlur=-1;auto next=readWallpaper(f);if(!next)throw std::runtime_error("Image cannot be decoded. Choose PNG/JPG, or install the Windows WebP decoder.");wallpaper=std::move(next);prefs["wallpaper"]=utf(f);persist();InvalidateRect(hwnd,0,FALSE);}return;}
}
LRESULT CALLBACK wndproc(HWND w,UINT msg,WPARAM wp,LPARAM lp){try{switch(msg){
case WM_CREATE:SetTimer(w,1,16,0);DragAcceptFiles(w,TRUE);return 0;
case WM_NCCALCSIZE:if(wp&&customFrameOn){auto*p=reinterpret_cast<NCCALCSIZE_PARAMS*>(lp);const LONG top=p->rgrc[0].top;const LRESULT r=DefWindowProcW(w,msg,wp,lp);p->rgrc[0].top=top+(IsZoomed(w)?frameThickness(w):0);return r;}break;
case WM_NCHITTEST:{const LRESULT def=DefWindowProcW(w,msg,wp,lp);return titleBarHitTest(w,lp,def);}
case WM_GETMINMAXINFO:{auto*limits=reinterpret_cast<MINMAXINFO*>(lp);limits->ptMinTrackSize.x=customFrameOn?640:480;limits->ptMinTrackSize.y=380;return 0;}
case WM_DPICHANGED:{const RECT&next=*reinterpret_cast<const RECT*>(lp);SetWindowPos(w,nullptr,next.left,next.top,next.right-next.left,next.bottom-next.top,SWP_NOZORDER|SWP_NOACTIVATE);InvalidateRect(w,0,FALSE);return 0;}
case WM_SIZE:cw=LOWORD(lp);ch=HIWORD(lp);InvalidateRect(w,0,FALSE);return 0;
case WM_ERASEBKGND:return 1;
case WM_KEYDOWN:if(pilotView&&ready&&!(lp&(1LL<<30))){
 std::lock_guard<std::recursive_mutex> l(dataMutex);
 if(pilotRebind>=0){if(wp!=VK_ESCAPE){prefs["pilotKeys"][pilotNames[pilotRebind]]=int(wp);persist();}pilotRebind=-1;}
 else if(wp==VK_ESCAPE){pilotMouse=false;if(pilotInventory){pilotInventory=false;enqueue("/api/desktop/pilot-action",{{"target",target},{"op","close"}});}else pilotMenu=!pilotMenu;}
 else if(wp=='I'){pilotInventory=!pilotInventory;pilotMouse=false;if(!pilotInventory)enqueue("/api/desktop/pilot-action",{{"target",target},{"op","close"}});}
 else if(!pilotMenu&&wp>='1'&&wp<='9')enqueue("/api/desktop/pilot-action",{{"target",target},{"op","slot"},{"slot",pilotSlot=int(wp-'1')}});
 else if(!pilotMenu&&wp=='Q')enqueue("/api/desktop/pilot-action",{{"target",target},{"op","drop"}});
 else if(wp==VK_F5){pilotCamera=(pilotCamera+1)%3;pilotThird=pilotCamera!=0;}
 else if(wp==VK_LEFT||wp==VK_RIGHT||wp==VK_UP||wp==VK_DOWN){
  if(wp==VK_LEFT||wp==VK_RIGHT)pilotYaw+=wp==VK_RIGHT?.13:-.13;
  else pilotPitch=std::clamp(pilotPitch+(wp==VK_UP?.09:-.09),-1.35,1.35);
 }
 else if(wp=='T')pilotMouse=false,startEdit(Hit{22,ch/(float)guiScale-48,std::max(20.f,cw/(float)guiScale-125),23,"text","Pilot","Message"});
 else if((wp>='A'&&wp<='Z')||(wp>='0'&&wp<='9')){
  std::string key(1,(char)wp);
  if(!pilotCapture.empty()){values["Pilot"]["Message"]=".b "+pilotCapture+" "+key;pilotCapture.clear();pilotChat();}
  else pressBound(key);
 }
 InvalidateRect(w,0,FALSE);return 0;}
 if(!pilotView&&ready&&!editWnd&&!(lp&(1LL<<30))){std::lock_guard<std::recursive_mutex> l(dataMutex);if(pianoKey((int)wp,true)){InvalidateRect(w,0,FALSE);return 0;}}
 // v0.3.47: binds also work on the main ClickGUI screen (no text field focused).
 if(!pilotView&&ready&&!editWnd&&!(lp&(1LL<<30))&&((wp>='A'&&wp<='Z')||(wp>='0'&&wp<='9'))&&!(GetKeyState(VK_CONTROL)&0x8000)&&!(GetKeyState(VK_MENU)&0x8000)){
  std::lock_guard<std::recursive_mutex> l(dataMutex);
  if(pressBound(std::string(1,(char)wp)))InvalidateRect(w,0,FALSE);
  return 0;
 }
 return 0;
case WM_KEYUP:{std::lock_guard<std::recursive_mutex> l(dataMutex);if(pianoKey((int)wp,false))InvalidateRect(w,0,FALSE);}return 0;
case WM_PAINT:paint(w);return 0;
case WM_CTLCOLOREDIT:{HDC d=(HDC)wp;auto tc=theme("Text"),fc=theme("Field");SetTextColor(d,RGB(tc.GetRed(),tc.GetGreen(),tc.GetBlue()));SetBkColor(d,RGB(fc.GetRed(),fc.GetGreen(),fc.GetBlue()));COLORREF c=RGB(fc.GetRed(),fc.GetGreen(),fc.GetBlue());if(!editBrush||c!=editBrushColor){if(editBrush)DeleteObject(editBrush);editBrush=CreateSolidBrush(c);editBrushColor=c;}return(LRESULT)editBrush;}
case WM_COMMAND:if(HIWORD(wp)==EN_CHANGE&&editWnd){std::lock_guard<std::recursive_mutex>lk(dataMutex);editSuggestions.clear();if(editing.k=="Target"||editing.k=="Player"||editing.k=="MCID"||editing.k=="Gamertag"){int n=GetWindowTextLengthW(editWnd);std::wstring t(n+1,0);GetWindowTextW(editWnd,t.data(),n+1);t.resize(n);std::string q=utf(t);std::transform(q.begin(),q.end(),q.begin(),[](unsigned char c){return (char)std::tolower(c);});std::set<std::string>names;for(auto&b:arrayMember(state,"bots")){names.insert(str(b,"name"));for(auto&s:b.value("onlinePlayers",J::array()))names.insert(s.get<std::string>());}for(auto name:names){auto match=name;std::transform(match.begin(),match.end(),match.begin(),[](unsigned char c){return (char)std::tolower(c);});if(!q.empty()&&match.find(q)!=std::string::npos&&editSuggestions.size()<6)editSuggestions.push_back(name);}RECT area={(LONG)(editing.x*guiScale),(LONG)((editing.y+editing.h)*guiScale),(LONG)((editing.x+std::max(180.f,editing.w))*guiScale),(LONG)((editing.y+editing.h+150)*guiScale)};InvalidateRect(w,&area,FALSE);}}if(HIWORD(wp)==EN_KILLFOCUS&&editWnd)PostMessage(w,WM_APP+3,(WPARAM)editWnd,0);return 0;
case WM_KILLFOCUS:pilotMouse=false;break;
case WM_LBUTTONDOWN:{if(pilotView&&!pilotInventory&&!pilotMenu&&GET_Y_LPARAM(lp)>100*inputScale&&GET_Y_LPARAM(lp)<ch-55*inputScale){if(pilotMouse)enqueue("/api/desktop/pilot-action",{{"target",target},{"op","dig"},{"yaw",pilotYaw},{"pitch",pilotPitch}});SetFocus(w);pilotMouse=true;POINT c{cw/2,ch/2};ClientToScreen(w,&c);SetCursorPos(c.x,c.y);return 0;}UpdateWindow(w);float x=GET_X_LPARAM(lp)/inputScale,y=GET_Y_LPARAM(lp)/inputScale;commitEdit();std::lock_guard<std::recursive_mutex>l(dataMutex);loginPointerX=x;loginPointerY=y;if(picker.open&&(x<picker.x||x>picker.x+220||y<picker.y||y>picker.y+220))picker.open=false;if(choice.open&&(x<choice.x||x>choice.x+choice.w||y<choice.y||y>choice.y+std::min(8,(int)choice.options.size())*25+4))choice.open=false;for(auto it=hits.rbegin();it!=hits.rend();++it)if(x>=it->x&&x<=it->x+it->w&&y>=it->y&&y<=it->y+it->h){auto h=*it;if(!ready&&(h.type=="discord"||h.type=="saveurl"))loginTap={h.x,h.y,h.w,h.h,x,y,GetTickCount64()};if(h.type=="panel"&&customLayout()){int i=h.data;auto p=panels[i];panels.erase(panels.begin()+i);panels.push_back(p);dragPanel=panels.size()-1;dragDX=x-p.x;dragDY=y-p.y;SetCapture(w);}else if(h.type=="hud-resize"){resizeHud=h.m;SetCapture(w);}
else if(h.type=="map-pan"){mapPan=true;mapLastX=x;mapLastY=y;mapDownX=x;mapDownY=y;mapMoved=false;mapLifting=GetKeyState(VK_SHIFT)<0;SetCapture(w);}
else if(h.type=="hud"){dragHud=h.m;dragDX=x-huds[h.m].x;dragDY=y-huds[h.m].y;SetCapture(w);}else invoke(h);break;}InvalidateRect(w,0,FALSE);return 0;}
case WM_RBUTTONDOWN:if(pilotView&&pilotMouse){enqueue("/api/desktop/pilot-action",{{"target",target},{"op","use"},{"yaw",pilotYaw},{"pitch",pilotPitch},{"sneak",bool(pilotHeld&64)}},"pilot-use");return 0;}{
 {
  const float x=GET_X_LPARAM(lp)/inputScale,y=GET_Y_LPARAM(lp)/inputScale;
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  if(!pilotView&&localOn["HUDMap"]&&mapModeNumber()!=2&&!mapData.value("overview",false)&&mapWidth>0&&
   x>=mapLeft&&x<=mapLeft+mapWidth&&y>=mapTop&&y<=mapTop+mapHeight){
   bool covered=false; // only when no other control (e.g. a settings panel) is drawn over the map
   for(auto it=hits.rbegin();it!=hits.rend();++it)if(x>=it->x&&x<=it->x+it->w&&y>=it->y&&y<=it->y+it->h){covered=it->type!="map-pan";break;}
   if(!covered){mapRotate=true;mapMoved=false;mapLastX=mapDownX=x;mapLastY=mapDownY=y;SetCapture(w);return 0;}
  }
 }UpdateWindow(w);picker.open=false;choice.open=false;float x=GET_X_LPARAM(lp)/inputScale,y=GET_Y_LPARAM(lp)/inputScale;commitEdit();std::lock_guard<std::recursive_mutex>l(dataMutex);for(auto it=hits.rbegin();it!=hits.rend();++it)if(x>=it->x&&x<=it->x+it->w&&y>=it->y&&y<=it->y+it->h){if(it->type=="inventory-pick"||it->type=="inventory-page"||(it->type=="module"&&it->m=="Inventory")){invoke(*it);break;}if(it->type=="module"||it->type=="hud"){
 toggleOpen(it->m);
 if(it->m=="MidClick"&&isOpen(it->m)&&!midClickSaving)enqueue("/api/desktop/friends",J(),"friend-load");
 }if(it->type=="panel"&&it->m=="Control")toggleOpen("GroupCreate");if(it->type=="panel"&&it->m=="Account")toggleOpen("AccountAdd");if(it->type=="account"&&it->data.is_object()){target=it->m;values["AccountEdit"]["Gamertag"]=it->data["name"];toggleOpen("AccountEdit");}break;}InvalidateRect(w,0,FALSE);return 0;}
case WM_MOUSEMOVE:{if(pilotView&&pilotMouse&&!editWnd&&GetForegroundWindow()==w){int dx=GET_X_LPARAM(lp)-cw/2,dy=GET_Y_LPARAM(lp)-ch/2;if(dx||dy){pilotYaw+=dx*.0028;pilotPitch=std::clamp(pilotPitch-dy*.0028,-1.52,1.52);POINT c{cw/2,ch/2};ClientToScreen(w,&c);SetCursorPos(c.x,c.y);InvalidateRect(w,0,FALSE);}SetCursor(nullptr);return 0;}float x=GET_X_LPARAM(lp)/inputScale,y=GET_Y_LPARAM(lp)/inputScale;loginPointerX=x;loginPointerY=y;std::lock_guard<std::recursive_mutex>l(dataMutex);
{std::string next;for(auto it=hits.rbegin();it!=hits.rend();++it)if(x>=it->x&&x<=it->x+it->w&&y>=it->y&&y<=it->y+it->h){if(it->type=="module")next=it->m;else if(it->type=="sidebar")next="sidebar:"+it->m;break;}
 if(next!=hoverModule){hoverModule=next;if(bv("ClickGUI","Hover Highlight",true))InvalidateRect(w,0,FALSE);}}
{static bool overWindowButtons=false;const bool over=windowButtonsHovered(x,y);if(over!=overWindowButtons){overWindowButtons=over;InvalidateRect(w,0,FALSE);if(over){TRACKMOUSEEVENT track{sizeof(track),TME_LEAVE,w,0};TrackMouseEvent(&track);}}}
if(!resizeHud.empty()){
 const auto&p=huds[resizeHud];const double scale=nv("ClickGUI","HUD Scale",100)/100;
 change(resizeHud,"Width",std::clamp((x-p.x)/scale,resizeHud=="HUDMap"?160.:resizeHud=="Piano"?300.:320.,resizeHud=="HUDMap"?700.:resizeHud=="Piano"?1600.:850.));
 change(resizeHud,"Height",std::clamp((y-p.y)/scale,resizeHud=="HUDMap"?190.:resizeHud=="Piano"?120.:240.,resizeHud=="Piano"?600.:700.));
 InvalidateRect(w,0,FALSE);return 0;
}
if(mapRotate){
 // Right-drag: free camera rotation (3D keeps the camera above the ground, 4D can look from below).
 const double dx=x-mapLastX,dy=y-mapLastY;
 if(std::abs(x-mapDownX)+std::abs(y-mapDownY)>2)mapMoved=true;
 double yaw=nv("HUDMap","Yaw",35)+dx*.45;yaw=std::fmod(yaw+540.,360.)-180.;
 const double low=mapModeNumber()==4?-89.:6.;
 values["HUDMap"]["Yaw"]=std::round(yaw*10)/10;
 values["HUDMap"]["Tilt"]=std::round(std::clamp(nv("HUDMap","Tilt",50)+dy*.35,low,89.)*10)/10;
 mapLastX=x;mapLastY=y;InvalidateRect(w,0,FALSE);return 0;
}
if(mapPan){
 double dx=x-mapLastX,dz=y-mapLastY;
 if(!mapMoved&&std::abs(x-mapDownX)+std::abs(y-mapDownY)<=3)return 0; // a click, not a drag yet
 if(!mapMoved){mapMoved=true;mapCamera.follow=false;dx=x-mapDownX;dz=y-mapDownY;}
 if(mapModeNumber()!=2&&!mapData.value("overview",false)){
  // Left-drag pans on the ground plane; Shift+drag moves the camera up and down.
  const auto cam=mapCurrentOrbit();
  const double perPixel=2*cam.distance*std::tan(cam.fov*.5*.0174532925199433)/std::max(1.f,mapHeight);
  if(mapLifting)mapOrbitLift=std::clamp(mapOrbitLift+dz*perPixel,-400.,400.);
  else{
   const double yaw=cam.yaw*.0174532925199433,fx=std::sin(yaw),fz=std::cos(yaw),rx=std::cos(yaw),rz=-std::sin(yaw);
   const double ahead=dz*perPixel/std::max(.3,std::sin(std::abs(cam.pitch)*.0174532925199433));
   mapCamera.x=std::clamp(mapCamera.x-rx*dx*perPixel+fx*ahead,-29999920.,29999920.);
   mapCamera.z=std::clamp(mapCamera.z-rz*dx*perPixel+fz*ahead,-29999920.,29999920.);
  }
 }else{
  const double scale=mapCamera.worldSpan(nv("HUDMap","Range",128))/std::max(1.f,std::min(mapWidth,mapHeight));
  mapCamera.x=std::clamp(mapCamera.x-dx*scale,-29999920.,29999920.);
  mapCamera.z=std::clamp(mapCamera.z-dz*scale,-29999920.,29999920.);
 }
 mapLastX=x;mapLastY=y;InvalidateRect(w,0,FALSE);return 0;
}
if(pianoRt.mouseNote>=0&&(wp&MK_LBUTTON)){for(auto it=hits.rbegin();it!=hits.rend();++it)if(it->type=="piano-key"&&x>=it->x&&x<=it->x+it->w&&y>=it->y&&y<=it->y+it->h){if(it->data.is_number_integer()&&it->data.get<int>()!=pianoRt.mouseNote){pianoMouseDown(it->data.get<int>());InvalidateRect(w,0,FALSE);}break;}return 0;}
if(!pickerDrag.empty()){pickerPoint(x,y);InvalidateRect(w,0,FALSE);return 0;}if(dragPanel>=0){auto&p=panels[dragPanel];p.x=std::clamp(x-dragDX,0.f,std::max(0.f,cw/(float)guiScale-p.w));p.y=std::clamp(y-dragDY,contentTop()+3,std::max(contentTop()+3,ch/(float)guiScale-50));}if(!dragHud.empty()){huds[dragHud].x=x-dragDX;huds[dragHud].y=y-dragDY;}if(ranging){auto&h=activeRange;double lo=h.data[3],hi=h.data[4],step=h.data.size()>5?h.data[5].get<double>():1,v=lo+std::clamp((x-h.x)/h.w,0.f,1.f)*(hi-lo);change(h.m,h.k,std::clamp(std::round(v/step)*step,lo,hi));}if(dragPanel>=0||!dragHud.empty()||ranging){hoverValid=false;InvalidateRect(w,0,FALSE);}else if(bv("ClickGUI","Description",true)){Hit next;bool found=false;for(auto it=hits.rbegin();it!=hits.rend();++it)if(x>=it->x&&x<=it->x+it->w&&y>=it->y&&y<=it->y+it->h){if(!hoverDescription(*it,false).empty()){next=*it;found=true;}break;}if(found!=hoverValid||(found&&(next.type!=hoverHit.type||next.m!=hoverHit.m||next.k!=hoverHit.k))){bool old=hoverShown;hoverHit=next;hoverValid=found;hoverAt=GetTickCount64();hoverShown=false;if(old)InvalidateRect(w,0,FALSE);}hoverX=x;hoverY=y;TRACKMOUSEEVENT track{sizeof(track),TME_LEAVE,w,0};TrackMouseEvent(&track);}return 0;}
case WM_MOUSELEAVE:InvalidateRect(w,0,FALSE);hoverValid=false;if(hoverShown){hoverShown=false;InvalidateRect(w,0,FALSE);}return 0;
case WM_CAPTURECHANGED:if(mapRotate){std::lock_guard<std::recursive_mutex>l(dataMutex);persist();}mapPan=false;mapRotate=false;resizeHud.clear();return 0;
case WM_RBUTTONUP:if(mapRotate){mapRotate=false;ReleaseCapture();std::lock_guard<std::recursive_mutex>l(dataMutex);persist();return 0;}break;
case WM_MBUTTONDOWN:{
 std::lock_guard<std::recursive_mutex> lock(dataMutex);
 if(!localOn["HUDMap"]||!state.value("midClickEnabled",false)||midClickSaving)return 0;
 const float x=GET_X_LPARAM(lp)/inputScale,y=GET_Y_LPARAM(lp)/inputScale;
 double best=12;J selected;
 for(const auto&hit:mapPlayerHits){
  if(hit.value("own",false))continue; // Friend List edits apply to other players only
  const double d=std::hypot(number(hit,"x")-x,number(hit,"y")-y);
  if(d<best){best=d;selected=hit["player"];}
 }
 if(selected.is_object())enqueue("/api/desktop/friends",{{"action","midclick"},{"world",mapData.value("world","")},
  {"dimension",mapData.value("dimension",0)},{"name",selected.value("name","")},{"botId",selected.value("botId",0)},
  {"add",selected.value("relation","")!="friend"}},"friend-marker");
 return 0;
}
case WM_LBUTTONUP:if(pianoRt.mouseNote>=0){std::lock_guard<std::recursive_mutex>l(dataMutex);pianoMouseUp();InvalidateRect(w,0,FALSE);}if(!resizeHud.empty()){resizeHud.clear();ReleaseCapture();persist();return 0;}if(mapPan){
 mapPan=false;ReleaseCapture();
 if(!mapMoved){
  // Click without dragging: show position info for the nearest player marker (or clear it).
  std::lock_guard<std::recursive_mutex> lock(dataMutex);
  const float x=GET_X_LPARAM(lp)/inputScale,y=GET_Y_LPARAM(lp)/inputScale;
  double best=11;J chosen;
  for(const auto&hit:mapPlayerHits){const double d=std::hypot(number(hit,"x")-x,number(hit,"y")-y);if(d<best){best=d;chosen=hit["player"];}}
  mapSelectedPlayer=chosen.is_object()?J{{"name",chosen.value("name","")}}:J();mapSelectedAt=GetTickCount64();
  InvalidateRect(w,0,FALSE);
 }
 return 0;
}if(!pickerDrag.empty()){pickerDrag.clear();ReleaseCapture();persist();}if(dragPanel>=0||!dragHud.empty()||ranging){if(dragPanel>=0){const auto&p=panels[dragPanel];prefs["positions"][p.title]=J::array({p.x,p.y});}dragPanel=-1;dragHud.clear();ranging=false;ReleaseCapture();persist();InvalidateRect(w,0,FALSE);}return 0;
case WM_MOUSEWHEEL:{if(pilotView&&!pilotMenu&&!pilotInventory&&!editWnd){std::lock_guard<std::recursive_mutex> lock(dataMutex);static int ticks=0;ticks+=GET_WHEEL_DELTA_WPARAM(wp);int steps=ticks/WHEEL_DELTA;ticks%=WHEEL_DELTA;if(steps){if(pilotSlot<0){pilotSlot=0;auto b=bots();if(b.size()==1){int i=0;for(auto&item:arrayMember(*b[0],"inventory")){if(i<9&&item.value("selected",false))pilotSlot=i;++i;}}}pilotSlot=((pilotSlot-steps)%9+9)%9;enqueue("/api/desktop/pilot-action",{{"target",target},{"op","slot"},{"slot",pilotSlot}});}return 0;}POINT p={GET_X_LPARAM(lp),GET_Y_LPARAM(lp)};ScreenToClient(w,&p);float x=p.x/inputScale,y=p.y/inputScale,d=GET_WHEEL_DELTA_WPARAM(wp)>0?-45:45;std::lock_guard<std::recursive_mutex>l(dataMutex);if(choice.open){choice.scroll+=d>0?1:-1;InvalidateRect(w,0,FALSE);return 0;}if(localOn["HUDMap"]&&mapCamera.initialized&&mapWidth>0&&mapHeight>0&&
 x>=mapLeft&&x<=mapLeft+mapWidth&&y>=mapTop&&y<=mapTop+mapHeight){
 if(mapModeNumber()!=2&&!mapData.value("overview",false)){
  // Zoom toward the terrain under the cursor (CPU ray march against the mesh heightmap).
  const double steps=GET_WHEEL_DELTA_WPARAM(wp)/(double)WHEEL_DELTA,factor=std::pow(.84,steps);
  auto cam=mapCurrentOrbit();
  lumismap::Vec3d ro,rd;
  lumismap::pixelRay(cam,mapWidth/std::max(1.f,mapHeight),(x-mapLeft)/mapWidth,(y-mapTop)/mapHeight,ro,rd);
  lumismap::Vec3d hitPoint{cam.tx,cam.ty,cam.tz};bool found=false;
  for(double t=1;t<cam.distance*4+400&&!found;t+=std::max(.5,t*.01)){
   const double px=ro.x+rd.x*t,py=ro.y+rd.y*t,pz=ro.z+rd.z*t;bool ok=false;
   const float ground=mapMeshes.groundAt(px,pz,ok);
   if(ok&&py<=ground){hitPoint={px,ground,pz};found=true;}
  }
  if(!found&&std::abs(rd.y)>1e-6){const double t=(cam.ty-ro.y)/rd.y;if(t>0)hitPoint={ro.x+rd.x*t,cam.ty,ro.z+rd.z*t};}
  const double next=std::clamp(cam.distance*factor,6.,1400.),moved=1-next/cam.distance;
  mapOrbitDistance=next;mapCamera.follow=false;
  mapCamera.x=std::clamp(mapCamera.x+(hitPoint.x-cam.tx)*moved,-29999920.,29999920.);
  mapCamera.z=std::clamp(mapCamera.z+(hitPoint.z-cam.tz)*moved,-29999920.,29999920.);
  InvalidateRect(w,0,FALSE);return 0;
 }
 const double dx=x-mapLeft-mapWidth*.5,dy=y-mapTop-mapHeight*.5;
 const double side=std::max(1.f,std::min(mapWidth,mapHeight));
 double u=dx/side,v=dy/side;
 if(sv("HUDMap","View","2D")!="2D"&&!mapData.value("overview",false)){
  const double a=nv("HUDMap","Yaw",35)*.0174532925,t=nv("HUDMap","Tilt",50)*.0174532925;
  u/=.86;v=(y-mapTop-mapHeight*.53)/(side*.86*std::sin(t));
  const double old=u;u=std::cos(a)*old+std::sin(a)*v;v=-std::sin(a)*old+std::cos(a)*v;
 }
 mapCamera.wheel(GET_WHEEL_DELTA_WPARAM(wp)/(double)WHEEL_DELTA,u,v,nv("HUDMap","Range",128));
 InvalidateRect(w,0,FALSE);return 0;
}
for(auto&[m,h]:huds)if(localOn[m]&&x>=h.x&&x<=h.x+h.w&&y>=h.y&&y<=h.y+h.h){h.scroll=std::max(0.f,h.scroll+d);InvalidateRect(w,0,FALSE);return 0;}for(auto it=panels.rbegin();it!=panels.rend();++it)if(x>=it->x&&x<=it->x+it->w&&y>=it->y&&y<=it->y+it->h){it->scroll=std::max(0.f,it->scroll+d);break;}InvalidateRect(w,0,FALSE);return 0;}
case WM_DROPFILES:{wchar_t p[32768];DragQueryFileW((HDROP)wp,0,p,32768);DragFinish((HDROP)wp);std::lock_guard<std::recursive_mutex>l(dataMutex);{auto ext=fs::path(p).extension().wstring();std::transform(ext.begin(),ext.end(),ext.begin(),::towlower);if(ext==L".txt"&&localOn["Piano"]){pianoOpenTextFile(p);persist();InvalidateRect(w,0,FALSE);return 0;}if(ext==L".mid"||ext==L".midi"||ext==L".kar"){localOn["Piano"]=true;pianoAudioSync();pianoLoad(p);localOn["Piano"]=true;if(sv("Piano","Mode","MIDI")!="MIDI")change("Piano","Mode","MIDI");persist();InvalidateRect(w,0,FALSE);return 0;}}if(fs::path(p).extension()==L".json")readConfig(p);else if(fs::path(p).extension()==L".ttf"||fs::path(p).extension()==L".otf"){if(!loadFontFile(p,true))throw std::runtime_error("Cannot load font file");}else{cachedBackgroundSource=nullptr;cachedBlur=-1;auto next=readWallpaper(p);if(!next)throw std::runtime_error("Image cannot be decoded. Choose PNG/JPG.");wallpaper=std::move(next);if(!wallpaper||wallpaper->GetLastStatus()!=Ok)throw std::runtime_error("Drop image or config JSON");prefs["wallpaper"]=utf(p);}persist();InvalidateRect(w,0,FALSE);return 0;}
case WM_TIMER:{static int oldKeys=0;static double sentYaw=0,sentPitch=0;static ULONGLONG sentAt=0;
 if(pilotView&&ready){static ULONGLONG paintAt=0;if(GetTickCount64()-paintAt>=40&&GetForegroundWindow()==w){paintAt=GetTickCount64();InvalidateRect(w,0,FALSE);}int keys=0;if(!pilotInventory&&!pilotMenu&&!editWnd&&GetForegroundWindow()==w){for(int i=0;i<7;++i)if(GetAsyncKeyState(prefs.contains("pilotKeys")?prefs["pilotKeys"].value(pilotNames[i],pilotDefaults[i]):pilotDefaults[i])&0x8000)keys|=1<<i;}
 pilotHeld=keys;auto tick=GetTickCount64();if(keys!=oldKeys||(tick-sentAt>=100&&(sentYaw!=pilotYaw||sentPitch!=pilotPitch))||(keys&&tick-sentAt>=250)){
 enqueue("/api/desktop/pilot-input",{{"target",target},{"keys",keys},{"yaw",pilotYaw},{"pitch",pilotPitch}},"pilot-input","pilot-input");oldKeys=keys;sentYaw=pilotYaw;sentPitch=pilotPitch;sentAt=tick;}}
 else {pilotMouse=false;oldKeys=0;}
 {std::lock_guard<std::recursive_mutex>pl(dataMutex);try{pianoTick();}catch(std::exception&e){pianoRt.status=e.what();}static double pianoPaint=0;const double pnow=pianoNowMs();if(pianoAnimating()&&!IsIconic(w)&&pnow-pianoPaint>=15.5){pianoPaint=pnow;invalidatePianoOnly(w);}}
 if(IsIconic(w))return 0;std::lock_guard<std::recursive_mutex>l(dataMutex);ULONGLONG now=GetTickCount64();for(auto it=dirty.begin();it!=dirty.end();)if(now>=it->second){sendModule(it->first,nullptr);it=dirty.erase(it);}else++it;bool fading=false;{std::lock_guard<std::mutex>n(toastMutex);fading=ready&&localOn["Notification"]&&!noticeQueue.empty()&&now-noticeQueue.back().at<(ULONGLONG)(nv("Notification","Duration",3)*1000);}float dt=tweenTick?std::min(.1,(now-tweenTick)/1000.):.025;tweenTick=now;tweening=false;for(auto&[m,f]:expansion){float goal=isOpen(m)?1.f:0.f;if(f!=goal){float step=nv("ClickGUI","Expand Duration",140)<=0?1.f:dt*1000*(float)nv("ClickGUI","Animation Speed",1)/(float)nv("ClickGUI","Expand Duration",140);f=goal>f?std::min(goal,f+step):std::max(goal,f-step);tweening|=f!=goal;InvalidateRect(w,0,FALSE);}}
if(hoverValid&&!hoverShown&&now-hoverAt>=380)InvalidateRect(w,0,FALSE);if(!fading&&notificationsVisible)InvalidateRect(w,0,FALSE);bool pressed=false;for(auto it=pressedUntil.begin();it!=pressedUntil.end();)if(now>=it->second){it=pressedUntil.erase(it);InvalidateRect(w,0,FALSE);}else{pressed=true;++it;}bool animate=(!ready&&!editWnd)||pressed||asira::animationNeeded(ready,editWnd!=nullptr,localOn["Weather"],bv("ClickGUI","Shader",false),fading);unsigned interval=asira::frameInterval(nv("ClickGUI","Animation FPS",30));
 if(proceduralAnimating()){const unsigned bgInterval=asira::frameInterval(proceduralFps());interval=animate?std::min(interval,bgInterval):bgInterval;animate=true;}if(animate&&now-lastAnim>=(ULONGLONG)interval){lastAnim=now-((now-lastAnim)%interval);InvalidateRect(w,0,FALSE);}return 0;}
case WM_APP+1:if(!ready)SetWindowTextW(w,L"LumisBot · ログイン");if(!ready&&stage==1){ShowWindow(w,SW_RESTORE);SetForegroundWindow(w);}if(ready){ShowWindow(w,SW_RESTORE);SetForegroundWindow(w);std::lock_guard<std::recursive_mutex>l(dataMutex);loadValues();if(!editWnd)buildPanels();}InvalidateRect(w,0,FALSE);return 0;
case WM_APP+2:if(!editWnd)InvalidateRect(w,0,FALSE);return 0;
case WM_APP+4:{std::unique_ptr<J> data(reinterpret_cast<J*>(lp));MicrosoftBrowser::show(*data);return 0;}
case WM_APP+3:if(editWnd==(HWND)wp)commitEdit(false);InvalidateRect(w,0,FALSE);return 0;
case WM_CLOSE:commitEdit();persist();running=false;DestroyWindow(w);return 0;
case WM_DESTROY:pianoRt.audio.stop();PostQuitMessage(0);return 0;
}}catch(std::exception&e){if(msg==WM_PAINT){static std::string last;auto message=std::string(e.what());if(message!=last){last=message;std::ofstream f(fs::path(configDir+L"\\render-error.txt"),std::ios::app);f<<message<<"\n";}KillTimer(w,1);return 0;}toast(e.what(),true);}return DefWindowProcW(w,msg,wp,lp);}
wchar_t crashPath[32768]={};
LONG WINAPI crashRecord(EXCEPTION_POINTERS* e){char msg[256];int n=snprintf(msg,sizeof(msg),"LumisBot\r\nException: 0x%08lx\r\nAddress: %p\r\nGDI objects: %lu\r\nPhase: %s\r\n",e->ExceptionRecord->ExceptionCode,e->ExceptionRecord->ExceptionAddress,GetGuiResources(GetCurrentProcess(),GR_GDIOBJECTS),uiPhase);HANDLE f=CreateFileW(crashPath,GENERIC_WRITE,FILE_SHARE_READ,0,CREATE_ALWAYS,FILE_ATTRIBUTE_NORMAL,0);if(f!=INVALID_HANDLE_VALUE){DWORD written;WriteFile(f,msg,(DWORD)std::max(0,n),&written,0);CloseHandle(f);}return EXCEPTION_EXECUTE_HANDLER;}
int WINAPI wWinMain(HINSTANCE inst,HINSTANCE,LPWSTR,int show){SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);instance=inst;CoInitializeEx(0,COINIT_APARTMENTTHREADED);GdiplusStartupInput in;GdiplusStartup(&gdip,&in,0);animationEpoch=GetTickCount64();privateFonts=std::make_unique<PrivateFontCollection>();wchar_t p[32768],a[MAX_PATH];GetModuleFileNameW(0,p,32768);exePath=p;SHGetFolderPathW(0,CSIDL_LOCAL_APPDATA,0,SHGFP_TYPE_CURRENT,a);appDir=std::wstring(a)+L"\\AsiraNative";fs::create_directories(appDir);configDir=(fs::path(appDir)/L"config").wstring();fs::create_directories(configDir);
 for(auto name:{L"Last.json",L"Offlog.json"}){
  auto old=fs::path(exePath).parent_path()/L"config"/name, dest=fs::path(configDir)/name;
  std::error_code ec;if(!fs::exists(dest,ec)&&fs::is_regular_file(old,ec)){
   std::ifstream in(old);auto data=J::parse(in,nullptr,false);
   if(data.is_object()&&data.value("format","")== "asira-nocturne-config")fs::copy_file(old,dest,fs::copy_options::skip_existing,ec);
  }
 }
wcsncpy(crashPath,(configDir+L"\\crash.txt").c_str(),32767);SetUnhandledExceptionFilter(crashRecord);std::set_terminate([](){HANDLE f=CreateFileW(crashPath,GENERIC_WRITE,FILE_SHARE_READ,0,CREATE_ALWAYS,FILE_ATTRIBUTE_NORMAL,0);if(f!=INVALID_HANDLE_VALUE){const char* text="LumisBot: C++ terminate\r\nPhase: ";DWORD n;WriteFile(f,text,(DWORD)strlen(text),&n,0);const char* phase=uiPhase;WriteFile(f,phase,(DWORD)strlen(phase),&n,0);CloseHandle(f);}ExitProcess(3);});localSchemas();try{std::ifstream f{fs::path(configDir+(offlogView?L"\\Offlog.json":L"\\Last.json"))};if(f){f>>prefs;values=prefs.value("values",J::object());migrateSurveySettings();values.erase("Login");if(!prefs.value("animation66",false)){values["ClickGUI"]["Animation"]="Slide";values["ClickGUI"]["Expand Duration"]=140;prefs["animation66"]=true;}if(prefs.contains("localEnabled")&&prefs["localEnabled"].is_object())for(auto it=prefs["localEnabled"].begin();it!=prefs["localEnabled"].end();++it)if(it.value().is_boolean()&&localDefs.count(it.key()))localOn[it.key()]=it.value().get<bool>();base=prefs.value("server",base);if(base.find("mcbot-production-b2fb.up.railway.app")!=std::string::npos||base.rfind("ttps://",0)==0)base="https://mcbot-asira.up.railway.app";}}catch(...){}auto savedFontFile=prefs.value("fontFile",std::string());loadFontFile(resourceFile(4,L"Mojangles.ttf"),false);if(!savedFontFile.empty())loadFontFile(wide(savedFontFile),false);for(auto drive:{L"C:",L"D:",L"E:"}){std::wstring f=std::wstring(drive)+L"\\XboxGames\\Minecraft for Windows\\Content\\data\\fonts\\Mojangles.ttf";if(fs::exists(f)){loadFontFile(f,false);break;}}if(prefs.contains("wallpaper"))wallpaper=readWallpaper(wide(prefs["wallpaper"].get<std::string>()));if(!wallpaper)wallpaper=readWallpaper(resourceFile(3,L"default.png"));atlas.reset(Bitmap::FromFile(resourceFile(2,L"items.png").c_str()));
try{std::ifstream file(accessServerPath());if(file){J saved;file>>saved;base=saved.value("server",base);}}catch(...){}
#ifdef ASIRA_ADMIN
const wchar_t* accessTitle=L"LumisBot · 管理コンソール";
#else
const wchar_t* accessTitle=L"LumisBot · ログイン";
#endif
http=WinHttpOpen(L"LumisBot/0.3.49",WINHTTP_ACCESS_TYPE_DEFAULT_PROXY,WINHTTP_NO_PROXY_NAME,WINHTTP_NO_PROXY_BYPASS,0);WinHttpSetTimeouts(http,8000,8000,12000,12000);
customFrameOn=!(values.contains("ClickGUI")&&values["ClickGUI"].is_object()&&values["ClickGUI"].value("Custom Title Bar",true)==false);
WNDCLASSEXW wc{};wc.cbSize=sizeof(wc);wc.hInstance=inst;wc.lpfnWndProc=wndproc;wc.lpszClassName=L"AsiraNative";wc.hCursor=LoadCursor(0,IDC_ARROW);wc.hIcon=wc.hIconSm=LoadIconW(inst,MAKEINTRESOURCEW(1));RegisterClassExW(&wc);hwnd=CreateWindowExW(WS_EX_ACCEPTFILES,wc.lpszClassName,accessTitle,WS_OVERLAPPEDWINDOW|WS_CLIPCHILDREN,CW_USEDEFAULT,CW_USEDEFAULT,1500,930,0,0,inst,0);SetWindowPos(hwnd,nullptr,0,0,0,0,SWP_FRAMECHANGED|SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER);ShowWindow(hwnd,show);UpdateWindow(hwnd);std::thread network(worker);MSG msg;while(GetMessageW(&msg,0,0,0)>0){if(editWnd&&msg.hwnd==editWnd&&msg.message==WM_KEYDOWN&&(msg.wParam==VK_ESCAPE&&!editComposing||msg.wParam==VK_RETURN&&!imeOwnsEnter(editWnd)&&(!(GetWindowLongPtrW(editWnd,GWL_STYLE)&ES_MULTILINE)||(GetAsyncKeyState(VK_CONTROL)&0x8000)))){bool send=editing.m=="HUDIGNGPT"&&msg.wParam==VK_RETURN;commitEdit();if(send)invoke(Hit{0,0,0,0,"aisend"});InvalidateRect(hwnd,0,FALSE);continue;}TranslateMessage(&msg);DispatchMessageW(&msg);}running=false;WinHttpCloseHandle(http);if(network.joinable())network.join();if(assistantThread.joinable())assistantThread.join();return 0;}


