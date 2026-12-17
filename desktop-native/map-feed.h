#pragma once
#include "map-mesh.h"

static int mapChunk(double world){return (int)std::floor(world/16.0);}

struct MapFilter {int low,high;bool bedrock,ceiling,water=false,lava=false;};
struct MapCamera {
 double x=0,z=0,zoom=1;
 bool follow=true,initialized=false;
 std::string key;
 void reset(const std::string& world,double px,double pz){
  key=world;x=px;z=pz;zoom=1;follow=true;initialized=true;
 }
 double worldSpan(double range)const{return std::clamp(range/zoom,8.,60000000.);}
 int span(double range)const{return std::clamp((int)std::round(worldSpan(range)),8,112);}
 void wheel(double steps,double relx,double relz,double range){
  const double before=worldSpan(range);
  zoom=std::clamp(zoom*std::pow(1.22,steps),.000001,16.);
  const double after=worldSpan(range);
  x=std::clamp(x+(before-after)*relx,-29999920.,29999920.);
  z=std::clamp(z+(before-after)*relz,-29999920.,29999920.);
  follow=false;
 }
};

class MapFeed{
 // Terrain columns decoded once (lumismap::Column, shared with the mesher thread).
 std::map<std::pair<int,int>,lumismap::ColumnPtr> columns;
 std::map<std::pair<int,int>,std::string> revisions;
 std::vector<std::pair<int,int>> viewport;
 std::vector<std::pair<int,int>> recent;
 J scopes=J::array(),players=J::array(),markers=J::array();
 std::string key,query,epoch;
 int minimum=-64,maximum=319;
 long long serial=0;
 bool approved(int x,int z)const{
  for(const auto&s:scopes)if(x>=s.value("x1",1)&&x<=s.value("x2",0)&&z>=s.value("z1",1)&&z<=s.value("z2",0))return true;
  return false;
 }

public:
 size_t cachedColumns()const{return columns.size();}
 std::string address(const std::string&world,int dimension,int cx,int cz,int radius){
  std::string prefix=world+"&dimension="+std::to_string(dimension);
  if(key!=prefix){key=prefix;columns.clear();epoch.clear();query.clear();revisions.clear();recent.clear();}
  std::string route=prefix+"&cx="+std::to_string(cx)+"&cz="+std::to_string(cz)+"&radius="+std::to_string(radius);
  query=route;
  viewport.clear();
  for(int z=cz-radius;z<=cz+radius;z++)for(int x=cx-radius;x<=cx+radius;x++)viewport.emplace_back(x,z);
  std::string result="/api/desktop/terrain-map?world="+route;
  if(!epoch.empty()){
   result+="&epoch="+epoch+"&rev=";
   for(size_t i=0;i<viewport.size();++i){
    if(i)result+='.';
    const auto found=revisions.find(viewport[i]);if(found!=revisions.end())result+=found->second;
   }
  }
  return result;
 }

 void absorb(const J&reply){
  if(reply.value("epoch","")!=epoch){
   columns.clear();revisions.clear();recent.clear();epoch=reply.value("epoch","");
  }
  const auto encoded=reply.value("revisions",std::vector<std::string>{});
  for(size_t i=0;i<viewport.size()&&i<encoded.size();i++){
   revisions[viewport[i]]=encoded[i];
   recent.erase(std::remove(recent.begin(),recent.end(),viewport[i]),recent.end());
   recent.push_back(viewport[i]);
  }
  while(recent.size()>400){columns.erase(recent.front());revisions.erase(recent.front());recent.erase(recent.begin());}
  minimum=reply.value("minY",-64);maximum=reply.value("maxY",319);
  scopes=reply.value("scopes",J::array());players=reply.value("players",J::array());markers=reply.value("markers",J::array());
  for(const auto&chunk:reply.value("chunks",J::array())){
   const auto id=std::make_pair(chunk.value("x",0),chunk.value("z",0));
   if(!chunk.contains("sections")||!chunk["sections"].is_object()){columns.erase(id);continue;}
   const auto found=revisions.find(id);
   auto column=lumismap::decodeColumn(chunk,minimum,maximum,found==revisions.end()?"":found->second);
   // Hide Ceiling is only applied inside approved scopes (same rule as before).
   auto editable=std::const_pointer_cast<lumismap::Column>(column);
   editable->allowedCeiling=approved(id.first*16,id.second*16)&&approved(id.first*16+15,id.second*16+15);
   columns[id]=column;
  }
 }

 // Terrain around (cx,cz) for the mesher: radius plus one ring for lighting/culling.
 lumismap::Area area(int cx,int cz,int radius)const{
  lumismap::Area out;
  for(int z=cz-radius-1;z<=cz+radius+1;z++)for(int x=cx-radius-1;x<=cx+radius+1;x++){
   auto it=columns.find({x,z});
   if(it!=columns.end())out[{x,z}]=it->second;
  }
  return out;
 }

 J image(double centerX,double centerZ,int size,MapFilter filter){
  const int left=(int)std::floor(centerX-size*.5),top=(int)std::floor(centerZ-size*.5);
  J palette=J::array({""}),cells=J::array(),heights=J::array();
  std::map<uint16_t,int> indices;
  auto&reg=lumismap::registry();
  const int low=std::max(minimum,filter.low),high=std::min(maximum,filter.high);
  lumismap::Params params;params.hideBedrock=filter.bedrock;params.hideCeiling=filter.ceiling;
  params.hideWater=filter.water;params.hideLava=filter.lava;
  lumismap::Area local;
  for(int cz=mapChunk(top)-1;cz<=mapChunk(top+size)+1;cz++)for(int cx=mapChunk(left)-1;cx<=mapChunk(left+size)+1;cx++){
   auto it=columns.find({cx,cz});if(it!=columns.end())local[{cx,cz}]=it->second;
  }
  lumismap::View view(local,params);
  for(int dz=0;dz<size;dz++)for(int dx=0;dx<size;dx++){
   const int x=left+dx,z=top+dz;
   if(!view.column(mapChunk(x),mapChunk(z))||low>high){cells.push_back(0);heights.push_back(nullptr);continue;}
   bool found=false;
   for(int y=high;y>=low;y--){
    const uint16_t id=view.at(x,y,z);
    if(id<=1)continue;
    const auto kind=reg.info(id).kind;
    if(kind==lumismap::Air||kind==lumismap::Plant||kind==lumismap::Unknown)continue;
    auto [color,fresh]=indices.emplace(id,(int)palette.size());
    if(fresh)palette.push_back(reg.name(id));
    cells.push_back(color->second);heights.push_back(y);found=true;break;
   }
   if(!found){cells.push_back(0);heights.push_back(nullptr);}
  }
  return {{"x",left},{"z",top},{"centerX",centerX},{"centerZ",centerZ},{"size",size},{"step",1},
   {"at",++serial},{"palette",std::move(palette)},{"cells",std::move(cells)},{"heights",std::move(heights)},
   {"players",players},{"markers",markers}};
 }
};

static MapCamera mapCamera;
static MapFeed mapFeed;
static float mapLeft,mapTop,mapWidth,mapHeight;
static bool mapPan=false,mapFit=false;
static float mapLastX=0,mapLastY=0;
static J mapPlayerHits=J::array();
