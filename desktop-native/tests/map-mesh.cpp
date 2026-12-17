// Linux unit test for map-mesh.h / map-camera.h plus a software preview of
// the meshes. Build: g++ -std=c++17 -O2 -I.. -I../vendor map-mesh.cpp -o map-mesh
// Run:   ./map-mesh fixture.json [out-prefix]
#include "../map-mesh.h"
#include "../map-camera.h"
#include <nlohmann/json.hpp>
#include <cassert>
#include <chrono>
#include <cstdio>
#include <fstream>
#include <iostream>

using J = nlohmann::json;
using namespace lumismap;

static int failures = 0;
#define CHECK(c, msg) do { if (!(c)) { std::cerr << "FAIL: " << msg << "\n"; failures++; } else std::cout << "ok   " << msg << "\n"; } while (0)

struct Image {
 int w, h; std::vector<uint8_t> rgb; std::vector<float> z;
 Image(int W, int H) : w(W), h(H), rgb(W * H * 3), z(W * H, 1e9f) {
  for (int y = 0; y < h; y++) for (int x = 0; x < w; x++) { float t = y / (float)h; set(x, y, 120 + 60 * t, 170 + 40 * t, 225 + 20 * t); }
 }
 void set(int x, int y, float r, float g, float b) { auto* p = &rgb[(y * w + x) * 3]; p[0] = (uint8_t)std::clamp(r, 0.f, 255.f); p[1] = (uint8_t)std::clamp(g, 0.f, 255.f); p[2] = (uint8_t)std::clamp(b, 0.f, 255.f); }
 void save(const std::string& path) {
  std::ofstream f(path, std::ios::binary); f << "P6\n" << w << " " << h << "\n255\n"; f.write((const char*)rgb.data(), rgb.size());
 }
};

static void raster(Image& img, const Mat4& vp, const Vertex* v, double ox, double oz, bool blend) {
 struct P { double x, y, z; uint32_t c; } p[4];
 for (int i = 0; i < 4; i++) {
  double px, py, d;
  if (!projectPoint(vp, v[i].x + ox, v[i].y, v[i].z + oz, img.w, img.h, px, py, d)) return;
  p[i] = {px, py, d, v[i].color};
 }
 auto tri = [&](P a, P b, P c) {
  int minx = std::max(0, (int)std::floor(std::min({a.x, b.x, c.x}))), maxx = std::min(img.w - 1, (int)std::ceil(std::max({a.x, b.x, c.x})));
  int miny = std::max(0, (int)std::floor(std::min({a.y, b.y, c.y}))), maxy = std::min(img.h - 1, (int)std::ceil(std::max({a.y, b.y, c.y})));
  double area = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  if (std::abs(area) < 1e-9) return;
  for (int y = miny; y <= maxy; y++) for (int x = minx; x <= maxx; x++) {
   double px = x + .5, py = y + .5;
   double w0 = ((b.x - px) * (c.y - py) - (b.y - py) * (c.x - px)) / area;
   double w1 = ((c.x - px) * (a.y - py) - (c.y - py) * (a.x - px)) / area;
   double w2 = 1 - w0 - w1;
   if (w0 < 0 || w1 < 0 || w2 < 0) continue;
   float z = (float)(w0 * a.z + w1 * b.z + w2 * c.z);
   int i = y * img.w + x;
   if (z >= img.z[i]) continue;
   auto ch = [&](int s) { return (float)(w0 * ((a.c >> s) & 255) + w1 * ((b.c >> s) & 255) + w2 * ((c.c >> s) & 255)); };
   float al = blend ? ch(24) / 255.f : 1.f;
   auto* q = &img.rgb[i * 3];
   img.set(x, y, q[0] * (1 - al) + ch(16) * al, q[1] * (1 - al) + ch(8) * al, q[2] * (1 - al) + ch(0) * al);
   if (!blend) img.z[i] = z;
  }
 };
 tri(p[0], p[1], p[2]); tri(p[0], p[2], p[3]);
}

int main(int argc, char** argv) {
 if (argc < 2) { std::cerr << "usage: map-mesh fixture.json [prefix]\n"; return 2; }
 std::string prefix = argc > 2 ? argv[2] : "/tmp/map";
 std::ifstream in(argv[1]); J reply = J::parse(in);
 Area area;
 int minY = reply.value("minY", -64), maxY = reply.value("maxY", 319);
 for (auto& c : reply["chunks"]) { auto col = decodeColumn(c, minY, maxY, "r"); area[{col->cx, col->cz}] = col; }
 CHECK(area.size() == reply["chunks"].size(), "decoded every chunk");
 const bool nether = reply.value("dimension", 0) == 1;

 // --- 3D surface meshes
 Params p3; p3.mode = 3;
 size_t quads3 = 0; auto t0 = std::chrono::steady_clock::now();
 std::map<ChunkKey, Mesh> m3;
 for (auto& [k, c] : area) { m3[k] = surfaceMesh(area, p3, k.first, k.second); quads3 += m3[k].quads(); }
 double ms3 = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
 std::cout << "3D quads " << quads3 << " in " << ms3 << " ms (" << ms3 / area.size() << " ms/chunk)\n";
 CHECK(quads3 > area.size() * 200, "3D produces a full surface");
 // LOD
 Params l2 = p3; l2.lod = 2; Params l4 = p3; l4.lod = 4;
 auto any = area.begin()->first;
 size_t full = m3[any].quads(), q2 = surfaceMesh(area, l2, any.first, any.second).quads(), q4 = surfaceMesh(area, l4, any.first, any.second).quads();
 std::cout << "LOD quads 1/2/4: " << full << "/" << q2 << "/" << q4 << "\n";
 CHECK(q2 < full && q4 < q2, "LOD reduces geometry");

 // --- unknown section is not invented: the fixture leaves section 4 of the corner chunk unreceived.
 if (!nether) {

  int r = 0; for (auto& [k, c] : area) r = std::max(r, k.first);
  auto col = area[{r, r}];
  CHECK(col->sections[4 - col->minSection] == nullptr, "fixture keeps an unreceived section");
  Params v; v.mode = 4; v.yLow = 64; v.yHigh = 79; v.hideBedrock = false;
  auto mesh = volumeMesh(area, v, r, r);
  CHECK(mesh.quads() == 0, "4D draws nothing for an unreceived section");

 }

 // --- Hide Bedrock removes bedrock at every height
 {
  Params a; a.mode = 4; a.yLow = minY; a.yHigh = nether ? 127 : -56; a.hideBedrock = false; a.heightColor = false;
  Params b = a; b.hideBedrock = true;
  const uint32_t bedrock = describeBlock("bedrock").rgb;
  auto countBedrock = [&](const Params& p) {
   size_t n = 0;
   for (auto& [k, c] : area) { auto m = volumeMesh(area, p, k.first, k.second); for (auto& v : m.opaque) { uint32_t c2 = v.color & 0xFFFFFF; int r = c2 >> 16, g = (c2 >> 8) & 255, bl = c2 & 255; if (r == g && g == bl && std::abs(r - 85) < 40 && v.y < minY + 6) n++; } }
   return n;
  };
  (void)bedrock;
  size_t with = countBedrock(a), without = countBedrock(b);
  std::cout << "bedrock-grey vertices low: " << with << " -> " << without << "\n";
  CHECK(with > 0 && without < with / 4, "Hide Bedrock removes multi-height bedrock");
  if (nether) {
   // The roof bedrock too.
   Params top = a; top.yLow = 118; top.yHigh = 127; Params topHidden = top; topHidden.hideBedrock = true;
   auto grey = [&](const Params& p) { size_t n = 0; for (auto& [k, c] : area) for (auto& v : volumeMesh(area, p, k.first, k.second).opaque) {
    uint32_t c2 = v.color & 0xFFFFFF; int r = c2 >> 16, g = (c2 >> 8) & 255, bl = c2 & 255; if (r == g && g == bl) n++; } return n; };
   size_t t1 = grey(top), t2 = grey(topHidden);
   std::cout << "nether roof bedrock vertices " << t1 << " -> " << t2 << "\n";
   CHECK(t1 > 0 && t2 == 0, "Hide Bedrock also removes roof bedrock");
  }
 }

 // --- Hide Ceiling keeps terrain below the first cavity
 if (nether) {
  Params a; a.mode = 3; Params b = a; b.hideCeiling = true;
  auto k = area.begin()->first;
  auto ma = surfaceMesh(area, a, k.first, k.second), mb = surfaceMesh(area, b, k.first, k.second);
  float ta = 0, tb = 0; int n = 0;
  for (int i = 0; i < 256; i++) if (!std::isnan(ma.surface[i]) && !std::isnan(mb.surface[i])) { ta += ma.surface[i]; tb += mb.surface[i]; n++; }
  std::cout << "nether mean top Y: ceiling " << ta / std::max(1, n) << " hidden " << tb / std::max(1, n) << "\n";
  CHECK(n > 200 && ta / n > 110 && tb / n < 60 && tb / n > 20, "Hide Ceiling shows the nether floor and keeps it");
 }

 // --- 4D section plane
 Params p4; p4.mode = 4; p4.yLow = nether ? 0 : -10; p4.yHigh = nether ? 127 : 90; p4.cutAxis = 3; p4.cutPos = 8;
 size_t quads4 = 0; t0 = std::chrono::steady_clock::now();
 std::map<ChunkKey, Mesh> m4;
 for (auto& [k, c] : area) { m4[k] = volumeMesh(area, p4, k.first, k.second); quads4 += m4[k].quads(); }
 double ms4 = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
 std::cout << "4D quads " << quads4 << " in " << ms4 << " ms (" << ms4 / area.size() << " ms/chunk)\n";
 bool cutOk = true;
 for (auto& [k, m] : m4) for (auto& v : m.opaque) if (k.second * 16 + v.z > p4.cutPos + 1.001) cutOk = false;
 CHECK(cutOk, "4D section plane removes blocks beyond the cut");
 CHECK(quads4 > 0, "4D produces geometry");
 for (auto& [k, m] : m4) for (auto& v : m.opaque) if (v.y < p4.yLow - .001 || v.y > p4.yHigh + 1.001) { cutOk = false; }
 CHECK(cutOk, "4D respects the altitude range");

 // --- camera math
 OrbitCamera cam; cam.tx = 0; cam.ty = 70; cam.tz = 0; cam.yaw = 35; cam.pitch = 42; cam.distance = 150;
 Mat4 vp = multiply(cam.view(0, 0, 0), cam.projection(4.0 / 3));
 double px, py, d;
 CHECK(projectPoint(vp, cam.tx, cam.ty, cam.tz, 800, 600, px, py, d) && std::abs(px - 400) < .5 && std::abs(py - 300) < .5, "target projects to the centre");
 Vec3d ro, rd; pixelRay(cam, 4.0 / 3, .5, .5, ro, rd);
 double t = (cam.ty - ro.y) / rd.y;
 CHECK(std::abs(ro.x + rd.x * t - cam.tx) < 1e-6 && std::abs(ro.z + rd.z * t - cam.tz) < 1e-6, "centre ray hits the target");
 pixelRay(cam, 4.0 / 3, .8, .3, ro, rd); t = (60 - ro.y) / rd.y;
 CHECK(projectPoint(vp, ro.x + rd.x * t, 60, ro.z + rd.z * t, 800, 600, px, py, d) && std::abs(px - 640) < .5 && std::abs(py - 180) < .5, "pixel ray and projection agree");
 Frustum fr(vp);
 CHECK(fr.visible(-8, 60, -8, 8, 80, 8) && !fr.visible(-5000, 0, -5000, -4990, 10, -4990), "frustum culling");

 // --- previews
 auto render = [&](std::map<ChunkKey, Mesh>& meshes, const OrbitCamera& c, const std::string& file) {
  Image img(800, 560);
  Mat4 m = multiply(c.view(0, 0, 0), c.projection(800.0 / 560));
  for (auto& [k, mesh] : meshes) for (size_t i = 0; i + 3 < mesh.opaque.size(); i += 4) raster(img, m, &mesh.opaque[i], k.first * 16, k.second * 16, false);
  for (auto& [k, mesh] : meshes) for (size_t i = 0; i + 3 < mesh.translucent.size(); i += 4) raster(img, m, &mesh.translucent[i], k.first * 16, k.second * 16, true);
  img.save(file);
 };
 OrbitCamera view = cam; if (nether) { view.ty = 50; }
 render(m3, view, prefix + "-3d.ppm");
 OrbitCamera low = view; low.pitch = 14; low.yaw = 200; low.distance = 120; render(m3, low, prefix + "-3d-low.ppm");
 OrbitCamera side = view; side.pitch = 18; side.yaw = 0; side.distance = 170; side.ty = nether ? 50 : 40; render(m4, side, prefix + "-4d.ppm");
 OrbitCamera under = side; under.pitch = -35; under.yaw = 120; render(m4, under, prefix + "-4d-under.ppm");
 std::cout << (failures ? "FAILED " : "PASSED ") << failures << " failure(s)\n";
 return failures ? 1 : 0;
}
