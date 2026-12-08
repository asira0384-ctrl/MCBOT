#pragma once

const Color accessInk(255,239,239,248), accessMuted(255,162,167,194);
const Color accessAccent(255,177,158,249), accessPanel(255,27,30,47);

void accessField(Graphics& g,const std::string& title,const std::string& key,
                 float x,float y,float width,const std::string& fallback=""){
 txt(g,title,x,y,width,22,accessMuted,13);
 box(g,x,y+23,width,32,Color(255,40,43,65),6);
 const auto value=sv("Login",key,fallback);
 const bool secret=key=="Admin Key"||key=="Invite or renewal code";
 if(!(editWnd&&editing.m=="Login"&&editing.k==key))
  txt(g,secret?std::string(value.size(),'*'):value,x+10,y+29,width-20,22,accessInk,13);
 hit(x,y+23,width,32,"text","Login",key);
}

void accessButton(Graphics& g,const std::string& title,float x,float y,float width,
                  const std::string& action,const std::string& parameter="",bool primary=false){
 const bool hover=loginPointerX>=x&&loginPointerX<x+width&&loginPointerY>=y&&loginPointerY<y+34;
 box(g,x,y,width,34,primary?(hover?Color(255,120,98,201):Color(255,101,81,176)):
                             (hover?Color(255,55,60,90):Color(255,39,43,65)),7);
 txt(g,title,x+11,y+8,width-20,22,accessInk,13);
 hit(x,y,width,34,action,parameter);
}

std::string accessDate(const J& record,const char* key){
 auto seconds=static_cast<__time64_t>(number(record,key)/1000);
 if(seconds<=0)return "";
 char date[40]={};
 if(auto local=_localtime64(&seconds))strftime(date,sizeof(date),"%Y/%m/%d %H:%M:%S",local);
 return date;
}

std::string accessAuditLabel(const std::string& action){
 const auto split=action.find('/');
 const auto category=action.substr(0,split);
 static const std::map<std::string,std::string> labels={
  {"approve","端末を承認"},{"invite","コードを発行"},{"activate","登録・期限更新"},
  {"revoke","アクセス解除"},{"control","Bot操作"},{"module","機能設定"},
  {"chat","チャット送信"},{"pilot-input","操縦"},{"pilot-action","操縦操作"},
  {"builder","建築"},{"access","認証"},{"protocol","バージョン変更"},
  {"inventory","インベントリ"},{"auth","Minecraft認証"},{"assistant","Lumis"}
 };
 const auto label=labels.find(category);
 if(label==labels.end())return action;
 return label->second+(split==std::string::npos?"":" / "+action.substr(split+1));
}

void drawDeviceAccess(Graphics& g,float W,float H){
 fontName=L"Yu Gothic UI";
 g.Clear(Color(255,17,19,31));
 LinearGradientBrush gradient(PointF(0,0),PointF(W,H),Color(255,38,32,70),Color(255,15,20,34));
 g.FillRectangle(&gradient,0.f,0.f,W,H);
#ifdef ASIRA_ADMIN
 const float width=std::max(390.f,std::min(1140.f,W-48));
 const std::string pageTitle="管理コンソール";
#else
 const float width=std::max(390.f,std::min(690.f,W-48));
 const std::string pageTitle="ログイン・アカウント登録";
#endif
 const float x=(W-width)*.5f, gap=16;
 txt(g,"Asira",x,22,100,32,accessAccent,25);
 txt(g,pageTitle,x+105,30,width-105,24,accessInk,17);
 box(g,x,65,width,76,accessPanel,10);
 std::string server;
 {std::lock_guard<std::mutex> lock(networkConfigMutex);server=base;}
 accessField(g,"Railwayの公開URL","Server URL",x+16,74,width-140,server);
 accessButton(g,"接続先を適用",x+width-116,96,100,"access-server");
#ifdef ASIRA_ADMIN
 const bool connected=adminView.contains("devices");
 const bool columns=width>=790;
 const float left=columns?354:width;
 const float top=153, secondY=columns?top:top+398;
 const float rightX=columns?x+left+gap:x, right=columns?width-left-gap:width;
 box(g,x,top,left,connected?411:192,accessPanel,10);
 txt(g,"管理者ログイン",x+17,top+13,left-34,25,accessInk,19);
 accessField(g,"管理キー","Admin Key",x+17,top+46,left-34);
 accessButton(g,connected?"一覧を更新":"管理画面にログイン",x+17,top+109,left-34,"device-admin","audit",!connected);
 if(!connected){
  txt(g,"Railwayの ASIRA_ADMIN_KEY を入力します。",x+17,top+152,left-34,32,accessMuted,13);
 }else{
  box(g,x+17,top+155,left-34,1,Color(255,57,63,87),0);
  txt(g,"アカウントと端末",x+17,top+166,left-34,25,accessInk,17);
  accessField(g,"利用者ID（例：Asira）","Account ID F",x+17,top+199,left-34);
  accessField(g,"端末ID（一覧からも選択可）","Device ID F",x+17,top+261,left-34);
  accessButton(g,"承認して登録コード発行",x+17,top+327,left-34,"device-admin","register",true);
  accessButton(g,"期限更新コード",x+17,top+371,(left-42)*.5f,"device-admin","renew");
  accessButton(g,"アクセス解除",x+25+(left-42)*.5f,top+371,(left-42)*.5f,"device-admin","revoke");
  box(g,x,top+418,left,82,accessPanel,10);
  txt(g,issuedCode.empty()?"発行したコードはここに表示されます。":"発行したコード（24時間・1回限り）",x+17,top+428,left-34,23,accessMuted,13);
  if(!issuedCode.empty())accessButton(g,"コードをコピー",x+17,top+456,left-34,"access-copy-code","",true);

  const auto& rows=arrayMember(adminView,adminTab?"audit":"devices");
  const float listHeight=std::max(174.f,H-secondY-73);
  box(g,rightX,secondY,right,listHeight,accessPanel,10);
  accessButton(g,"登録端末",rightX+16,secondY+13,110,"access-tab","devices",!adminTab);
  accessButton(g,"操作ログ",rightX+135,secondY+13,110,"access-tab","audit",adminTab!=0);
  const int perPage=std::max(1,int((listHeight-111)/51));
  const int pages=std::max(1,(int(rows.size())+perPage-1)/perPage);
  const int page=std::min(adminPage,pages-1);
  float y=secondY+58;
  if(rows.empty())txt(g,adminTab?"操作ログはまだありません。":"端末の申請が届くとここに表示されます。",rightX+16,y,right-34,29,accessMuted,13);
  for(int i=page*perPage;i<std::min(int(rows.size()),(page+1)*perPage);++i){
   const auto& row=rows[rows.size()-1-i];
   box(g,rightX+15,y,right-30,46,Color(255,34,38,58),6);
   if(adminTab){
    txt(g,accessDate(row,"at")+"    "+str(row,"actor")+"    "+accessAuditLabel(str(row,"action")),rightX+25,y+4,right-50,22,accessInk,13);
    txt(g,str(row,"detail"),rightX+25,y+25,right-50,18,accessMuted,11);
   }else{
    std::string status=row.value("revoked",false)?"解除済み":row.contains("account")?"登録済み":row.contains("approvedFor")?"承認済み":"承認待ち";
    const auto seen=accessDate(row,"lastSeen");
    const auto name=str(row,"label");
    txt(g,status+"  /  "+(name.empty()?"名前なし":name)+"  /  "+str(row,"account",str(row,"approvedFor","—"))+(seen.empty()?"":"  /  最終 "+seen),rightX+25,y+4,right-50,22,accessInk,13);
    txt(g,str(row,"id"),rightX+25,y+24,right-50,18,accessMuted,11);
    hit(rightX+15,y,right-30,46,"access-select","","",row);
   }
   y+=51;
  }
  const float paging=secondY+listHeight-43;
  if(page>0)accessButton(g,"前へ",rightX+16,paging,72,"access-page","prev");
  if(page+1<pages)accessButton(g,"次へ",rightX+right-88,paging,72,"access-page","next");
  txt(g,std::to_string(page+1)+" / "+std::to_string(pages),rightX+106,paging+8,right-210,23,accessMuted,12);
 }
#else
 const float top=153;
 box(g,x,top,width,390,accessPanel,10);
 const float body=x+22, inner=width-44;
 const bool newDevice=deviceIdShown.empty()||deviceInvalid;
 const std::string step=newDevice?"1   端末を申請":deviceApproved?"3   コードでログイン":"2   管理者の承認を待つ";
 txt(g,step,body,top+20,inner,33,accessInk,22);
 if(newDevice){
  txt(g,"このPCの端末IDを発行します。発行後、IDを管理者に渡してください。",body,top+63,inner,45,accessMuted,14);
  accessField(g,"端末の表示名（任意）","PC Label (optional)",body,top+115,inner);
  accessButton(g,deviceInvalid?"新しい端末IDを申請":"端末IDを発行する",body,top+185,inner,"device-enroll","",true);
  accessButton(g,"WindowsのPC名を使って申請する",body,top+230,inner,"device-enroll-named");
  accessButton(g,"保存済みの端末でログイン",body,top+278,inner,"device-retry");
 }else{
  txt(g,deviceApproved?"承認された利用者ID  "+deviceAccount:"下の端末IDを管理者に送り、登録コードを受け取ってください。",body,top+60,inner,45,accessMuted,14);
  box(g,body,top+113,inner,37,Color(255,40,43,65),6);
  txt(g,deviceIdShown,body+12,top+123,inner-24,22,accessInk,13);
  accessButton(g,"端末IDをコピー",body,top+160,inner,"device-copy");
  if(deviceApproved){
   accessField(g,"登録コード・期限更新コード","Invite or renewal code",body,top+211,inner);
   accessButton(g,"コードで登録・ログイン",body,top+280,inner,"device-redeem","",true);
  }
  accessButton(g,deviceApproved?"保存済みの端末でログイン":"承認状況を確認",body,top+(deviceApproved?326:221),inner,"device-retry");
 }
#endif
 if(!accessStatus.empty()||accessBusy){
  const float statusY=std::max(550.f,H-57);
  box(g,x,statusY,width,45,accessError?Color(255,78,39,60):Color(255,36,44,70),8);
  txt(g,accessStatus,x+14,statusY+9,width-26,33,accessError?Color(255,255,185,197):accessInk,13);
 }
}
