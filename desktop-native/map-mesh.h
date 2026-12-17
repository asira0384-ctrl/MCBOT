#pragma once
// LumisBot map terrain storage and meshing.
// Platform-neutral (no Windows headers) so it can be unit tested on Linux.
//
//  * Column      : one 16x16 chunk column decoded from /api/desktop/terrain-map.
//                  Only sections actually received are stored; missing ones stay
//                  "unknown" and are never invented.
//  * surfaceMesh : 3D mode. Natural terrain shell lit by a skylight flood fill
//                  (sky-visible air), per-vertex ambient occlusion and a sun
//                  direction. Distant chunks use a coarser LOD heightfield.
//  * volumeMesh  : 4D mode. Every block inside an altitude range, with optional
//                  X/Y/Z section plane. Flat shading + altitude colouring and
//                  greedy merging. Caves and buried structures become visible.
#include <array>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <memory>
#include <mutex>
#include <string>
#include <unordered_map>
#include <vector>
#include <algorithm>

namespace lumismap {

enum Kind : uint8_t { Unknown = 0, Air = 1, Solid = 2, Water = 3, Lava = 4, Glass = 5, Plant = 6, Leaves = 7 };

struct BlockInfo { uint32_t rgb = 0x808080; Kind kind = Solid; bool bedrock = false; uint8_t alpha = 255; };

inline uint32_t rgb(int r, int g, int b) { return (uint32_t(r) << 16) | (uint32_t(g) << 8) | uint32_t(b); }

// Average texture colours close to vanilla Minecraft (map/top view).
inline BlockInfo describeBlock(const std::string& raw) {
 std::string n = raw;
 if (n.rfind("minecraft:", 0) == 0) n = n.substr(10);
 BlockInfo b;
 auto has = [&](const char* s) { return n.find(s) != std::string::npos; };
 auto ends = [&](const char* s) { size_t l = std::strlen(s); return n.size() >= l && n.compare(n.size() - l, l, s) == 0; };
 if (n.empty() || n == "unknown") { b.kind = Unknown; return b; }
 if (n == "air" || n == "cave_air" || n == "void_air" || n == "barrier" || n == "structure_void" || n == "light_block" ||
     n.rfind("light_block", 0) == 0 || n == "moving_block") { b.kind = Air; return b; }
 static const std::unordered_map<std::string, uint32_t> exact = {
  {"grass_block",rgb(106,163,70)},{"grass",rgb(106,163,70)},{"dirt",rgb(134,96,67)},{"coarse_dirt",rgb(119,85,59)},
  {"rooted_dirt",rgb(144,103,76)},{"podzol",rgb(106,75,45)},{"mycelium",rgb(111,99,105)},{"farmland",rgb(143,102,70)},
  {"dirt_path",rgb(148,122,65)},{"grass_path",rgb(148,122,65)},{"mud",rgb(60,57,60)},{"moss_block",rgb(89,109,45)},
  {"stone",rgb(125,125,125)},{"cobblestone",rgb(122,122,122)},{"mossy_cobblestone",rgb(110,118,94)},
  {"smooth_stone",rgb(158,158,158)},{"stone_bricks",rgb(122,121,122)},{"stonebrick",rgb(122,121,122)},
  {"deepslate",rgb(80,80,82)},{"cobbled_deepslate",rgb(77,77,80)},{"tuff",rgb(108,109,102)},{"calcite",rgb(223,224,220)},
  {"granite",rgb(149,103,86)},{"diorite",rgb(188,188,189)},{"andesite",rgb(136,136,137)},{"dripstone_block",rgb(134,107,92)},
  {"sand",rgb(219,207,163)},{"red_sand",rgb(190,102,33)},{"sandstone",rgb(216,203,155)},{"red_sandstone",rgb(181,98,31)},
  {"gravel",rgb(131,127,126)},{"clay",rgb(160,166,179)},{"bedrock",rgb(85,85,85)},
  {"snow",rgb(249,254,254)},{"snow_layer",rgb(249,254,254)},{"powder_snow",rgb(248,253,253)},
  {"water",rgb(56,104,214)},{"flowing_water",rgb(56,104,214)},{"lava",rgb(214,96,18)},{"flowing_lava",rgb(214,96,18)},
  {"ice",rgb(145,183,253)},{"packed_ice",rgb(141,180,250)},{"blue_ice",rgb(116,167,253)},{"frosted_ice",rgb(140,181,252)},
  {"netherrack",rgb(97,38,38)},{"nether_bricks",rgb(44,21,26)},{"nether_brick",rgb(44,21,26)},{"soul_sand",rgb(81,62,50)},
  {"soul_soil",rgb(75,57,46)},{"basalt",rgb(80,81,86)},{"polished_basalt",rgb(99,98,100)},{"blackstone",rgb(42,36,41)},
  {"glowstone",rgb(171,131,84)},{"crimson_nylium",rgb(130,31,31)},{"warped_nylium",rgb(43,114,101)},
  {"nether_wart_block",rgb(114,2,2)},{"warped_wart_block",rgb(22,119,121)},{"shroomlight",rgb(240,146,70)},
  {"magma",rgb(142,63,31)},{"magma_block",rgb(142,63,31)},{"ancient_debris",rgb(94,66,58)},{"quartz_ore",rgb(117,65,62)},
  {"nether_gold_ore",rgb(115,54,42)},{"end_stone",rgb(219,222,158)},{"end_bricks",rgb(218,224,162)},
  {"obsidian",rgb(15,10,24)},{"crying_obsidian",rgb(32,10,60)},{"purpur_block",rgb(169,125,169)},
  {"quartz_block",rgb(235,229,222)},{"terracotta",rgb(152,94,67)},{"hardened_clay",rgb(152,94,67)},
  {"bricks",rgb(150,97,83)},{"brick_block",rgb(150,97,83)},{"coal_ore",rgb(105,105,105)},{"iron_ore",rgb(136,129,122)},
  {"copper_ore",rgb(124,125,120)},{"gold_ore",rgb(143,140,125)},{"redstone_ore",rgb(133,107,107)},
  {"lapis_ore",rgb(99,110,132)},{"diamond_ore",rgb(121,141,140)},{"emerald_ore",rgb(117,136,124)},
  {"deepslate_coal_ore",rgb(74,74,76)},{"deepslate_iron_ore",rgb(106,99,94)},{"deepslate_copper_ore",rgb(92,93,89)},
  {"deepslate_gold_ore",rgb(115,102,78)},{"deepslate_redstone_ore",rgb(104,73,74)},{"deepslate_lapis_ore",rgb(79,90,115)},
  {"deepslate_diamond_ore",rgb(83,106,106)},{"deepslate_emerald_ore",rgb(78,104,87)},
  {"iron_block",rgb(220,220,220)},{"gold_block",rgb(246,208,61)},{"diamond_block",rgb(98,237,228)},
  {"emerald_block",rgb(42,203,87)},{"redstone_block",rgb(175,24,5)},{"lapis_block",rgb(30,67,140)},
  {"coal_block",rgb(16,15,15)},{"copper_block",rgb(192,107,79)},{"netherite_block",rgb(66,61,63)},
  {"hay_block",rgb(166,136,38)},{"pumpkin",rgb(198,118,24)},{"melon_block",rgb(111,144,30)},{"melon",rgb(111,144,30)},
  {"cactus",rgb(85,127,43)},{"bamboo",rgb(93,144,19)},{"bookshelf",rgb(117,94,59)},{"chest",rgb(162,115,49)},
  {"trapped_chest",rgb(162,115,49)},{"ender_chest",rgb(36,49,51)},{"barrel",rgb(134,100,58)},{"crafting_table",rgb(129,102,63)},
  {"furnace",rgb(110,110,110)},{"tnt",rgb(182,58,42)},{"sponge",rgb(195,192,74)},{"slime",rgb(111,192,91)},
  {"honey_block",rgb(251,185,52)},{"prismarine",rgb(99,156,151)},{"sea_lantern",rgb(172,199,190)},
  {"mangrove_roots",rgb(74,59,38)},{"muddy_mangrove_roots",rgb(68,58,46)},{"sculk",rgb(13,30,36)},
  {"amethyst_block",rgb(133,97,191)},{"budding_amethyst",rgb(132,96,186)},{"smooth_basalt",rgb(72,72,78)},
 };
 auto found = exact.find(n);
 static const std::pair<const char*, uint32_t> dyes[] = {
  {"light_blue",rgb(58,175,217)},{"light_gray",rgb(142,142,134)},{"silver",rgb(142,142,134)},{"white",rgb(234,236,237)},
  {"orange",rgb(240,118,19)},{"magenta",rgb(189,68,179)},{"yellow",rgb(248,197,39)},{"lime",rgb(112,185,25)},
  {"pink",rgb(237,141,172)},{"gray",rgb(62,68,71)},{"cyan",rgb(21,137,145)},{"purple",rgb(121,42,172)},
  {"blue",rgb(53,57,157)},{"brown",rgb(114,71,40)},{"green",rgb(84,109,27)},{"red",rgb(160,39,34)},{"black",rgb(20,21,25)}};
 if (found != exact.end()) b.rgb = found->second;
 else {
  bool colored = false;
  if (has("wool") || has("concrete") || has("terracotta") || has("glass") || has("carpet") || has("shulker") || has("candle") || has("bed")) {
   for (auto& d : dyes) if (n.rfind(d.first, 0) == 0 || has((std::string("_") + d.first).c_str())) { b.rgb = d.second; colored = true; break; }
   if (colored && has("terracotta")) { int r = (b.rgb >> 16) & 255, g = (b.rgb >> 8) & 255, bl = b.rgb & 255; b.rgb = rgb((r + 152) / 2, (g + 94) / 2, (bl + 67) / 2); }
  }
  if (!colored) {
   struct Wood { const char* name; uint32_t log, planks, leaves; };
   static const Wood woods[] = {
    {"dark_oak",rgb(60,46,26),rgb(66,43,20),rgb(55,105,28)},{"oak",rgb(109,85,50),rgb(162,130,78),rgb(72,130,40)},
    {"spruce",rgb(58,37,16),rgb(114,84,48),rgb(52,86,52)},{"birch",rgb(216,215,210),rgb(192,175,121),rgb(100,140,60)},
    {"jungle",rgb(85,67,25),rgb(160,115,80),rgb(60,140,30)},{"acacia",rgb(103,96,86),rgb(168,90,50),rgb(80,120,35)},
    {"mangrove",rgb(84,66,36),rgb(117,54,48),rgb(70,120,30)},{"cherry",rgb(54,33,44),rgb(226,178,172),rgb(229,172,194)},
    {"crimson",rgb(92,25,29),rgb(101,48,70),rgb(114,2,2)},{"warped",rgb(58,58,77),rgb(43,104,99),rgb(22,119,121)},
    {"azalea",rgb(109,85,50),rgb(162,130,78),rgb(90,120,45)},{"pale_oak",rgb(87,80,77),rgb(228,218,216),rgb(120,128,110)}};
   for (auto& w : woods) if (has(w.name)) {
    b.rgb = has("leaves") ? w.leaves : (has("log") || has("wood") || has("stem") || has("hyphae")) ? w.log : w.planks; colored = true; break;
   }
   if (!colored) {
    if (has("leaves")) b.rgb = rgb(72,130,40);
    else if (has("water")) b.rgb = rgb(56,104,214);
    else if (has("lava")) b.rgb = rgb(214,96,18);
    else if (has("log") || has("wood")) b.rgb = rgb(109,85,50);
    else if (has("planks") || has("door") || has("fence") || has("trapdoor")) b.rgb = rgb(162,130,78);
    else if (has("deepslate")) b.rgb = rgb(80,80,82);
    else if (has("blackstone")) b.rgb = rgb(42,36,41);
    else if (has("nether")) b.rgb = rgb(97,38,38);
    else if (has("sandstone")) b.rgb = rgb(216,203,155);
    else if (has("sand")) b.rgb = rgb(219,207,163);
    else if (has("quartz")) b.rgb = rgb(235,229,222);
    else if (has("copper")) b.rgb = rgb(160,120,90);
    else if (has("prismarine")) b.rgb = rgb(99,156,151);
    else if (has("purpur")) b.rgb = rgb(169,125,169);
    else if (has("brick")) b.rgb = rgb(122,121,122);
    else if (has("ore")) b.rgb = rgb(125,125,125);
    else if (has("snow")) b.rgb = rgb(249,254,254);
    else if (has("ice")) b.rgb = rgb(145,183,253);
    else if (has("dirt") || has("mud")) b.rgb = rgb(134,96,67);
    else if (has("moss")) b.rgb = rgb(89,109,45);
    else if (has("coral")) b.rgb = rgb(200,90,140);
    else if (has("mushroom")) b.rgb = rgb(150,110,90);
    else if (has("stone") || has("cobble") || has("slab") || has("stairs") || has("wall")) b.rgb = rgb(125,125,125);
   }
  }
 }
 // Classification.
 if (n == "water" || n == "flowing_water" || ends("_water")) { b.kind = Water; b.alpha = 165; }
 else if (n == "lava" || n == "flowing_lava") b.kind = Lava;
 else if (has("leaves")) b.kind = Leaves;
 else if (has("glass") || n == "ice" || n == "frosted_ice" || n == "slime" || n == "honey_block") { b.kind = Glass; b.alpha = n.find("ice") != std::string::npos ? 200 : 110; }
 else {
  static const char* plants[] = {"short_grass","tall_grass","tallgrass","fern","flower","dandelion","poppy","orchid","allium",
   "azure_bluet","tulip","oxeye","cornflower","lily_of_the_valley","wither_rose","sunflower","lilac","rose_bush","peony",
   "torch","rail","sapling","seagrass","kelp","vine","button","lever","pressure_plate","redstone_wire","sign","banner",
   "ladder","web","dead_bush","deadbush","sugar_cane","reeds","wheat","carrots","potatoes","beetroot","berry_bush",
   "lily_pad","waterlily","fire","tripwire","sea_pickle","nether_sprouts","roots","fungus","glow_lichen","hanging",
   "dripleaf","spore_blossom","pointed_dripstone","lantern","flower_pot","skull","head","frame","candle","string",
   "repeater","comparator","cocoa","bush","leaf_litter","pink_petals","lichen","scaffolding"};
  bool mushroomBlock = has("mushroom_block") || has("mushroom_stem");
  for (auto p : plants) if (has(p)) { b.kind = Plant; break; }
  if ((has("mushroom") && !mushroomBlock) || (has("_coral") && !has("coral_block"))) b.kind = Plant;
  if (has("_leaves")) b.kind = Leaves;
 }
 b.bedrock = n == "bedrock";
 return b;
}

// Append-only block registry shared by the network thread and the mesher.
class Registry {
 static constexpr size_t Capacity = 8192;
 std::array<BlockInfo, Capacity> infos{};
 std::array<std::string, Capacity> names{};
 std::atomic<size_t> count{0};
 std::unordered_map<std::string, uint16_t> ids;
 std::mutex lock;
public:
 Registry() { id("unknown"); id("air"); }
 uint16_t id(const std::string& name) {
  std::lock_guard<std::mutex> guard(lock);
  auto it = ids.find(name);
  if (it != ids.end()) return it->second;
  size_t n = count.load(std::memory_order_relaxed);
  if (n >= Capacity) return 0;
  infos[n] = describeBlock(name);
  names[n] = name;
  ids.emplace(name, (uint16_t)n);
  count.store(n + 1, std::memory_order_release);
  return (uint16_t)n;
 }
 const BlockInfo& info(uint16_t id) const {
  static const BlockInfo unknown{0, Unknown};
  return id < count.load(std::memory_order_acquire) ? infos[id] : unknown;
 }
 const std::string& name(uint16_t id) const {
  static const std::string empty;
  return id < count.load(std::memory_order_acquire) ? names[id] : empty;
 }
};
inline Registry& registry() { static Registry r; return r; }

using Section = std::array<uint16_t, 4096>; // index (y&15)*256 + (z&15)*16 + (x&15)

struct Column {
 int cx = 0, cz = 0, minSection = -4;
 std::vector<std::shared_ptr<const Section>> sections; // null = not received
 std::string revision;
 uint64_t serial = 0;          // unique per decoded column (cache key for meshes)
 bool allowedCeiling = false;  // inside an approved scope (Hide Ceiling only applies there)
 uint16_t get(int lx, int y, int lz) const {
  int s = (y >> 4) - minSection;
  if (s < 0 || s >= (int)sections.size() || !sections[s]) return 0;
  return (*sections[s])[((y & 15) << 8) | (lz << 4) | lx];
 }
 int minY() const { return minSection * 16; }
 int maxY() const { return (minSection + (int)sections.size()) * 16 - 1; }
 bool any() const { for (auto& s : sections) if (s) return true; return false; }
};
using ColumnPtr = std::shared_ptr<const Column>;
using ChunkKey = std::pair<int, int>;

struct ChunkKeyHash { size_t operator()(const ChunkKey& k) const { return std::hash<long long>()(((long long)k.first << 32) ^ (unsigned)k.second); } };
using Area = std::unordered_map<ChunkKey, ColumnPtr, ChunkKeyHash>;

struct Vertex { float x, y, z; uint32_t color; };  // color = ARGB (D3DCOLOR)

struct Mesh {
 std::vector<Vertex> opaque, translucent;   // quads: 4 vertices each
 std::array<float, 256> surface{};          // top Y per column (NaN = none), for picking/zoom
 float minY = 0, maxY = 0;
 size_t quads() const { return (opaque.size() + translucent.size()) / 4; }
};

struct Params {
 int mode = 3;             // 3 = 3D surface, 4 = 4D volume
 bool hideBedrock = true, hideCeiling = false, hideWater = false, hideLava = false;
 int lod = 1;              // 1, 2 or 4 (3D only)
 int yLow = -64, yHigh = 319;   // 4D altitude range
 int cutAxis = 0, cutPos = 0;   // 0 none, 1 X, 2 Y, 3 Z
 bool cutKeepAbove = false;     // false: keep coordinate <= cutPos, true: keep coordinate >= cutPos
 bool heightColor = true;
 uint64_t hash() const {
  uint64_t h = 1469598103934665603ull;
  auto mix = [&](long long v) { h ^= (uint64_t)v; h *= 1099511628211ull; };
  mix(mode); mix(hideBedrock); mix(hideCeiling); mix(hideWater); mix(hideLava); mix(lod);
  if (mode == 4) { mix(yLow); mix(yHigh); mix(cutAxis); mix(cutAxis ? cutPos : 0); mix(cutAxis ? cutKeepAbove : 0); mix(heightColor); }
  return h;
 }
};

inline uint32_t argb(int a, float r, float g, float b) {
 auto c = [](float v) { return (uint32_t)std::clamp((int)std::lround(v), 0, 255); };
 return (uint32_t(std::clamp(a, 0, 255)) << 24) | (c(r) << 16) | (c(g) << 8) | c(b);
}
inline uint32_t shade(uint32_t color, float f, int alpha = 255) {
 return argb(alpha, ((color >> 16) & 255) * f, ((color >> 8) & 255) * f, (color & 255) * f);
}
inline float hashNoise(int x, int y, int z) {
 uint32_t h = (uint32_t)x * 73856093u ^ (uint32_t)y * 19349663u ^ (uint32_t)z * 83492791u;
 h ^= h >> 13; h *= 0x5bd1e995u; h ^= h >> 15;
 return ((h & 1023) / 1023.f - .5f);
}
// Altitude ramp used by 4D (deep blue -> teal -> green -> yellow -> red -> white).
inline uint32_t altitudeColor(int y) {
 static const float stops[][4] = {{-64,40,60,170},{0,40,150,190},{48,70,170,80},{80,200,200,60},{140,210,90,50},{250,240,240,240}};
 const int n = sizeof(stops) / sizeof(stops[0]);
 if (y <= stops[0][0]) return rgb((int)stops[0][1], (int)stops[0][2], (int)stops[0][3]);
 for (int i = 1; i < n; i++) if (y <= stops[i][0]) {
  float t = (y - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
  return rgb((int)(stops[i-1][1] + (stops[i][1] - stops[i-1][1]) * t), (int)(stops[i-1][2] + (stops[i][2] - stops[i-1][2]) * t),
   (int)(stops[i-1][3] + (stops[i][3] - stops[i-1][3]) * t));
 }
 return rgb((int)stops[n-1][1], (int)stops[n-1][2], (int)stops[n-1][3]);
}
inline uint32_t mixRgb(uint32_t a, uint32_t b, float t) {
 auto ch = [&](int s) { return (int)(((a >> s) & 255) * (1 - t) + ((b >> s) & 255) * t); };
 return rgb(ch(16), ch(8), ch(0));
}

// Effective block lookup with filters applied, across chunk borders.
class View {
 const Area& area;
 const Params& p;
 mutable ChunkKey lastKey{INT32_MIN, INT32_MIN};
 mutable const Column* last = nullptr;
 mutable std::unordered_map<long long, int> ceilings;
public:
 View(const Area& a, const Params& params) : area(a), p(params) {}
 const Column* column(int cx, int cz) const {
  if (lastKey.first == cx && lastKey.second == cz) return last;
  auto it = area.find({cx, cz});
  lastKey = {cx, cz}; last = it == area.end() ? nullptr : it->second.get();
  return last;
 }
 // Highest Y kept by Hide Ceiling: blocks above the first air gap below a solid roof are removed.
 int ceilingLimit(const Column& c, int lx, int lz) const {
  long long key = ((long long)(c.cx * 16 + lx) << 32) ^ (unsigned)(c.cz * 16 + lz);
  auto it = ceilings.find(key);
  if (it != ceilings.end()) return it->second;
  int limit = INT32_MAX; bool roof = false;
  for (int y = c.maxY(); y >= c.minY(); y--) {
   const auto& b = registry().info(c.get(lx, y, lz));
   if (b.kind == Unknown) break;
   if (b.kind == Air || b.kind == Plant) { if (roof) limit = y; break; }
   roof = true;
  }
  ceilings.emplace(key, limit);
  return limit;
 }
 // Returns block id after filters: 0 unknown, 1 air.
 uint16_t at(int x, int y, int z) const {
  const Column* c = column(x >> 4, z >> 4);
  if (!c) return 0;
  if (y < c->minY() || y > c->maxY()) return y > c->maxY() ? 1 : 0;
  uint16_t id = c->get(x & 15, y, z & 15);
  if (id <= 1) return id;
  const auto& b = registry().info(id);
  if ((p.hideBedrock && b.bedrock) || (p.hideWater && b.kind == Water) || (p.hideLava && b.kind == Lava)) return 1;
  if (p.hideCeiling && c->allowedCeiling && y > ceilingLimit(*c, x & 15, z & 15)) return 1;
  return id;
 }
};

namespace detail {
// face: 0 -X, 1 +X, 2 -Y, 3 +Y, 4 -Z, 5 +Z
static const int dx[6] = {-1, 1, 0, 0, 0, 0}, dy[6] = {0, 0, -1, 1, 0, 0}, dz[6] = {0, 0, 0, 0, -1, 1};
// Directional sun (from upper south-east) shading per face.
static const float sun[6] = {.66f, .86f, .48f, 1.f, .74f, .92f};
// Corner offsets for each face, counter-clockwise when looking at the face.
static const float corner[6][4][3] = {
 {{0,0,0},{0,0,1},{0,1,1},{0,1,0}}, {{1,0,1},{1,0,0},{1,1,0},{1,1,1}},
 {{0,0,1},{0,0,0},{1,0,0},{1,0,1}}, {{0,1,0},{0,1,1},{1,1,1},{1,1,0}},
 {{1,0,0},{0,0,0},{0,1,0},{1,1,0}}, {{0,0,1},{1,0,1},{1,1,1},{0,1,1}}};
inline void quad(std::vector<Vertex>& out, float x, float y, float z, int face, const uint32_t c[4], bool flip = false, float top = 1.f) {
 Vertex v[4];
 for (int i = 0; i < 4; i++) {
  float cy = corner[face][i][1];
  v[i] = {x + corner[face][i][0], y + (cy > 0 ? top : 0.f), z + corner[face][i][2], c[i]};
 }
 if (flip) { out.push_back(v[1]); out.push_back(v[2]); out.push_back(v[3]); out.push_back(v[0]); }
 else for (auto& q : v) out.push_back(q);
}
}

// ---------------------------------------------------------------- 3D surface
inline Mesh surfaceMesh(const Area& area, const Params& p, int cx, int cz) {
 Mesh mesh;
 mesh.surface.fill(NAN);
 View view(area, p);
 const Column* self = view.column(cx, cz);
 if (!self || !self->any()) return mesh;
 const int ox = cx * 16, oz = cz * 16;
 auto& reg = registry();

 // Column tops in a margin around the chunk.
 constexpr int M = 8, G = 16 + 2 * M;
 std::vector<int> tops(G * G, INT32_MIN);
 int lowest = INT32_MAX, highest = INT32_MIN;
 for (int gz = 0; gz < G; gz++) for (int gx = 0; gx < G; gx++) {
  int x = ox + gx - M, z = oz + gz - M;
  const Column* c = view.column(x >> 4, z >> 4);
  if (!c) continue;
  for (int y = c->maxY(); y >= c->minY(); y--) {
   uint16_t id = view.at(x, y, z);
   if (id == 0) continue;
   Kind k = reg.info(id).kind;
   if (k != Air && k != Plant) { tops[gz * G + gx] = y; lowest = std::min(lowest, y); highest = std::max(highest, y); break; }
  }
 }
 if (highest == INT32_MIN) return mesh;

 if (p.lod > 1) {
  // Coarse heightfield for distant chunks: one box per lod x lod cell.
  const int L = p.lod, N = 16 / L;
  auto cellTop = [&](int ix, int iz, uint16_t* idOut) {
   int best = INT32_MIN; uint16_t bestId = 0;
   for (int a = 0; a < L; a++) for (int b = 0; b < L; b++) {
    int gx = ix * L + a + M, gz = iz * L + b + M;
    if (gx < 0 || gz < 0 || gx >= G || gz >= G) continue;
    int t = tops[gz * G + gx];
    if (t > best) { best = t; bestId = view.at(ox + gx - M, t, oz + gz - M); }
   }
   if (idOut) *idOut = bestId;
   return best;
  };
  for (int iz = 0; iz < N; iz++) for (int ix = 0; ix < N; ix++) {
   uint16_t id = 0; int t = cellTop(ix, iz, &id);
   if (t == INT32_MIN || !id) continue;
   const auto& b = reg.info(id);
   float n = 1 + hashNoise(ox + ix * L, t, oz + iz * L) * .06f;
   float top = (float)(t + 1);
   auto& out = b.kind == Water ? mesh.translucent : mesh.opaque;
   int alpha = b.kind == Water ? 190 : 255;
   Vertex v[4] = {{(float)ix * L, top, (float)iz * L, 0}, {(float)ix * L, top, (float)(iz + 1) * L, 0},
                  {(float)(ix + 1) * L, top, (float)(iz + 1) * L, 0}, {(float)(ix + 1) * L, top, (float)iz * L, 0}};
   for (auto& q : v) { q.color = shade(b.rgb, n, alpha); out.push_back(q); }
   for (int a = 0; a < L; a++) for (int c2 = 0; c2 < L; c2++) mesh.surface[(iz * L + c2) * 16 + ix * L + a] = top;
   for (int face : {0, 1, 4, 5}) {
    int nx = ix + detail::dx[face], nz = iz + detail::dz[face];
    int nt = cellTop(nx, nz, nullptr);
    if (nt == INT32_MIN) nt = t - 6;   // edge of received data: short skirt only
    if (nt >= t) continue;
    float bottom = (float)(nt + 1);
    // Side colour: the block under the top (dirt under grass etc.) when it is solid.
    const auto& under = reg.info(view.at(ox + ix * L, t - 1, oz + iz * L));
    uint32_t c = shade(b.kind != Water && under.kind == Solid ? under.rgb : b.rgb, detail::sun[face] * n, alpha);
    float x0 = ix * L, z0 = iz * L, x1 = x0 + L, z1 = z0 + L;
    Vertex s[4];
    if (face == 0) { s[0] = {x0, bottom, z0, c}; s[1] = {x0, bottom, z1, c}; s[2] = {x0, top, z1, c}; s[3] = {x0, top, z0, c}; }
    if (face == 1) { s[0] = {x1, bottom, z1, c}; s[1] = {x1, bottom, z0, c}; s[2] = {x1, top, z0, c}; s[3] = {x1, top, z1, c}; }
    if (face == 4) { s[0] = {x1, bottom, z0, c}; s[1] = {x0, bottom, z0, c}; s[2] = {x0, top, z0, c}; s[3] = {x1, top, z0, c}; }
    if (face == 5) { s[0] = {x0, bottom, z1, c}; s[1] = {x1, bottom, z1, c}; s[2] = {x1, top, z1, c}; s[3] = {x0, top, z1, c}; }
    for (auto& q : s) out.push_back(q);
   }
  }
  mesh.minY = (float)lowest; mesh.maxY = (float)highest + 1;
  return mesh;
 }

 // Grid holding filtered block kinds and skylight.
 const int y0 = std::max(self->minY(), lowest - 18), y1 = std::min(self->maxY() + 1, highest + 2);
 const int H = y1 - y0 + 1;
 std::vector<uint16_t> ids((size_t)G * G * H, 0);
 std::vector<uint8_t> light((size_t)G * G * H, 0);
 auto idx = [&](int gx, int y, int gz) { return ((size_t)(y - y0) * G + gz) * G + gx; };
 for (int gz = 0; gz < G; gz++) for (int gx = 0; gx < G; gx++) {
  int x = ox + gx - M, z = oz + gz - M;
  for (int y = y0; y <= y1; y++) ids[idx(gx, y, gz)] = view.at(x, y, z);
 }
 auto passes = [&](uint16_t id) { if (id == 0) return false; Kind k = reg.info(id).kind; return k == Air || k == Plant || k == Water || k == Glass || k == Leaves; };
 // Skylight: straight down at 15 until something blocks, then flood fill decreasing by 1.
 std::vector<int> queue; queue.reserve(G * G * 8);
 for (int gz = 0; gz < G; gz++) for (int gx = 0; gx < G; gx++) {
  for (int y = y1; y >= y0; y--) {
   uint16_t id = ids[idx(gx, y, gz)];
   if (!passes(id)) break;
   Kind k = reg.info(id).kind;
   light[idx(gx, y, gz)] = 15;
   queue.push_back((int)idx(gx, y, gz));
   if (k == Leaves || k == Water) break; // leaves/water dim light below
  }
 }
 for (size_t qi = 0; qi < queue.size(); qi++) {
  int i = queue[qi];
  int gx = i % G, gz = (i / G) % G, y = i / (G * G) + y0;
  int l = light[i];
  if (l <= 1) continue;
  for (int f = 0; f < 6; f++) {
   int nx = gx + detail::dx[f], ny = y + detail::dy[f], nz = gz + detail::dz[f];
   if (nx < 0 || nz < 0 || nx >= G || nz >= G || ny < y0 || ny > y1) continue;
   size_t j = idx(nx, ny, nz);
   uint16_t id = ids[j];
   if (!passes(id)) continue;
   Kind k = reg.info(id).kind;
   int next = l - (k == Leaves || k == Water ? 2 : 1);
   if (next > light[j]) { light[j] = (uint8_t)next; queue.push_back((int)j); }
  }
 }
 auto lightAt = [&](int gx, int y, int gz) -> int {
  if (y > y1) return 15;
  if (y < y0 || gx < 0 || gz < 0 || gx >= G || gz >= G) return 0;
  return light[idx(gx, y, gz)];
 };
 auto opaqueAt = [&](int gx, int y, int gz) -> bool {
  if (y > y1 || y < y0 || gx < 0 || gz < 0 || gx >= G || gz >= G) return false;
  uint16_t id = ids[idx(gx, y, gz)];
  Kind k = reg.info(id).kind;
  return id != 0 && (k == Solid || k == Leaves || k == Lava);
 };
 auto known = [&](int gx, int gz) { int x = ox + gx - M, z = oz + gz - M; return view.column(x >> 4, z >> 4) != nullptr; };
 const float aoTable[4] = {1.f, .80f, .66f, .54f};
 mesh.minY = (float)y1; mesh.maxY = (float)y0;
 for (int lz = 0; lz < 16; lz++) for (int lx = 0; lx < 16; lx++) {
  int gx = lx + M, gz = lz + M;
  int t = tops[gz * G + gx];
  if (t != INT32_MIN) mesh.surface[lz * 16 + lx] = (float)t + 1;
  for (int y = y0; y <= y1; y++) {
   uint16_t id = ids[idx(gx, y, gz)];
   if (id <= 1) continue;
   const auto& b = reg.info(id);
   if (b.kind == Air || b.kind == Plant || b.kind == Unknown) continue;
   const bool translucent = b.kind == Water || b.kind == Glass;
   float noise = 1 + hashNoise(ox + lx, y, oz + lz) * (b.kind == Water ? .02f : .07f);
   uint32_t base = b.rgb;
   if (b.kind == Water) {
    // Deeper water looks darker.
    int depth = 0;
    for (int d = 1; d < 12 && y - d >= y0; d++) { uint16_t below = ids[idx(gx, y - d, gz)]; if (reg.info(below).kind != Water) break; depth++; }
    base = shade(base, 1.f - std::min(depth, 10) * .045f) & 0xFFFFFF;
   }
   for (int f = 0; f < 6; f++) {
    int nx = gx + detail::dx[f], ny = y + detail::dy[f], nz = gz + detail::dz[f];
    bool edge = false;
    int l;
    uint16_t nid = (ny < y0) ? 0 : (ny > y1) ? 1 : ids[idx(nx, ny, nz)];
    if (nid == 0) {
     // Data boundary: show the real side of the outermost known blocks (never invented ones).
     if (f == 2 || known(nx, nz) || y < t - 24) continue;
     edge = true; l = 9;
    } else {
     const auto& n = reg.info(nid);
     if (translucent) { if (n.kind == b.kind || (n.kind != Air && n.kind != Plant)) continue; }
     else if (n.kind == Solid || n.kind == Lava || (n.kind == Leaves && b.kind == Leaves)) continue;
     l = lightAt(nx, ny, nz);
     if (l == 0 && !(n.kind == Water || n.kind == Glass)) continue; // enclosed cave: not part of the surface view
     if (l == 0) l = 4;
    }
    float lightF = .34f + .66f * std::pow(l / 15.f, 1.4f);
    if (b.kind == Lava) lightF = 1.f;
    uint32_t c[4]; float ao[4];
    for (int i = 0; i < 4; i++) {
     ao[i] = 1;
     if (edge || translucent || b.kind == Lava) continue;
     // Classic voxel AO: inspect the two side neighbours and the corner on the outer layer.
     int ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
     const float* cc = detail::corner[f][i];
     int sx = cc[0] > .5f ? 1 : -1, sy = cc[1] > .5f ? 1 : -1, sz = cc[2] > .5f ? 1 : -1;
     if (f < 2) { ay = sy; bz = sz; } else if (f < 4) { ax = sx; bz = sz; } else { ax = sx; by = sy; }
     bool s1 = opaqueAt(nx + ax, ny + ay, nz + az), s2 = opaqueAt(nx + bx, ny + by, nz + bz);
     bool cr = opaqueAt(nx + ax + bx, ny + ay + by, nz + az + bz);
     ao[i] = aoTable[(s1 && s2) ? 3 : (int)s1 + (int)s2 + (int)cr];
    }
    for (int i = 0; i < 4; i++) c[i] = shade(base, detail::sun[f] * lightF * ao[i] * noise * (edge ? .72f : 1.f), translucent ? b.alpha : 255);
    bool flip = ao[0] + ao[2] < ao[1] + ao[3];
    float top = (b.kind == Water && f != 2 && nid != 0 && reg.info(nid).kind == Air) ? .88f : 1.f;
    detail::quad(translucent ? mesh.translucent : mesh.opaque, (float)lx, (float)y, (float)lz, f, c, flip, top);
    mesh.minY = std::min(mesh.minY, (float)y); mesh.maxY = std::max(mesh.maxY, (float)y + 1);
   }
  }
 }
 if (mesh.minY > mesh.maxY) { mesh.minY = (float)lowest; mesh.maxY = (float)highest + 1; }
 return mesh;
}

// ---------------------------------------------------------------- 4D volume
inline Mesh volumeMesh(const Area& area, const Params& p, int cx, int cz) {
 Mesh mesh;
 mesh.surface.fill(NAN);
 View view(area, p);
 const Column* self = view.column(cx, cz);
 if (!self || !self->any()) return mesh;
 auto& reg = registry();
 const int ox = cx * 16, oz = cz * 16;
 const int yLow = std::max(self->minY(), std::min(p.yLow, p.yHigh)), yHigh = std::min(self->maxY(), std::max(p.yLow, p.yHigh));
 if (yLow > yHigh) return mesh;
 // Visible = inside range and on the kept side of the section plane.
 auto inside = [&](int x, int y, int z) {
  if (y < yLow || y > yHigh) return false;
  if (p.cutAxis) {
   const int v = p.cutAxis == 1 ? x : p.cutAxis == 2 ? y : z;
   if (p.cutKeepAbove ? v < p.cutPos : v > p.cutPos) return false;
  }
  return true;
 };
 // 0 = empty, 1 = opaque, 2 = translucent(water/glass)
 auto cls = [&](int x, int y, int z) -> int {
  if (!inside(x, y, z)) return 0;
  uint16_t id = view.at(x, y, z);
  if (id <= 1) return 0;
  Kind k = reg.info(id).kind;
  if (k == Air || k == Plant) return 0;
  return (k == Water || k == Glass) ? 2 : 1;
 };
 const int H = yHigh - yLow + 1;
 // Pre-sample this chunk plus a one block border.
 const int S = 18;
 std::vector<uint16_t> ids((size_t)S * S * (H + 2), 0);
 std::vector<uint8_t> kind((size_t)S * S * (H + 2), 0);
 auto at = [&](int lx, int y, int lz) -> size_t { return ((size_t)(y - yLow + 1) * S + (lz + 1)) * S + (lx + 1); };
 for (int y = yLow - 1; y <= yHigh + 1; y++) for (int lz = -1; lz <= 16; lz++) for (int lx = -1; lx <= 16; lx++) {
  int x = ox + lx, z = oz + lz;
  size_t i = at(lx, y, lz);
  kind[i] = (uint8_t)cls(x, y, z);
  ids[i] = kind[i] ? view.at(x, y, z) : 0;
 }
 for (int lz = 0; lz < 16; lz++) for (int lx = 0; lx < 16; lx++)
  for (int y = yHigh; y >= yLow; y--) if (kind[at(lx, y, lz)]) { mesh.surface[lz * 16 + lx] = (float)y + 1; break; }
 auto colorOf = [&](uint16_t id, int y, int face, bool section) {
  const auto& b = reg.info(id);
  // Cut faces keep more of the real block colour so ores, caves and buildings stay recognisable.
  uint32_t base = p.heightColor ? mixRgb(b.rgb, altitudeColor(y), section ? .16f : .38f) : b.rgb;
  float f = detail::sun[face] * .55f + .45f;
  if (section) f = 1.12f;
  return shade(base, f, b.kind == Water ? 150 : b.kind == Glass ? b.alpha : 255);
 };
 // Greedy merge per face direction and layer.
 std::vector<uint32_t> mask;
 for (int f = 0; f < 6; f++) {
  const int axis = f / 2; // 0 x, 1 y, 2 z
  const int layers = axis == 1 ? H : 16;
  const int U = axis == 0 ? 16 : 16, V = axis == 1 ? 16 : H; // (u,v): x-face (z,y), y-face (x,z), z-face (x,y)
  mask.assign((size_t)U * V, 0);
  for (int layer = 0; layer < layers; layer++) {
   std::fill(mask.begin(), mask.end(), 0);
   bool anyFace = false;
   for (int v = 0; v < V; v++) for (int u = 0; u < U; u++) {
    int lx, y, lz;
    if (axis == 0) { lx = layer; lz = u; y = yLow + v; }
    else if (axis == 1) { y = yLow + layer; lx = u; lz = v; }
    else { lz = layer; lx = u; y = yLow + v; }
    size_t i = at(lx, y, lz);
    int k = kind[i];
    if (!k) continue;
    size_t j = at(lx + detail::dx[f], y + detail::dy[f], lz + detail::dz[f]);
    int nk = kind[j];
    if (nk == 1 || (nk == 2 && k == 2 && reg.info(ids[j]).kind == reg.info(ids[i]).kind)) continue;
    // A face is a "section face" when the neighbour exists but was cut away by range/plane.
    int nx = ox + lx + detail::dx[f], ny = y + detail::dy[f], nz = oz + lz + detail::dz[f];
    bool section = !inside(nx, ny, nz) && ny >= self->minY() && ny <= self->maxY() && [&] {
     uint16_t raw = view.at(nx, ny, nz); Kind nkind = reg.info(raw).kind; return raw > 1 && nkind != Air && nkind != Plant; }();
    uint32_t c = colorOf(ids[i], y, f, section);
    mask[(size_t)v * U + u] = c ? c : 1; // colour carries its alpha, never 0
    anyFace = true;
   }
   if (!anyFace) continue;
   for (int v = 0; v < V; v++) for (int u = 0; u < U;) {
    uint32_t c = mask[(size_t)v * U + u];
    if (!c) { u++; continue; }
    int w = 1; while (u + w < U && mask[(size_t)v * U + u + w] == c) w++;
    int h = 1; bool grow = true;
    while (v + h < V && grow) { for (int k = 0; k < w; k++) if (mask[(size_t)(v + h) * U + u + k] != c) { grow = false; break; } if (grow) h++; }
    for (int a = 0; a < h; a++) for (int k = 0; k < w; k++) mask[(size_t)(v + a) * U + u + k] = 0;
    const bool translucent = (c >> 24) < 255;
    auto& out = translucent ? mesh.translucent : mesh.opaque;
    // Build quad corners in local coordinates.
    float pos = (float)layer + ((f & 1) ? 1.f : 0.f);
    float u0 = (float)u, u1 = (float)(u + w), v0 = (float)v, v1 = (float)(v + h);
    Vertex q[4];
    if (axis == 0) { float vy0 = yLow + v0, vy1 = yLow + v1; q[0] = {pos, vy0, u0, c}; q[1] = {pos, vy0, u1, c}; q[2] = {pos, vy1, u1, c}; q[3] = {pos, vy1, u0, c}; }
    else if (axis == 1) { float py = yLow + pos; q[0] = {u0, py, v0, c}; q[1] = {u0, py, v1, c}; q[2] = {u1, py, v1, c}; q[3] = {u1, py, v0, c}; }
    else { float vy0 = yLow + v0, vy1 = yLow + v1; q[0] = {u0, vy0, pos, c}; q[1] = {u1, vy0, pos, c}; q[2] = {u1, vy1, pos, c}; q[3] = {u0, vy1, pos, c}; }
    for (auto& x : q) out.push_back(x);
    u += w;
   }
  }
 }
 mesh.minY = (float)yLow; mesh.maxY = (float)yHigh + 1;
 return mesh;
}

inline Mesh buildMesh(const Area& area, const Params& p, int cx, int cz) {
 return p.mode == 4 ? volumeMesh(area, p, cx, cz) : surfaceMesh(area, p, cx, cz);
}

// Decode one chunk from the terrain-map JSON format: sections {"sy": {palette:[..], runs:[id,len,...]}}.
template <class Json>
inline ColumnPtr decodeColumn(const Json& chunk, int minY, int maxY, const std::string& revision) {
 auto col = std::make_shared<Column>();
 col->cx = chunk.value("x", 0); col->cz = chunk.value("z", 0);
 col->minSection = (int)std::floor(minY / 16.0);
 const int count = std::max(1, (int)std::floor(maxY / 16.0) - col->minSection + 1);
 col->sections.resize(count);
 col->revision = revision;
 static std::atomic<uint64_t> serials{1};
 col->serial = serials.fetch_add(1);
 col->allowedCeiling = chunk.value("allowed", false);
 if (!chunk.contains("sections") || !chunk["sections"].is_object()) return col;
 auto& reg = registry();
 for (auto it = chunk["sections"].begin(); it != chunk["sections"].end(); ++it) {
  int sy = 0;
  try { sy = std::stoi(it.key()); } catch (...) { continue; }
  int slot = sy - col->minSection;
  if (slot < 0 || slot >= count) continue;
  const auto& s = it.value();
  if (!s.is_object() || !s.contains("palette") || !s.contains("runs")) continue;
  std::vector<uint16_t> map;
  for (const auto& name : s["palette"]) {
   uint16_t id = name.is_string() ? reg.id(name.template get<std::string>()) : 0;
   map.push_back(reg.info(id).kind == Unknown ? 0 : id); // unreceived cells stay unknown
  }
  auto sec = std::make_shared<Section>();
  sec->fill(0);
  const auto& runs = s["runs"];
  int index = 0;
  for (size_t i = 0; i + 1 < runs.size() && index < 4096; i += 2) {
   int name = runs[i].template get<int>(), length = std::clamp(runs[i + 1].template get<int>(), 0, 4096 - index);
   uint16_t id = name >= 0 && name < (int)map.size() ? map[name] : 0;
   std::fill_n(sec->begin() + index, length, id);
   index += length;
  }
  col->sections[slot] = sec;
 }
 return col;
}

} // namespace lumismap
