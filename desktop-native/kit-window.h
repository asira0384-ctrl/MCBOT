#pragma once
#include "kit-layout.h"
namespace KitWindow {
using namespace KitStudio;
static HWND win=nullptr;
static std::string bot;
static Layout layout;
static J entries=J::array(),unresolved=J::array();
static HFONT font;
static HBRUSH surface=CreateSolidBrush(RGB(24,25,33)),field=CreateSolidBrush(RGB(40,42,54));
static bool polling=false,pending=false,active=false;
enum {Name=10,Search,Category,List,Amount,Info,Status,Filter,Reload,Load,Save,Start,Stop,Create,Del,Undo,Clear,Label,Item,XYZ,Register,Known,Hint,Hot,Pack,Gear,Qty,Title,First=100};
static HWND ctl(int id){return GetDlgItem(win,id);}
static std::string read(int id){wchar_t buf[1024]={};GetWindowTextW(ctl(id),buf,1024);return utf(buf);}
static void say(int id,const std::string& s){SetWindowTextW(ctl(id),wide(s).c_str());}
static std::string fold(std::string v){for(char& c:v)if(c>='A'&&c<='Z')c+=32;return v;}
static void showHeld(){
 auto &v=layout.held;
 say(Info,v.is_null()?"Hand empty    /    Click to move or swap    ·    Shift + click for quick fill":"Holding   "+str(v,"id")+"   × "+std::to_string(v.value("count",1)));
 for(int i=0;i<41;i++)InvalidateRect(ctl(First+i),nullptr,TRUE);
}
static void filter(){
 HWND list=ctl(List);SendMessage(list,LB_RESETCONTENT,0,0);
 const auto cat=read(Category),needle=fold(read(Search));
 for(size_t i=0;i<entries.size();i++){
  auto &t=entries[i];std::string line=str(t,"label")+"    /    "+str(t,"id")+"    ["+str(t,"source")+"]";
  if(cat!="All"&&!cat.empty()&&str(t,"category")!=cat)continue;
  if(fold(line).find(needle)==std::string::npos)continue;
  int k=SendMessageW(list,LB_ADDSTRING,0,(LPARAM)wide(line).c_str());SendMessage(list,LB_SETITEMDATA,k,i);
 }
}
static void send(std::string op){
 if(!ready){say(Status,"Sign in first");return;}
 if(op=="status"&&(polling||pending))return;
 if(pending&&op!="stop")return;
 J d={{"target",bot},{"action",op},{"name",read(Name)}};
 if(op=="save"||op=="load"||op=="start"||op=="create"||op=="delete"){
  if(!std::regex_match(read(Name),std::regex("[A-Za-z0-9_-]{1,32}"))){say(Status,"Enter a kit name (letters, digits, _ or -)");return;}
 }
 if(active&&(op=="start"||op=="create"||op=="delete")){say(Status,"Stop the running job first");return;}
 if(op=="delete"){
  if(MessageBoxW(win,wide("Delete kit \""+read(Name)+"\" from the server for Bot "+bot+"?").c_str(),L"Confirm deletion",MB_YESNO|MB_DEFBUTTON2|MB_ICONWARNING)!=IDYES)return;
  d["confirm"]=read(Name);
 }
 if(op=="start"||op=="save"){
  if(!layout.held.is_null()){say(Status,"Place or clear the held item first");return;}
  d["slots"]=layout.slots;
 }
 if(op=="register"){
  int x,y,z;std::istringstream p(read(XYZ));if(!(p>>x>>y>>z)){say(Status,"Enter sign X Y Z separated by spaces");return;}
  d["at"]=J::array({x,y,z});d["id"]=read(Item);d["label"]=read(Label);
 }
 if(op=="status")polling=true;else{pending=true;say(Status,"Bot "+bot+"    /    "+op+" …");}
 enqueue("/api/desktop/kit",d,"kit");
}
static void replies(){
 std::deque<J> q;{std::lock_guard<std::mutex> lock(kitMutex);q.swap(kitReplies);}
 for(auto &r:q){
  if(str(r,"target")!=bot)continue;
  std::string op=str(r,"op");if(op=="status")polling=false;else pending=false;
  if(r.contains("error")){say(Status,str(r,"error"));continue;}
  if(r.contains("catalog")){
   entries=r["catalog"]["items"];unresolved=r["catalog"]["unknown"];
   for(auto &x:unresolved){x["category"]="Unresolved";x["source"]="manual ID needed";entries.push_back(x);}
   filter();
   std::string names="Saved   ";for(auto &n:r["names"])names+=n.get<std::string>()+"    ";
   say(Known,names);
  }
  if(op=="load"&&r["layout"]["slots"].size()==41){layout.mark();layout.slots=r["layout"]["slots"];layout.held=nullptr;showHeld();}
  auto &s=r["status"];active=r.value("active",false);
  std::string line="Bot "+bot+"   /   "+str(s,"name")+"   "+str(s,"phase");
  if(op=="save"||op=="load"||op=="register")line=op+" OK   ·   "+line;
  if(s.contains("method"))line+="    "+str(s,"method")+"    +"+std::to_string(s.value("received",0))+" / "+std::to_string(s.value("needed",0));
  if(s.contains("diff"))line+="    mismatches "+std::to_string(s["diff"].size());
  say(Status,line+"\r\n"+str(s,"reason")+" "+str(s,"response",str(s,"lastNotice")));
 }
}
static void resize(){
 RECT a;GetClientRect(win,&a);int w=a.right-32,h=a.bottom;
 int l=std::max(74,(w-8*6)/9),row=std::clamp((h-414)/5,44,78),base=h-5*row-147;
 auto put=[](int id,int x,int y,int width,int height=28){MoveWindow(ctl(id),16+x,y,width,height,TRUE);};
 put(Title,0,14,200);put(Name,205,10,170);put(Load,385,10,75);put(Save,466,10,75);put(Known,554,14,w-554);
 put(Filter,0,54,83);put(Search,85,49,w-365);put(Category,w-270,49,166,270);put(Reload,w-96,49,96);
 put(List,0,85,w,base-201);put(Hint,0,base-112,w,20);
 put(Label,0,base-87,w/5);put(Item,w/5+6,base-87,w*2/5-12);put(XYZ,w*3/5,base-87,w*2/5-112);put(Register,w-106,base-87,106);
 put(Info,0,base-47,w-315,29);put(Qty,w-302,base-47,40);put(Amount,w-260,base-51,60);put(Undo,w-192,base-51,88);put(Clear,w-97,base-51,97);
 for(int i=0;i<41;i++)put(First+i,(i%9)*(l+6),base+(i/9)*row,l,row-5);
 put(Gear,5*(l+6)+8,base+4*row+5,w-5*(l+6)-12,38);
 for(int i=0;i<4;i++)put(Start+i,i*(w+6)/4,h-136,(w+6)/4-6,35);
 put(Status,0,h-91,w,80);
}
static void make(int id,const wchar_t* cls,const std::string& value,DWORD style=0){
 auto c=CreateWindowExW(0,cls,wide(value).c_str(),WS_CHILD|WS_VISIBLE|WS_TABSTOP|style,0,0,0,0,win,(HMENU)(INT_PTR)id,instance,nullptr);
 SendMessage(c,WM_SETFONT,(WPARAM)font,TRUE);
}
static LRESULT CALLBACK proc(HWND h,UINT msg,WPARAM wp,LPARAM lp){
 try{
 if(msg==WM_CREATE){
  win=h;pending=polling=active=false;
  font=CreateFontW(-16,0,0,0,FW_NORMAL,FALSE,FALSE,FALSE,DEFAULT_CHARSET,0,0,CLEARTYPE_QUALITY,0,L"Segoe UI");
  make(Title,L"STATIC","LUMIS   /   KIT    ·    BOT "+bot);make(Filter,L"STATIC","Search");
  make(Known,L"STATIC","",SS_ENDELLIPSIS);make(Info,L"STATIC","",SS_ENDELLIPSIS);make(Qty,L"STATIC","Qty");
  make(Hint,L"STATIC","Register or correct a sign     /     Label     ·     item@metadata (e.g. arrow@25)     ·     X Y Z");
  make(Gear,L"STATIC","Helmet    Chest    Legs    Boots    Offhand\nShift + slot clears that slot");
  for(auto id:{Name,Search,Amount,Label,Item,XYZ})make(id,L"EDIT",id==Amount?"1":"",WS_BORDER|ES_AUTOHSCROLL);
  for(auto p:std::vector<std::pair<int,std::wstring>>{{Name,L"Kit name"},{Label,L"Sign label"},{Item,L"Item ID"},{XYZ,L"Sign X Y Z"}})SendMessageW(ctl(p.first),EM_SETCUEBANNER,TRUE,(LPARAM)p.second.c_str());
  make(Status,L"EDIT","",ES_READONLY|ES_MULTILINE|WS_VSCROLL);
  make(Category,L"COMBOBOX","",CBS_DROPDOWNLIST|WS_VSCROLL);
  for(auto text:{L"All",L"Weapons",L"Armor",L"Tools",L"Arrows",L"Potions",L"Blocks",L"Supplies",L"Unresolved"})SendMessageW(ctl(Category),CB_ADDSTRING,0,(LPARAM)text);
  SendMessage(ctl(Category),CB_SETCURSEL,0,0);
  make(List,L"LISTBOX","",LBS_NOTIFY|WS_VSCROLL|LBS_NOINTEGRALHEIGHT|WS_BORDER);
  for(auto p:std::vector<std::pair<int,std::string>>{{Load,"Load"},{Save,"Save"},{Reload,"Rescan"},{Register,"Register"},{Undo,"Undo"},{Clear,"Clear hand"},{Start,"Start"},{Stop,"Stop"},{Create,"Create Now"},{Del,"Delete"}})make(p.first,L"BUTTON",p.second,BS_OWNERDRAW);
  for(int i=0;i<41;i++)make(First+i,L"BUTTON","",BS_OWNERDRAW);
  SetTimer(win,1,200,nullptr);showHeld();send("scan");return 0;
 }
 if(msg==WM_GETMINMAXINFO){auto m=(MINMAXINFO*)lp;m->ptMinTrackSize={820,695};return 0;}
 if(msg==WM_SIZE&&wp!=SIZE_MINIMIZED){resize();return 0;}
 if(msg==WM_TIMER){replies();static ULONGLONG t=0;if(active&&GetTickCount64()-t>=500){send("status");t=GetTickCount64();}return 0;}
 if(msg==WM_CTLCOLORSTATIC||msg==WM_CTLCOLOREDIT||msg==WM_CTLCOLORLISTBOX){
  HDC dc=(HDC)wp;SetTextColor(dc,RGB(233,234,246));SetBkMode(dc,TRANSPARENT);return (LRESULT)(msg==WM_CTLCOLORSTATIC?surface:field);
 }
 if(msg==WM_DRAWITEM){
  auto di=(DRAWITEMSTRUCT*)lp;int id=di->CtlID;RECT rc=di->rcItem;int i=id-First;
  auto brush=CreateSolidBrush((di->itemState&ODS_SELECTED)?RGB(76,87,137):id==Start?RGB(35,111,105):id==Del?RGB(113,50,65):i>=0&&i<9?RGB(54,54,83):RGB(40,43,57));
  FillRect(di->hDC,&rc,brush);DeleteObject(brush);
  std::string line;
  if(i>=0&&i<41){
   auto &v=layout.slots[i];
   if(v.is_null())line=i<9?"H"+std::to_string(i+1):i<36?std::to_string(i-8):std::vector<std::string>{"Helmet","Chest","Legs","Boots","Offhand"}[i-36];
   else{
    auto code=str(v,"id");auto name=code.substr(0,code.find('@'));
    int sz=std::min(36,int(rc.bottom)-21);
    {Graphics g(di->hDC);drawItem(g,{{"name",name},{"count",v.value("count",1)}},(rc.right-sz)/2.f,1,sz);}
    rc.top=sz;line=name=="arrow"||name=="potion"?code:name.substr(name.find_last_of('_')+1);
   }
  }else line=read(id);
  SetBkMode(di->hDC,TRANSPARENT);SetTextColor(di->hDC,RGB(226,228,244));SelectObject(di->hDC,font);
  DrawTextW(di->hDC,wide(line).c_str(),-1,&rc,DT_CENTER|DT_VCENTER|DT_SINGLELINE|DT_END_ELLIPSIS|DT_NOPREFIX);return TRUE;
 }
 if(msg==WM_COMMAND){
  int id=LOWORD(wp),event=HIWORD(wp);bool shift=GetKeyState(VK_SHIFT)&0x8000;
  if((id==Search&&event==EN_CHANGE)||(id==Category&&event==CBN_SELCHANGE)){filter();return 0;}
  if(id==List&&event==LBN_SELCHANGE){
   int idx=SendMessage(ctl(List),LB_GETCURSEL,0,0);if(idx<0)return 0;
   auto v=entries.at((size_t)SendMessage(ctl(List),LB_GETITEMDATA,idx,0));
   SendMessage(ctl(List),LB_SETCURSEL,-1,0);
   say(Label,str(v,"label"));say(Item,str(v,"id"));
   if(v["at"].is_array()){auto a=v["at"];say(XYZ,a[0].dump()+" "+a[1].dump()+" "+a[2].dump());}else say(XYZ,"");
   if(!v.contains("id")){say(Status,"Unresolved. Enter the item ID and click Register.");return 0;}
   int count=std::stoi(read(Amount));if(count<1||count>v.value("max",1))throw std::runtime_error("Check quantity (maximum "+std::to_string(v.value("max",1))+")");
   if(!layout.pick({{"id",str(v,"id")},{"count",count}},shift))say(Status,"Hotbar and inventory full");
   showHeld();return 0;
  }
  if(event!=BN_CLICKED)return 0;
  if(id>=First&&id<First+41)layout.click(id-First,shift);
  else if(id==Undo)layout.back();
  else if(id==Clear){layout.mark();layout.held=nullptr;}
  else if(id==Reload)send("scan");else if(id==Register)send("register");else if(id==Save)send("save");else if(id==Load)send("load");
  else if(id==Start)send("start");else if(id==Stop)send("stop");else if(id==Create)send("create");else if(id==Del)send("delete");
  showHeld();return 0;
 }
 if(msg==WM_DESTROY){KillTimer(win,1);DeleteObject(font);win=nullptr;return 0;}
 }catch(const std::exception&e){say(Status,e.what());return 0;}
 return DefWindowProcW(h,msg,wp,lp);
}
static void open(std::string id){
 if(win){ShowWindow(win,SW_RESTORE);SetForegroundWindow(win);if(bot!=id)say(Status,"Close this editor to change bots");return;}
 if(bot!=id){layout=Layout{};entries=J::array();}bot=id;
 WNDCLASSW wc{};wc.hInstance=instance;wc.lpfnWndProc=proc;wc.hbrBackground=surface;wc.hCursor=LoadCursor(nullptr,IDC_ARROW);wc.lpszClassName=L"LumisKitStudio";wc.hIcon=LoadIconW(instance,MAKEINTRESOURCEW(1));RegisterClassW(&wc);
 auto h=CreateWindowW(wc.lpszClassName,wide("LumisBot    /    Kit Studio    ·    Bot "+id).c_str(),WS_OVERLAPPEDWINDOW|WS_CLIPCHILDREN,CW_USEDEFAULT,CW_USEDEFAULT,990,756,hwnd,nullptr,instance,nullptr);
 if(!h)throw std::runtime_error("Kit Studio window creation failed");ShowWindow(h,SW_SHOW);
}
}
