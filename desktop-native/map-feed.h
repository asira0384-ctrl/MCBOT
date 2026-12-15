#pragma once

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
 struct Layer{
  std::vector<std::string> palette;
  std::array<unsigned short,4096> blocks{};
 };
 struct Tile{std::map<int,Layer> layers;};
 std::map<std::pair<int,int>,Tile> tiles;
 std::map<std::pair<int,int>,std::string> revisions;
 std::vector<std::pair<int,int>> viewport;
 std::vector<std::pair<int,int>> recent;
 J scopes=J::array(),players=J::array(),markers=J::array();
 std::string key,query,epoch;
 int minimum=-64,maximum=319;
 long long serial=0;

 static bool knownAir(const std::string&n){return n=="air"||n=="cave_air"||n=="void_air";}
 bool approved(int x,int z)const{
  for(const auto&s:scopes)if(x>=s.value("x1",1)&&x<=s.value("x2",0)&&z>=s.value("z1",1)&&z<=s.value("z2",0))return true;
  return false;
 }
 static const std::string& at(const Tile&t,int x,int y,int z){
  static const std::string unknown;
  auto i=t.layers.find(mapChunk(y));
  if(i==t.layers.end())return unknown;
  const auto&l=i->second;
  int id=l.blocks[(y&15)*256+(z&15)*16+(x&15)];
  return id<(int)l.palette.size()?l.palette[id]:unknown;
 }

public:
 std::string address(const std::string&world,int dimension,int cx,int cz,int radius){
  std::string prefix=world+"&dimension="+std::to_string(dimension);
  if(key!=prefix){key=prefix;tiles.clear();epoch.clear();query.clear();revisions.clear();recent.clear();}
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
   tiles.clear();revisions.clear();recent.clear();epoch=reply.value("epoch","");
  }
  const auto encoded=reply.value("revisions",std::vector<std::string>{});
  for(size_t i=0;i<viewport.size()&&i<encoded.size();i++){
   revisions[viewport[i]]=encoded[i];
   recent.erase(std::remove(recent.begin(),recent.end(),viewport[i]),recent.end());
   recent.push_back(viewport[i]);
  }
  while(recent.size()>96){tiles.erase(recent.front());revisions.erase(recent.front());recent.erase(recent.begin());}
  minimum=reply.value("minY",-64);maximum=reply.value("maxY",319);
  scopes=reply.value("scopes",J::array());players=reply.value("players",J::array());markers=reply.value("markers",J::array());
  for(const auto&chunk:reply.value("chunks",J::array())){
   const auto id=std::make_pair(chunk.value("x",0),chunk.value("z",0));
   if(!chunk.contains("sections")||!chunk["sections"].is_object()){tiles.erase(id);continue;}
   Tile tile;
   for(auto it=chunk["sections"].begin();it!=chunk["sections"].end();++it){
    const auto&section=it.value();
    Layer layer;layer.palette=section.value("palette",std::vector<std::string>{});
    const auto&runs=section["runs"];
    int index=0;
    for(size_t i=0;i+1<runs.size()&&index<4096;i+=2){
     const int name=runs[i].get<int>(),length=std::clamp(runs[i+1].get<int>(),0,4096-index);
     if(name>=0&&name<=(int)UINT16_MAX)std::fill_n(layer.blocks.begin()+index,length,(unsigned short)name);
     index+=length;
    }
    tile.layers.emplace(std::stoi(it.key()),std::move(layer));
   }
   tiles[id]=std::move(tile);
  }
 }

 J image(double centerX,double centerZ,int size,MapFilter filter){
  const int left=(int)std::floor(centerX-size*.5),top=(int)std::floor(centerZ-size*.5);
  J palette=J::array({""}),cells=J::array(),heights=J::array();
  std::map<std::string,int> indices;
  const int low=std::max(minimum,filter.low),high=std::min(maximum,filter.high);
  for(int dz=0;dz<size;dz++)for(int dx=0;dx<size;dx++){
   const int x=left+dx,z=top+dz;
   const auto it=tiles.find({mapChunk(x),mapChunk(z)});
   if(it==tiles.end()||low>high){cells.push_back(0);heights.push_back(nullptr);continue;}
   const auto&t=it->second;
   int max=high;
   if(filter.ceiling&&approved(x,z)){
    bool solidRoof=false;
    for(int y=maximum;y>=minimum;y--){
     const std::string&n=at(t,x,y,z);
     if(n.empty()||n=="unknown")break;
     if(knownAir(n)){if(solidRoof)max=std::min(max,y);break;}
     solidRoof=true;
    }
   }
   bool found=false;
   for(int y=max;y>=low;y--){
    const std::string&n=at(t,x,y,z);
    if(n.empty()||n=="unknown"||knownAir(n)||(filter.bedrock&&n=="bedrock")||(filter.water&&n.find("water")!=std::string::npos)||(filter.lava&&n.find("lava")!=std::string::npos))continue;
    auto [color,fresh]=indices.emplace(n,(int)palette.size());
    if(fresh)palette.push_back(n);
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
