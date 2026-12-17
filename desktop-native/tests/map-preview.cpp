// Windows harness: renders the real 3D/4D map pipeline (MapFeed -> MapMesher thread ->
// MapRenderer on Direct3D 9) from a terrain-map JSON fixture and saves PNG frames.
// Build (from desktop-native): zig c++ -target x86_64-windows-gnu -std=c++17 -O2 -municode
//   -Ivendor tests/map-preview.cpp -ld3d9 -lgdiplus -lgdi32 -lole32 -luuid -o map-preview.exe
// Run: map-preview.exe fixture.json outdir
#ifndef UNICODE
#define UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <objidl.h>
#include <gdiplus.h>
#include <nlohmann/json.hpp>
#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <deque>
#include <fstream>
#include <iostream>
#include <map>
#include <set>
#include <string>
#include <thread>
#include <vector>
using J = nlohmann::json;
using namespace Gdiplus;
#include "../map-feed.h"
#include "../map-render.h"

static int encoderClsid(const WCHAR* format, CLSID* clsid) {
 UINT n = 0, size = 0; GetImageEncodersSize(&n, &size);
 std::vector<BYTE> buffer(size); auto* info = (ImageCodecInfo*)buffer.data(); GetImageEncoders(n, size, info);
 for (UINT i = 0; i < n; i++) if (wcscmp(info[i].MimeType, format) == 0) { *clsid = info[i].Clsid; return (int)i; }
 return -1;
}

int wmain(int argc, wchar_t** argv) {
 if (argc < 3) { std::cerr << "usage: map-preview fixture.json outdir\n"; return 2; }
 GdiplusStartupInput gsi; ULONG_PTR token; GdiplusStartup(&token, &gsi, nullptr);
 WNDCLASSW wc{}; wc.lpfnWndProc = DefWindowProcW; wc.hInstance = GetModuleHandleW(nullptr); wc.lpszClassName = L"LumisMapPreview";
 RegisterClassW(&wc);
 HWND window = CreateWindowW(L"LumisMapPreview", L"Map preview", WS_OVERLAPPEDWINDOW, 0, 0, 1100, 800, nullptr, nullptr, wc.hInstance, nullptr);
 std::ifstream in(argv[1]); J reply = J::parse(in);
 const std::wstring out = argv[2];
 MapFeed feed;
 int radius = 0; for (auto& c : reply["chunks"]) radius = std::max(radius, std::abs(c.value("x", 0)));
 feed.address("fixture", reply.value("dimension", 0), 0, 0, radius);
 feed.absorb(reply);
 std::cout << "columns " << feed.cachedColumns() << "\n";
 MapMeshStore store; MapMesher mesher(&store); MapRenderer renderer;
 mesher.start(nullptr);
 const bool nether = reply.value("dimension", 0) == 1;

 struct Shot { const char* name; int mode; double yaw, pitch, dist, ty; lumismap::Params p; };
 std::vector<Shot> shots;
 lumismap::Params p3; p3.mode = 3;
 lumismap::Params p3c = p3; p3c.hideCeiling = true;
 lumismap::Params p4; p4.mode = 4; p4.yLow = nether ? 0 : -20; p4.yHigh = nether ? 127 : 100; p4.cutAxis = 3; p4.cutPos = 6;
 lumismap::Params p4y = p4; p4y.cutAxis = 2; p4y.cutPos = nether ? 60 : 21;
 lumismap::Params p4under = p4; p4under.cutAxis = 0; p4under.yLow = 14; p4under.yHigh = 40; // cave layer seen from below
 if (nether) {
  shots.push_back({"nether-3d-roof", 3, 35, 45, 150, 100, p3});
  shots.push_back({"nether-3d-hide-ceiling", 3, 35, 45, 140, 40, p3c});
  shots.push_back({"nether-4d-section", 4, 20, 20, 160, 50, p4});
 } else {
  shots.push_back({"3d", 3, 35, 42, 150, 68, p3});
  shots.push_back({"3d-low", 3, 205, 14, 110, 70, p3});
  shots.push_back({"3d-top", 3, 0, 89, 170, 68, p3});
  shots.push_back({"4d-section-z", 4, 200, 22, 170, 40, p4});   // camera on the +Z side: the cut faces it
  shots.push_back({"4d-section-y", 4, 30, 55, 150, 21, p4y});
  shots.push_back({"4d-from-below", 4, 120, -35, 140, 25, p4under});
 }
 J report = J::array();
 for (auto& shot : shots) {
  mesher.submit(feed.area(0, 0, radius), shot.p, 0, 0, radius);
  for (int i = 0; i < 400; i++) {
   Sleep(25);
   std::lock_guard<std::mutex> l(store.lock);
   if (store.pending == 0 && store.meshes.size() > 0 && i > 2) break;
  }
  lumismap::OrbitCamera cam; cam.tx = 0; cam.tz = 0; cam.ty = shot.ty; cam.yaw = shot.yaw; cam.pitch = shot.pitch; cam.distance = shot.dist;
  const int W = 960, H = 640;
  Bitmap frame(W, H, PixelFormat32bppARGB);
  Graphics g(&frame);
  g.SetSmoothingMode(SmoothingModeAntiAlias);
  MapRenderer::Section section; section.axis = shot.p.cutAxis; section.pos = shot.p.cutPos;
  section.minY = shot.p.yLow; section.maxY = shot.p.yHigh;
  section.x0 = -radius * 16; section.z0 = -radius * 16; section.x1 = (radius + 1) * 16; section.z1 = (radius + 1) * 16;
  bool ok = renderer.draw(g, window, 0, 0, (float)W, (float)H, 1.f, cam, store, shot.mode, section);
  // Second call with the same camera must reuse the cached frame.
  auto t0 = std::chrono::steady_clock::now();
  renderer.draw(g, window, 0, 0, (float)W, (float)H, 1.f, cam, store, shot.mode, section);
  double cachedMs = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  // Orbit a little to measure a real GPU frame with cached vertex buffers.
  cam.yaw += 1;
  renderer.draw(g, window, 0, 0, (float)W, (float)H, 1.f, cam, store, shot.mode, section);
  double orbitMs = renderer.stats.renderMs;
  cam.yaw -= 1;
  renderer.draw(g, window, 0, 0, (float)W, (float)H, 1.f, cam, store, shot.mode, section);
  // Player overlay exactly like the HUD does.
  int markers = 0;
  for (auto& player : reply["players"]) {
   auto& q = player["position"]; PointF feet, head;
   if (!renderer.project(q["x"].get<double>(), q["y"].get<double>(), q["z"].get<double>(), 0, 0, (float)W, (float)H, feet) ||
       !renderer.project(q["x"].get<double>(), q["y"].get<double>() + 2.2, q["z"].get<double>(), 0, 0, (float)W, (float)H, head)) continue;
   Color c = player.value("own", false) ? Color(255, 109, 228, 231) : player.value("relation", "") == "friend" ? Color(255, 118, 231, 189) : Color(255, 190, 140, 255);
   Pen stem(c, 2.f); g.DrawLine(&stem, feet, head);
   SolidBrush dot(c); g.FillEllipse(&dot, head.X - 4, head.Y - 4, 8.f, 8.f);
   FontFamily family(L"Tahoma"); Font font(&family, 13, FontStyleRegular, UnitPixel); SolidBrush white(Color(255, 255, 255, 255));
   std::wstring name; for (char ch : player.value("name", std::string())) name += (wchar_t)ch;
   g.DrawString(name.c_str(), -1, &font, PointF(head.X + 7, head.Y - 15), &white);
   markers++;
  }
  CLSID png; encoderClsid(L"image/png", &png);
  std::wstring file = out + L"\\" + std::wstring(shot.name, shot.name + strlen(shot.name)) + L".png";
  frame.Save(file.c_str(), &png, nullptr);
  size_t meshes; { std::lock_guard<std::mutex> l(store.lock); meshes = store.meshes.size(); }
  J row = {{"shot", shot.name}, {"ok", ok}, {"renderer", renderer.stats.renderer}, {"error", renderer.stats.error},
   {"renderMs", renderer.stats.renderMs}, {"orbitFrameMs", orbitMs}, {"cachedFrameMs", cachedMs}, {"renderedChunks", renderer.stats.renderedChunks},
   {"meshedChunks", meshes}, {"quads", renderer.stats.quads}, {"gpuCacheBytes", renderer.stats.cacheBytes}, {"playerMarkers", markers}};
  report.push_back(row);
  std::cout << row.dump() << "\n";
 }
 // Frame rate while orbiting continuously (camera changes every frame, no re-meshing).
 {
  lumismap::OrbitCamera cam; cam.tx = 0; cam.tz = 0; cam.ty = 68; cam.pitch = 40; cam.distance = 150;
  mesher.submit(feed.area(0, 0, radius), p3, 0, 0, radius);
  for (int i = 0; i < 400; i++) { Sleep(25); std::lock_guard<std::mutex> l(store.lock); if (store.pending == 0 && i > 2) break; }
  Bitmap frame(640, 480, PixelFormat32bppARGB); Graphics g(&frame);
  MapRenderer::Section none;
  auto t0 = std::chrono::steady_clock::now(); int frames = 0;
  for (; frames < 60; frames++) { cam.yaw = frames * 3; renderer.draw(g, window, 0, 0, 640, 480, 1.f, cam, store, 3, none); }
  double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
  std::cout << "orbit 60 frames 640x480: " << ms / frames << " ms/frame (" << 1000.0 * frames / ms << " fps)\n";
 }
 mesher.shutdown();
 std::ofstream(std::wstring(out + L"\\report.json").c_str()) << report.dump(2);
 return 0;
}
