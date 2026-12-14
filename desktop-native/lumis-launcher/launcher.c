// Windows x64 entry point. Compiles with GNU C and no C runtime.
typedef unsigned short wide;
typedef unsigned long long u64;
typedef unsigned int u32;
typedef int i32;
typedef void *handle;
typedef u64 (*window_proc)(handle,u32,u64,u64);
typedef struct { i32 x,y; } Point;
typedef struct { i32 left,top,right,bottom; } Rect;
typedef struct {
 u32 size,style;
 window_proc proc;
 i32 class_extra,window_extra;
 handle instance,icon,cursor,background;
 const wide *menu,*name;
 handle small_icon;
} WindowClass;
typedef struct {
 handle window;
 u32 type;
 u64 wparam,lparam;
 u32 time;
 Point point;
 u32 extra;
} Message;
#define API(ret,name,args) extern ret (*win_##name) args
API(void,ExitProcess,(u32));
API(handle,GetModuleHandleW,(const wide *));
API(u32,GetEnvironmentVariableW,(const wide *,wide *,u32));
API(u32,GetFileAttributesW,(const wide *));
API(i32,CreateDirectoryW,(const wide *,handle));
API(u32,GetPrivateProfileStringW,(const wide *,const wide *,const wide *,wide *,u32,const wide *));
API(i32,WritePrivateProfileStringW,(const wide *,const wide *,const wide *,const wide *));
API(i32,MessageBoxW,(handle,const wide *,const wide *,u32));
API(i32,SetProcessDpiAwarenessContext,(handle));
API(u32,GetDpiForSystem,(void));
API(u32,GetDpiForWindow,(handle));
API(handle,LoadIconW,(handle,const wide *));
API(handle,LoadCursorW,(handle,const wide *));
API(unsigned short,RegisterClassExW,(const WindowClass *));
API(handle,CreateWindowExW,(u32,const wide *,const wide *,u32,i32,i32,i32,i32,handle,handle,handle,handle));
API(i32,ShowWindow,(handle,i32));
API(i32,DestroyWindow,(handle));
API(u64,DefWindowProcW,(handle,u32,u64,u64));
API(void,PostQuitMessage,(i32));
API(i32,GetMessageW,(Message *,handle,u32,u32));
API(i32,IsDialogMessageW,(handle,Message *));
API(i32,TranslateMessage,(const Message *));
API(u64,DispatchMessageW,(const Message *));
API(u64,SendMessageW,(handle,u32,u64,u64));
API(i32,GetWindowTextW,(handle,wide *,i32));
API(handle,SetFocus,(handle));
API(i32,MoveWindow,(handle,i32,i32,i32,i32,i32));
API(i32,SetWindowPos,(handle,handle,i32,i32,i32,i32,u32));
API(handle,CreateFontW,(i32,i32,i32,i32,i32,u32,u32,u32,u32,u32,u32,u32,u32,const wide *));
API(i32,DeleteObject,(handle));
API(handle,ShellExecuteW,(handle,const wide *,const wide *,const wide *,const wide *,i32));

static const wide app_name[]=L"LumisBot";
static const wide default_url[]=L"https://mcbot-asira.up.railway.app";
static const wide browser_file[]=L"\\Microsoft\\Edge\\Application\\msedge.exe";
static handle instance, edit, heading, connect, normal_font, title_font;
static wide settings[1024];

static i32 length(const wide *s) {
 i32 i=0;
 while (s[i]) i++;
 return i;
}

static i32 append(wide *dst, i32 capacity, const wide *src) {
 i32 n=length(dst), m=length(src);
 if (n+m>=capacity) return 0;
 for (i32 i=0;i<=m;i++) dst[n+i]=src[i];
 return 1;
}

static void message(handle owner,const wide *text) {
 win_MessageBoxW(owner,text,app_name,0x10);
}

static void settings_path(void) {
 u32 n=win_GetEnvironmentVariableW(L"LOCALAPPDATA",settings,1024);
 if(!n||n>=1024||!append(settings,1024,L"\\LumisBot")){settings[0]=0;return;}
 win_CreateDirectoryW(settings,0);
 if(!append(settings,1024,L"\\railway.ini"))settings[0]=0;
}

static i32 clean_url(wide *text) {
 i32 n=length(text);
 if(n>512||n<12) return 0;
 if(text[n-1]=='/') text[--n]=0;
 const wide prefix[]=L"https://";
 for(i32 i=0;i<8;i++) if(text[i]!=prefix[i])return 0;
 i32 i=8,dots=0;
 while(text[i]&&text[i]!=':'){
  wide c=text[i];
  if(c=='.'){
   if(i==8||text[i-1]=='.'||text[i-1]=='-'||text[i+1]=='-'||!text[i+1]||text[i+1]==':')return 0;
   dots++;
  }else if(!((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||(c=='-'&&i>8)))return 0;
  i++;
 }
 if(dots==0||text[i-1]=='-')return 0;
 if(text[i]==':'){
  if(!text[++i])return 0;
  u32 port=0;
  while(text[i]){
   if(text[i]<'0'||text[i]>'9')return 0;
   port=port*10+text[i++]-'0';
   if(port>65535)return 0;
  }
  if(!port)return 0;
 }
 return 1;
}

static i32 edge_path(wide *name) {
 const wide *envs[]={L"ProgramFiles(x86)",L"ProgramFiles",L"LOCALAPPDATA"};
 for(i32 i=0;i<3;i++){
  u32 n=win_GetEnvironmentVariableW(envs[i],name,1024);
  if(!n||n>=1024||!append(name,1024,browser_file))continue;
  u32 flags=win_GetFileAttributesW(name);
  if(flags!=0xffffffff&&!(flags&0x10))return 1;
 }
 return 0;
}

static void launch(handle parent) {
 wide url[520],edge[1024],params[540];
 win_GetWindowTextW(edit,url,520);
 if(!clean_url(url)){
  message(parent,L"Railwayの公開URLを https:// から入力してください。");
  return;
 }
 if(!edge_path(edge)){
  message(parent,L"Microsoft Edgeが見つかりません。Edgeをインストールしてください。");
  return;
 }
 params[0]=0;
 append(params,540,L"--app=");
 append(params,540,url);
 append(params,540,L"/nocturne");
 if((u64)win_ShellExecuteW(parent,L"open",edge,params,0,1)<=32){
  message(parent,L"Lumisのウィンドウを開けませんでした。");
  return;
 }
 if(!settings[0]||!win_WritePrivateProfileStringW(L"Railway",L"URL",url,settings))
  message(parent,L"接続URLを保存できませんでした。次回起動時にもう一度入力してください。");
 win_DestroyWindow(parent);
}

static i32 px(i32 n,u32 dpi){return n*(i32)dpi/96;}
static void layout(u32 dpi) {
 if(!dpi)dpi=96;
 win_MoveWindow(heading,px(23,dpi),px(20,dpi),px(450,dpi),px(35,dpi),1);
 win_MoveWindow(edit,px(24,dpi),px(68,dpi),px(438,dpi),px(29,dpi),1);
 win_MoveWindow(connect,px(330,dpi),px(116,dpi),px(132,dpi),px(34,dpi),1);
 handle previous_font=normal_font,previous_title=title_font;
 normal_font=win_CreateFontW(-px(16,dpi),0,0,0,400,0,0,0,1,0,0,5,0,L"Segoe UI");
 title_font=win_CreateFontW(-px(21,dpi),0,0,0,650,0,0,0,1,0,0,5,0,L"Segoe UI");
 win_SendMessageW(heading,0x0030,(u64)title_font,1);
 win_SendMessageW(edit,0x0030,(u64)normal_font,1);
 win_SendMessageW(connect,0x0030,(u64)normal_font,1);
 if(previous_font)win_DeleteObject(previous_font);
 if(previous_title)win_DeleteObject(previous_title);
}

static handle child(handle parent,const wide *class_name,const wide *label,u32 style,u64 id) {
 return win_CreateWindowExW(0,class_name,label,0x50000000|style,0,0,0,0,parent,(handle)id,instance,0);
}

static u64 process(handle window,u32 event,u64 wparam,u64 lparam) {
 switch(event){
  case 1: {
   wide saved[520];
   const wide *url=default_url;
   if(settings[0]&&win_GetPrivateProfileStringW(L"Railway",L"URL",default_url,saved,520,settings)&&clean_url(saved))url=saved;
   heading=child(window,L"STATIC",L"LumisBot   ·   Railway接続",0,100);
   edit=child(window,L"EDIT",url,0x00810080,102);
   connect=child(window,L"BUTTON",L"接続する",0x00010001,101);
   win_SendMessageW(edit,0x00c5,512,0);
   layout(win_GetDpiForWindow(window));
   win_SetFocus(edit);
   return 0;
  }
  case 0x0111:
   if((wparam&0xffff)==101){launch(window);return 0;}
   break;
  case 0x02e0: {
   const Rect *r=(const Rect*)lparam;
   if(r)win_SetWindowPos(window,0,r->left,r->top,r->right-r->left,r->bottom-r->top,0x14);
   layout((u32)(wparam&0xffff));
   return 0;
  }
  case 2:
   if(normal_font)win_DeleteObject(normal_font);
   if(title_font)win_DeleteObject(title_font);
   win_PostQuitMessage(0);
   return 0;
 }
 return win_DefWindowProcW(window,event,wparam,lparam);
}

void entry(void) {
 win_SetProcessDpiAwarenessContext((handle)-4LL);
 settings_path();
 instance=win_GetModuleHandleW(0);
 handle icon=win_LoadIconW(instance,(const wide*)101);
 if(!icon)icon=win_LoadIconW(0,(const wide*)32512);
 WindowClass wc={sizeof(WindowClass),0,process,0,0,instance,icon,
  win_LoadCursorW(0,(const wide*)32512),(handle)16,0,L"LumisRailwayLauncher",icon};
 if(!win_RegisterClassExW(&wc)){
  message(0,L"接続画面を初期化できません。");
  win_ExitProcess(1);return;
 }
 u32 dpi=win_GetDpiForSystem();
 if(!dpi)dpi=96;
 handle window=win_CreateWindowExW(0,wc.name,app_name,0x00ca0000,
  (-2147483647-1),(-2147483647-1),px(506,dpi),px(219,dpi),0,0,instance,0);
 if(!window){message(0,L"接続画面を開けません。");win_ExitProcess(1);return;}
 win_ShowWindow(window,5);
 Message msg;
 i32 result;
 while((result=win_GetMessageW(&msg,0,0,0))>0){
  if(msg.type==0x0100&&msg.wparam==13&&msg.window==edit){
   win_SendMessageW(window,0x0111,101,0);
   continue;
  }
  if(!win_IsDialogMessageW(window,&msg)){
   win_TranslateMessage(&msg);
   win_DispatchMessageW(&msg);
  }
 }
 win_ExitProcess(result<0?1:0);
}
