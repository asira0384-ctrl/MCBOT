#pragma once
// v0.3.49: custom window title bar. The Windows caption (white bar with the
// minimise/maximise/close buttons) and the "Lumis" row under it are merged
// into one taller bar drawn by LumisBot:
//  - WM_NCCALCSIZE removes the caption; the resize borders and the DWM
//    shadow stay (WS_OVERLAPPEDWINDOW is kept, so snapping, the system
//    menu, Win+arrow keys and minimise/maximise animations still work).
//  - WM_NCHITTEST: empty parts of the bar are HTCAPTION (drag, double-click
//    to maximise, right-click system menu); its controls stay HTCLIENT; the
//    top few pixels are the top resize edge when not maximised.
//  - ClickGUI settings: Custom Title Bar (off = Windows caption as before),
//    Bar Height, Title Bar colour/alpha, Title Text, Title Buttons.
// Included by main.cpp after the drawing helpers.
#include "topbar-layout.h"

bool customFrameOn=true;          // read at start-up, switched by the setting
bool winButtonDown=false;
constexpr float kWinButtonW=46;

float titleBarHeight(){
 if(!ready)return 34;
 return (float)std::clamp(nv("ClickGUI","Bar Height",46),36.0,72.0);
}
float windowButtonsWidth(){return customFrameOn?kWinButtonW*3:0;}
// Top of the content area below the bar (logical units).
float contentTop(){return ready?titleBarHeight():0;}

int frameThickness(HWND w){const UINT dpi=GetDpiForWindow(w);return GetSystemMetricsForDpi(SM_CYFRAME,dpi)+GetSystemMetricsForDpi(SM_CXPADDEDBORDER,dpi);}

void applyFrameSetting(HWND w,bool on){
 if(on==customFrameOn)return;customFrameOn=on;
 SetWindowPos(w,nullptr,0,0,0,0,SWP_FRAMECHANGED|SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER|SWP_NOACTIVATE);
}

// Logical cursor position (for hover effects drawn inside paint).
bool cursorLogical(float& x,float& y){POINT p;if(!GetCursorPos(&p)||!ScreenToClient(hwnd,&p))return false;x=p.x/(float)guiScale;y=p.y/(float)guiScale;return true;}

void drawWindowButtons(Graphics& g,float W,float H){
 if(!customFrameOn)return;
 float mx=-1,my=-1;cursorLogical(mx,my);
 const Color ink=ready?color(sv("ClickGUI","Title Buttons","#cfc8dc")):Color(255,220,214,236);
 const bool zoomed=IsZoomed(hwnd);
 const char* names[3]={"win-min","win-max","win-close"};
 for(int i=0;i<3;++i){
  const float x=W-kWinButtonW*(3-i),w=kWinButtonW;
  const bool over=mx>=x&&mx<x+w&&my>=0&&my<H;
  if(over){box(g,x,0,w,H,i==2?Color(255,196,43,28):Color(40,255,255,255),0);}
  const Color c=over&&i==2?Color(255,255,255,255):ink;
  Pen pen(c,1.1f);const float cx=x+w/2,cy=H/2;
  if(i==0)g.DrawLine(&pen,cx-5,cy+.5f,cx+5,cy+.5f);
  else if(i==1){if(zoomed){g.DrawRectangle(&pen,cx-5,cy-3,8.f,8.f);g.DrawLine(&pen,cx-3,cy-5,cx+5,cy-5);g.DrawLine(&pen,cx+5,cy-5,cx+5,cy+3);}else g.DrawRectangle(&pen,cx-5,cy-5,10.f,10.f);}
  else{g.DrawLine(&pen,cx-5,cy-5,cx+5,cy+5);g.DrawLine(&pen,cx-5,cy+5,cx+5,cy-5);}
  hit(x,0,w,H,names[i]);
 }
}

// Background of the bar; the controls are drawn by paint() on top.
void drawTitleBarBase(Graphics& g,float W){
 const float H=titleBarHeight();
 box(g,0,0,W,H,color(sv("ClickGUI","Title Bar","#1a1b26"),(int)(nv("ClickGUI","Title Bar Alpha",96)*2.55)),0);
 box(g,0,H-1,W,1,theme("Accent",46),0);
 const float size=std::clamp(H*.46f,17.f,30.f);
 txt(g,"Lumis",15,(H-size*1.45f)/2,110,size*1.5f,color(sv("ClickGUI","Title Text","#f0ecf6")),size);
}

bool windowButtonsHovered(float x,float y){return customFrameOn&&y>=0&&y<titleBarHeight()&&x>=cw/(float)guiScale-windowButtonsWidth();}

// WM_NCHITTEST for the custom bar. `def` is DefWindowProc's answer.
LRESULT titleBarHitTest(HWND w,LPARAM lp,LRESULT def){
 if(!customFrameOn||def!=HTCLIENT)return def;
 POINT pt{GET_X_LPARAM(lp),GET_Y_LPARAM(lp)};ScreenToClient(w,&pt);
 if(!IsZoomed(w)){const int f=frameThickness(w);if(pt.y<f){if(pt.x<f*2)return HTTOPLEFT;if(pt.x>=cw-f*2)return HTTOPRIGHT;return HTTOP;}}
 const float x=pt.x/(float)inputScale,y=pt.y/(float)inputScale;
 if(y>=titleBarHeight())return HTCLIENT;
 if(pilotView&&ready)return HTCLIENT;
 std::lock_guard<std::recursive_mutex> l(dataMutex);
 for(auto it=hits.rbegin();it!=hits.rend();++it)if(x>=it->x&&x<=it->x+it->w&&y>=it->y&&y<=it->y+it->h){if(it->type=="block")break;return HTCLIENT;}
 return HTCAPTION;
}
